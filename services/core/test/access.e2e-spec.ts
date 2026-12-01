// KAN-23: exercise the real route guards independently of feature validation,
// database queries and external services. Ownership is tested in the DB suites.
import { readFileSync } from 'node:fs';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { ModulesContainer } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { of } from 'rxjs';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { parse } from 'yaml';
import { AppModule } from '../src/app.module.js';
import { OutboxPoller } from '../src/events/outbox.poller.js';
import { RealtimeService } from '../src/realtime/realtime.service.js';
import { AuditService } from '../src/shared/audit.service.js';
import { PrismaService } from '../src/shared/prisma.service.js';

const ID = 'a0000000-0000-4000-8000-000000000001';
const roles = ['PATIENT', 'RECEPTIONIST', 'DOCTOR', 'LAB', 'ADMIN'] as const;
type Method = 'get' | 'post' | 'put' | 'delete';
interface Operation {
  'x-service'?: string;
  'x-roles'?: string[];
}
const contract = parse(
  readFileSync(
    new URL('../../../contracts/openapi.yaml', import.meta.url),
    'utf8',
  ),
) as {
  paths: Record<string, Record<string, Operation>>;
};
const routes = Object.entries(contract.paths).flatMap(([path, operations]) =>
  Object.entries(operations)
    .filter(([, op]) => op['x-service'] === 'core')
    .map(([method, op]) => ({
      method: method as Method,
      path,
      roles: op['x-roles'] ?? [],
    })),
);
const headers = (role: string) => ({
  'X-User-Id': ID,
  'X-User-Type': role === 'PATIENT' ? 'PATIENT' : 'STAFF',
  'X-User-Roles': role === 'PATIENT' ? '' : role,
});
const url = (path: string) => path.replace(/\{[^}]+\}/g, ID);

describe('KAN-23 core role × endpoint matrix', () => {
  let app: INestApplication<App>;
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const reached = vi.fn();

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(AuditService)
      .useValue(audit)
      .overrideProvider(OutboxPoller)
      .useValue({})
      .overrideProvider(RealtimeService)
      .useValue({})
      .compile();
    app = module.createNestApplication();
    // Guards run before interceptors. A sentinel keeps role tests independent
    // of bodies and feature state, while proving no denied request gets here.
    app.useGlobalInterceptors({
      intercept: () => {
        reached();
        return of({ authorized: true });
      },
    });
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('covers exactly the registered routes, including class-level role metadata', () => {
    const registered: string[] = [];
    for (const module of app.get(ModulesContainer).values()) {
      for (const { metatype: controller } of module.controllers.values()) {
        if (!controller) continue;
        const prefix: string =
          Reflect.getMetadata(PATH_METADATA, controller) ?? '';
        const prototype = controller.prototype as Record<string, object>;
        for (const name of Object.getOwnPropertyNames(prototype)) {
          const handler = prototype[name];
          const method: RequestMethod | undefined = Reflect.getMetadata(
            METHOD_METADATA,
            handler,
          );
          if (method === undefined) continue;
          const suffix: string =
            Reflect.getMetadata(PATH_METADATA, handler) ?? '';
          const path = `/${[prefix, suffix].filter(Boolean).join('/')}`
            .replace(/\/+/g, '/')
            .replace(/\/$/, '')
            .replace(/:([^/]+)/g, '{$1}');
          const key = `${RequestMethod[method].toLowerCase()} ${path}`;
          registered.push(key);
          const declared = routes.find((r) => `${r.method} ${r.path}` === key);
          expect(declared, `Missing contract: ${key}`).toBeDefined();
          if (path === '/health') continue; // Internal Docker health probe.
          const actual: string[] | undefined =
            Reflect.getMetadata('wasla:roles', handler) ??
            Reflect.getMetadata('wasla:roles', controller);
          expect(actual?.toSorted(), `Missing/wrong @Roles: ${key}`).toEqual(
            declared?.roles.toSorted(),
          );
        }
      }
    }
    expect(registered.toSorted()).toEqual(
      routes.map((r) => `${r.method} ${r.path}`).toSorted(),
    );
  });

  describe.each(routes)('$method $path', (route) => {
    it.each(roles)('%s has the contract access', async (role) => {
      const allowed = route.roles.includes(role);
      const res = await request(app.getHttpServer())
        [route.method](url(route.path))
        .set(headers(role));
      if (allowed) {
        expect(res.status).toBeLessThan(300);
        // A 204 route (e.g. deleting a document template) sends no body.
        if (res.status !== 204) expect(res.body).toEqual({ authorized: true });
        expect(reached).toHaveBeenCalledOnce();
        expect(audit.record).not.toHaveBeenCalled();
      } else {
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
        expect(reached).not.toHaveBeenCalled();
        expect(audit.record).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            caller: expect.objectContaining({ id: ID }),
            action: 'access.forbidden',
            outcome: 'DENIED',
            details: {
              method: route.method.toUpperCase(),
              path: url(route.path),
            },
          }),
        );
      }
    });

    it.each([
      ['no identity', {}],
      ['malformed ID', { ...headers('DOCTOR'), 'X-User-Id': 'invalid' }],
      [
        'patient claiming admin',
        { ...headers('PATIENT'), 'X-User-Roles': 'ADMIN' },
      ],
      ['unknown role', headers('UNKNOWN')],
    ])('enforces the identity boundary for %s', async (_label, identity) => {
      const res = await request(app.getHttpServer())
        [route.method](url(route.path))
        .set(identity);
      if (route.path === '/health') {
        // Docker probes reach this internal route without gateway identity.
        expect(res.status).toBe(200);
        expect(reached).toHaveBeenCalledOnce();
        return;
      }
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
      expect(reached).not.toHaveBeenCalled();
    });
  });

  it('fails closed when the denial cannot be audited', async () => {
    audit.record.mockRejectedValueOnce(new Error('Audit unavailable'));
    const res = await request(app.getHttpServer())
      .get('/admin/audit-log')
      .set(headers('PATIENT'))
      .expect(500);
    expect(res.body.error.code).toBe('INTERNAL');
    expect(JSON.stringify(res.body)).not.toContain('Audit unavailable');
    expect(reached).not.toHaveBeenCalled();
  });
});
