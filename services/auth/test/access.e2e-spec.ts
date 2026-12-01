// KAN-23: /auth bypasses forward-auth, so test its own session/role checks.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { ModulesContainer } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { of } from 'rxjs';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { parse } from 'yaml';
import { AppModule, GLOBAL_PREFIX } from '../src/app.module.js';
import { AuditService } from '../src/audit.service.js';
import { PrismaService } from '../src/prisma.service.js';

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
    .filter(([, op]) => op['x-service'] === 'auth')
    .map(([method, op]) => ({
      method: method as Method,
      path,
      roles: op['x-roles'] ?? [],
    })),
);
const url = (path: string) => path.replace(/\{[^}]+\}/g, ID);
const token = (role: string) => `synthetic-session-token-${role}`;
const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const session = (role: string) => ({
  id: ID,
  revokedAt: null,
  expiresAt: new Date(Date.now() + 60_000),
  lastSeenAt: new Date(),
  account: {
    id: ID,
    type: role === 'PATIENT' ? 'PATIENT' : 'STAFF',
    active: true,
    roles: role === 'PATIENT' ? [] : [role],
    name: 'Synthetic User',
    phone: role === 'PATIENT' ? '+201000000099' : null,
    email: role === 'PATIENT' ? null : 'synthetic@example.test',
  },
});

describe('KAN-23 auth role × endpoint matrix', () => {
  let app: INestApplication<App>;
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const findUnique = vi.fn();
  const reached = vi.fn();

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({ session: { findUnique, update: vi.fn() } })
      .overrideProvider(AuditService)
      .useValue(audit)
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix(GLOBAL_PREFIX);
    // Keep the real session checks in /me, /check and /logout. On guarded
    // staff routes the real guards have already run before this interceptor.
    app.useGlobalInterceptors({
      intercept: (ctx, next) => {
        const path = ctx.switchToHttp().getRequest<{ path: string }>().path;
        if (['/auth/me', '/auth/check', '/auth/logout'].includes(path))
          return next.handle();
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
    findUnique.mockImplementation(
      ({ where }: { where: { tokenHash: string } }) => {
        const role = roles.find((r) => hash(token(r)) === where.tokenHash);
        return Promise.resolve(role ? session(role) : null);
      },
    );
  });

  it('covers exactly the registered auth endpoints', () => {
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
          const path =
            `/${[GLOBAL_PREFIX, prefix, suffix].filter(Boolean).join('/')}`
              .replace(/\/+/g, '/')
              .replace(/\/$/, '')
              .replace(/:([^/]+)/g, '{$1}');
          registered.push(`${RequestMethod[method].toLowerCase()} ${path}`);
        }
      }
    }
    expect(registered.toSorted()).toEqual(
      routes.map((r) => `${r.method} ${r.path}`).toSorted(),
    );
  });

  describe.each(routes)('$method $path', (route) => {
    it.each(roles)('%s has the contract access', async (role) => {
      const allowed =
        route.roles.includes('public') ||
        route.roles.includes('gateway') ||
        route.roles.includes(role);
      const res = await request(app.getHttpServer())
        [route.method](url(route.path))
        .set('Authorization', `Bearer ${token(role)}`);
      if (allowed) {
        expect(res.status).toBeGreaterThanOrEqual(200);
        expect(res.status).toBeLessThan(300);
        if (route.path === '/auth/me')
          expect(res.body).toMatchObject({
            id: ID,
            roles: role === 'PATIENT' ? [] : [role],
          });
        if (route.path === '/auth/check') {
          expect(res.headers['x-user-id']).toBe(ID);
          expect(res.headers['x-user-roles']).toBe(
            role === 'PATIENT' ? '' : role,
          );
        }
      } else {
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
        expect(reached).not.toHaveBeenCalled();
        expect(audit.record).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            actor: expect.objectContaining({ id: ID }),
            action: 'access.forbidden',
            outcome: 'DENIED',
          }),
        );
      }
    });

    if (!route.roles.includes('public')) {
      it.each([
        'missing',
        'unknown',
        'expired',
        'revoked',
        'deactivated',
        'forged identity headers',
      ])('refuses a %s session', async (state) => {
        if (['expired', 'revoked', 'deactivated'].includes(state)) {
          const row = session('ADMIN');
          if (state === 'expired') row.expiresAt = new Date(0);
          if (state === 'deactivated') row.account.active = false;
          findUnique.mockResolvedValue({
            ...row,
            revokedAt: state === 'revoked' ? new Date() : null,
          });
        }
        const req = request(app.getHttpServer())[route.method](url(route.path));
        if (state === 'forged identity headers') {
          req.set({
            'X-User-Id': ID,
            'X-User-Type': 'STAFF',
            'X-User-Roles': 'ADMIN,RECEPTIONIST',
          });
        } else if (state !== 'missing')
          req.set(
            'Authorization',
            `Bearer ${token(state === 'unknown' ? state : 'ADMIN')}`,
          );
        const res = await req;
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe('UNAUTHENTICATED');
        expect(reached).not.toHaveBeenCalled();
      });
    }
  });

  it('fails closed when a role denial cannot be audited', async () => {
    audit.record.mockRejectedValueOnce(new Error('Audit unavailable'));
    const res = await request(app.getHttpServer())
      .get('/auth/staff')
      .set('Authorization', `Bearer ${token('PATIENT')}`)
      .expect(500);
    expect(res.body.error.code).toBe('INTERNAL');
    expect(JSON.stringify(res.body)).not.toContain('Audit unavailable');
    expect(reached).not.toHaveBeenCalled();
  });
});
