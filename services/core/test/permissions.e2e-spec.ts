// Role-based permission matrix for every route in the core service (KAN-34).
// Verifies that:
//   1. Every registered HTTP route (except GET /health) is covered by the matrix.
//   2. Unauthenticated callers receive 401 UNAUTHENTICATED.
//   3. Every disallowed role among PATIENT, RECEPTIONIST, DOCTOR, LAB, ADMIN
//      receives 403 FORBIDDEN and writes an access.forbidden audit entry.
//   4. Every allowed role passes RolesGuard cleanly.
// Runs in CI without needing a live database (AuditService is spied and a
// test-only interceptor short-circuits after RolesGuard approves the request).
import { Test } from '@nestjs/testing';
import type { CallHandler, ExecutionContext, INestApplication, NestInterceptor } from '@nestjs/common';
import { of } from 'rxjs';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { AuditService } from '../src/shared/audit.service.js';
import type { Role } from '../src/shared/caller.js';

const ALL_ROLES: readonly Role[] = ['PATIENT', 'RECEPTIONIST', 'DOCTOR', 'LAB', 'ADMIN'];
const SAMPLE_UUID = '00000000-0000-4000-8000-000000000001';

type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

interface RoutePermission {
  method: HttpMethod;
  /** Express route template as registered by NestJS (for completeness verification). */
  template: string;
  /** Concrete path used when issuing HTTP requests. */
  path: string;
  allowed: readonly Role[];
}

function route(method: HttpMethod, template: string, allowed: readonly Role[]): RoutePermission {
  return {
    method,
    template,
    path: template.replace(/:[A-Za-z0-9_]+/g, SAMPLE_UUID),
    allowed,
  };
}

const CORE_ROUTES: readonly RoutePermission[] = [
  // Catalog
  route('get', '/departments', ['PATIENT', 'RECEPTIONIST', 'DOCTOR', 'LAB', 'ADMIN']),
  route('get', '/departments/:departmentId/doctors', ['PATIENT', 'RECEPTIONIST', 'ADMIN']),
  route('get', '/doctors/:doctorId/slots', ['PATIENT', 'RECEPTIONIST']),
  route('post', '/assistant/symptom-check', ['PATIENT']),

  // Appointments & schedules
  route('post', '/appointments', ['PATIENT']),
  route('get', '/me/appointments', ['PATIENT']),
  route('get', '/me/notifications', ['PATIENT']),
  route('get', '/me/notifications/unread-count', ['PATIENT']),
  route('patch', '/me/notifications/:notificationId/read', ['PATIENT']),
  route('get', '/appointments/:appointmentId', ['PATIENT', 'RECEPTIONIST', 'DOCTOR']),
  route('post', '/appointments/:appointmentId/cancel', ['PATIENT']),
  route('post', '/appointments/:appointmentId/reschedule', ['PATIENT']),
  route('get', '/me/clinics', ['RECEPTIONIST', 'DOCTOR', 'LAB']),
  route('get', '/clinics/:clinicId/appointments', ['RECEPTIONIST']),
  route('get', '/doctors/me/appointments', ['DOCTOR']),
  route('get', '/appointments/:appointmentId/follow-up', ['DOCTOR']),
  route('put', '/appointments/:appointmentId/follow-up', ['DOCTOR']),
  route('get', '/clinics/:clinicId/slots', ['RECEPTIONIST']),
  route('post', '/clinics/:clinicId/slots', ['RECEPTIONIST']),
  route('post', '/slots/:slotId/block', ['RECEPTIONIST']),
  route('post', '/slots/:slotId/unblock', ['RECEPTIONIST']),
  route('post', '/slots/:slotId/cancel', ['RECEPTIONIST']),
  // Patient cancel/reschedule (KAN-25), follow-ups (KAN-40), dependents (KAN-53)
  route('post', '/appointments/:appointmentId/cancel', ['PATIENT']),
  route('post', '/appointments/:appointmentId/reschedule', ['PATIENT']),
  route('get', '/me/follow-ups', ['PATIENT']),
  route('get', '/dependents/:dependentId/appointments', ['PATIENT']),
  route('post', '/dependents/:dependentId/appointments', ['PATIENT']),
  route('post', '/dependents/:dependentId/appointments/:appointmentId/cancel', ['PATIENT']),
  route('post', '/dependents/:dependentId/appointments/:appointmentId/reschedule', ['PATIENT']),

  // Live hospital-data tools over MCP
  route('post', '/mcp', ['ADMIN']),
  route('get', '/mcp', ['ADMIN']),

  // Notifications inbox (KAN-38)
  route('get', '/me/notifications', ['PATIENT']),
  route('post', '/notifications/:notificationId/read', ['PATIENT']),

  // Queue & check-in
  route('post', '/appointments/:appointmentId/check-in', ['RECEPTIONIST']),
  route('post', '/appointments/:appointmentId/no-show', ['RECEPTIONIST']),
  route('post', '/appointments/:appointmentId/move-up', ['RECEPTIONIST']),
  route('post', '/clinics/:clinicId/walk-ins', ['RECEPTIONIST']),
  route('get', '/clinics/:clinicId/queue', ['RECEPTIONIST', 'DOCTOR']),
  route('post', '/doctors/me/queue/call-next', ['DOCTOR']),
  route('post', '/appointments/:appointmentId/complete', ['DOCTOR']),
  route('get', '/appointments/:appointmentId/queue-position', ['PATIENT']),

  // Patient journey
  route('get', '/appointments/:appointmentId/journey', ['PATIENT']),

  // Clinical care, visit notes, doctor to-do
  route('get', '/appointments/:appointmentId/tests', ['DOCTOR']),
  route('post', '/appointments/:appointmentId/tests', ['DOCTOR']),
  route('get', '/lab/tests', ['LAB']),
  // Result explanations (KAN-51): the test's own doctor only
  route('get', '/tests/:testId/explanation', ['DOCTOR']),
  route('post', '/tests/:testId/explanation', ['DOCTOR']),
  route('post', '/tests/:testId/explanation/draft', ['DOCTOR']),
  route('post', '/tests/:testId/explanation/:version/approve', ['DOCTOR']),
  route('post', '/tests/:testId/explanation/:version/reject', ['DOCTOR']),
  route('post', '/tests/:testId/start', ['LAB']),
  route('post', '/tests/:testId/result', ['LAB']),
  route('post', '/tests/:testId/release', ['DOCTOR']),
  route('get', '/tests/:testId/result/file', ['PATIENT', 'DOCTOR', 'LAB']),
  route('get', '/me/results', ['PATIENT']),
  route('get', '/appointments/:appointmentId/notes', ['DOCTOR']),
  route('put', '/appointments/:appointmentId/notes', ['DOCTOR']),
  route('get', '/appointments/:appointmentId/notes/versions', ['DOCTOR']),
  route('get', '/appointments/:appointmentId/summary', ['PATIENT']),
  route('get', '/doctors/me/to-do', ['DOCTOR']),

  // Documents (KAN-57): a doctor's own templates and a visit's issued documents
  route('get', '/doctors/me/document-templates', ['DOCTOR']),
  route('post', '/doctors/me/document-templates', ['DOCTOR']),
  route('put', '/doctors/me/document-templates/:templateId', ['DOCTOR']),
  route('delete', '/doctors/me/document-templates/:templateId', ['DOCTOR']),
  route('get', '/appointments/:appointmentId/documents', ['DOCTOR']),
  route('post', '/appointments/:appointmentId/documents', ['DOCTOR']),

  // Referrals (KAN-58): doctors refer, receptionists of the department book
  route('get', '/appointments/:appointmentId/referrals', ['DOCTOR']),
  route('post', '/appointments/:appointmentId/referrals', ['DOCTOR']),
  route('post', '/referrals/:referralId/cancel', ['DOCTOR']),
  route('get', '/referrals', ['RECEPTIONIST']),
  route('post', '/referrals/:referralId/book', ['RECEPTIONIST']),

  // Service approvals (KAN-59): doctors ask, admins decide
  route('get', '/appointments/:appointmentId/approvals', ['DOCTOR']),
  route('post', '/appointments/:appointmentId/approvals', ['DOCTOR']),

  // Repeat visits (KAN-60) and doctor away (KAN-54): receptionists
  route('get', '/appointments/:appointmentId/series', ['RECEPTIONIST']),
  route('post', '/appointments/:appointmentId/series', ['RECEPTIONIST']),
  route('post', '/series/:seriesId/cancel', ['RECEPTIONIST']),
  route('get', '/clinics/:clinicId/absences', ['RECEPTIONIST']),
  route('post', '/clinics/:clinicId/absences', ['RECEPTIONIST']),
  route('post', '/appointments/:appointmentId/reassign', ['RECEPTIONIST']),

  // Admin reporting & chatbot
  route('post', '/admin/chatbot/messages', ['ADMIN']),
  // Chatbot knowledge base: admins edit, doctors review referral changes
  route('get', '/admin/knowledge-base', ['ADMIN']),
  route('get', '/admin/knowledge-base/:entryId', ['ADMIN']),
  route('post', '/admin/knowledge-base', ['ADMIN']),
  route('put', '/admin/knowledge-base/:entryId', ['ADMIN']),
  route('post', '/admin/knowledge-base/:entryId/deactivate', ['ADMIN']),
  route('post', '/admin/knowledge-base/:entryId/reactivate', ['ADMIN']),
  route('get', '/knowledge-base/reviews', ['DOCTOR']),
  route('post', '/knowledge-base/reviews/:versionId/approve', ['DOCTOR']),
  route('post', '/knowledge-base/reviews/:versionId/reject', ['DOCTOR']),
  route('get', '/admin/departments', ['ADMIN']),
  route('post', '/admin/departments', ['ADMIN']),
  route('put', '/admin/departments/:departmentId', ['ADMIN']),
  route('post', '/admin/departments/:departmentId/deactivate', ['ADMIN']),
  route('post', '/admin/departments/:departmentId/reactivate', ['ADMIN']),
  route('post', '/admin/departments/:departmentId/clinics', ['ADMIN']),
  route('put', '/admin/clinics/:clinicId', ['ADMIN']),
  route('post', '/admin/clinics/:clinicId/deactivate', ['ADMIN']),
  route('post', '/admin/clinics/:clinicId/reactivate', ['ADMIN']),
  route('put', '/admin/clinics/:clinicId/staff/:staffId', ['ADMIN']),
  route('delete', '/admin/clinics/:clinicId/staff/:staffId', ['ADMIN']),
  route('get', '/admin/statistics', ['ADMIN']),
  route('get', '/admin/audit-log', ['ADMIN']),
  route('get', '/admin/approvals', ['ADMIN']),
  route('post', '/admin/approvals/:approvalId/decision', ['ADMIN']),
];

function headersFor(role: Role): Record<string, string> {
  if (role === 'PATIENT') {
    return {
      'X-User-Id': SAMPLE_UUID,
      'X-User-Type': 'PATIENT',
      'X-User-Roles': '',
    };
  }
  return {
    'X-User-Id': SAMPLE_UUID,
    'X-User-Type': 'STAFF',
    'X-User-Roles': role,
  };
}

/** Short-circuits after guards succeed so permission tests don't require Postgres/MinIO. */
class GuardPassInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, _next: CallHandler) {
    return of({ ok: true });
  }
}

interface ExpressLayer {
  route?: {
    path: string;
    methods: Record<string, boolean>;
  };
}

function listRegisteredRoutes(app: INestApplication): string[] {
  const expressApp = app.getHttpAdapter().getInstance() as {
    router?: { stack?: ExpressLayer[] };
    _router?: { stack?: ExpressLayer[] };
  };
  const stack = expressApp.router?.stack ?? expressApp._router?.stack ?? [];
  const routes: string[] = [];
  for (const layer of stack) {
    if (!layer.route) continue;
    for (const [method, enabled] of Object.entries(layer.route.methods)) {
      if (enabled && method !== '_all') {
        routes.push(`${method.toUpperCase()} ${layer.route.path}`);
      }
    }
  }
  return routes.sort();
}

describe('Core role permissions matrix (e2e, KAN-34)', () => {
  let app: INestApplication<App>;
  const auditRecord = vi.fn().mockResolvedValue(undefined);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(AuditService)
      .useValue({ record: auditRecord })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalInterceptors(new GuardPassInterceptor());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    auditRecord.mockClear();
  });

  it('covers every registered core route except GET /health', () => {
    const registered = listRegisteredRoutes(app).filter((r) => r !== 'GET /health');
    const matrix = CORE_ROUTES.map((r) => `${r.method.toUpperCase()} ${r.template}`).sort();
    expect(registered).toEqual(matrix);
  });

  it('refuses unauthenticated callers on every protected route with 401', async () => {
    const http = request(app.getHttpServer());
    for (const r of CORE_ROUTES) {
      const res = await http[r.method](r.path);
      expect(res.status, `${r.method.toUpperCase()} ${r.template} without headers`).toBe(401);
      expect(res.body?.error?.code).toBe('UNAUTHENTICATED');
    }
  });

  for (const role of ALL_ROLES) {
    it(`enforces every route permission for role ${role}`, async () => {
      const http = request(app.getHttpServer());
      const headers = headersFor(role);

      for (const r of CORE_ROUTES) {
        auditRecord.mockClear();
        const res = await http[r.method](r.path).set(headers);
        const shouldAllow = r.allowed.includes(role);

        if (shouldAllow) {
          expect(
            res.status,
            `${role} should be allowed on ${r.method.toUpperCase()} ${r.template}`,
          ).not.toBe(401);
          expect(
            res.status,
            `${role} should be allowed on ${r.method.toUpperCase()} ${r.template}`,
          ).not.toBe(403);
        } else {
          expect(
            res.status,
            `${role} should be forbidden on ${r.method.toUpperCase()} ${r.template}`,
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
