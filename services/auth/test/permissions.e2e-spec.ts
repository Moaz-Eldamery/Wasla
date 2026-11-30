// Role-based permission matrix for role-protected routes in the auth service (KAN-34).
// /auth/* bypasses Traefik's forward-auth middleware, so staff-management and
// walk-in-registration routes enforce their own session + role guards.
// Verifies unauthenticated (401), every disallowed role (403 + audit), and
// every allowed role (passes guard) across all 5 roles.
import { Test } from '@nestjs/testing';
import type { CallHandler, ExecutionContext, INestApplication, NestInterceptor } from '@nestjs/common';
import { of } from 'rxjs';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { vi } from 'vitest';
import { AppModule, GLOBAL_PREFIX } from '../src/app.module.js';
import { AuditService } from '../src/audit.service.js';
import { SessionService, type SessionUser } from '../src/authentication/session.service.js';

type Role = 'PATIENT' | 'RECEPTIONIST' | 'DOCTOR' | 'LAB' | 'ADMIN';
type HttpMethod = 'get' | 'post' | 'put';

const ALL_ROLES: readonly Role[] = ['PATIENT', 'RECEPTIONIST', 'DOCTOR', 'LAB', 'ADMIN'];
const SAMPLE_UUID = '00000000-0000-4000-8000-000000000001';

const AUTH_PROTECTED_ROUTES: readonly {
  method: HttpMethod;
  path: string;
  allowed: readonly Role[];
}[] = [
  { method: 'get', path: '/auth/staff', allowed: ['ADMIN'] },
  { method: 'post', path: '/auth/staff', allowed: ['ADMIN'] },
  { method: 'put', path: `/auth/staff/${SAMPLE_UUID}/roles`, allowed: ['ADMIN'] },
  { method: 'post', path: `/auth/staff/${SAMPLE_UUID}/deactivate`, allowed: ['ADMIN'] },
  { method: 'post', path: `/auth/staff/${SAMPLE_UUID}/reactivate`, allowed: ['ADMIN'] },
  { method: 'post', path: '/auth/walk-in-patients', allowed: ['RECEPTIONIST'] },
];

function sessionFor(role: Role): SessionUser {
  if (role === 'PATIENT') {
    return {
      sessionId: SAMPLE_UUID,
      accountId: SAMPLE_UUID,
      type: 'PATIENT',
      name: 'Test Patient',
      phone: '+201000000001',
      email: null,
      roles: [],
    };
  }
  return {
    sessionId: SAMPLE_UUID,
    accountId: SAMPLE_UUID,
    type: 'STAFF',
    name: `Test ${role}`,
    phone: null,
    email: `${role.toLowerCase()}@e2e.test`,
    roles: [role],
  };
}

/** Short-circuits after guards succeed so permission tests don't require Postgres. */
class GuardPassInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, _next: CallHandler) {
    return of({ ok: true });
  }
}

describe('Auth role permissions matrix (e2e, KAN-34)', () => {
  let app: INestApplication<App>;
  const auditRecord = vi.fn().mockResolvedValue(undefined);
  const validate = vi.fn<(token: string) => Promise<SessionUser | null>>();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(AuditService)
      .useValue({ record: auditRecord })
      .overrideProvider(SessionService)
      .useValue({ validate })
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix(GLOBAL_PREFIX);
    app.useGlobalInterceptors(new GuardPassInterceptor());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    auditRecord.mockClear();
    validate.mockReset();
  });

  it('refuses unauthenticated callers on every role-protected auth route with 401', async () => {
    validate.mockResolvedValue(null);
    const http = request(app.getHttpServer());

    for (const r of AUTH_PROTECTED_ROUTES) {
      const res = await http[r.method](r.path);
      expect(res.status, `${r.method.toUpperCase()} ${r.path} without token`).toBe(401);
      expect(res.body?.error?.code).toBe('UNAUTHENTICATED');
    }
  });

  for (const role of ALL_ROLES) {
    it(`enforces auth route permissions for role ${role}`, async () => {
      validate.mockResolvedValue(sessionFor(role));
      const http = request(app.getHttpServer());

      for (const r of AUTH_PROTECTED_ROUTES) {
        auditRecord.mockClear();
        const res = await http[r.method](r.path).set('Authorization', `Bearer token-${role}`);
        const shouldAllow = r.allowed.includes(role);

        if (shouldAllow) {
          expect(
            res.status,
            `${role} should be allowed on ${r.method.toUpperCase()} ${r.path}`,
          ).not.toBe(401);
          expect(
            res.status,
            `${role} should be allowed on ${r.method.toUpperCase()} ${r.path}`,
          ).not.toBe(403);
        } else {
          expect(
            res.status,
            `${role} should be forbidden on ${r.method.toUpperCase()} ${r.path}`,
          ).toBe(403);
          expect(res.body?.error?.code).toBe('FORBIDDEN');
          expect(auditRecord).toHaveBeenCalledWith(
            expect.objectContaining({
              action: 'access.forbidden',
              outcome: 'DENIED',
            }),
          );
        }
      }
    });
  }
});
