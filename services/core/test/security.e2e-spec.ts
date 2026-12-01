// Behavioral security test cases for the core service (KAN-35).
// Sends real adversarial HTTP requests against the NestJS core app and verifies
// fail-closed identity parsing, privilege-escalation refusal, SQLi/path-traversal
// parameter rejection, mass-assignment rejection, medical-data boundary enforcement,
// and redacted HTTP/log output when unexpected runtime errors occur.
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { AppointmentsService } from '../src/modules/appointments/appointments.service.js';
import { AuditService } from '../src/shared/audit.service.js';

const VALID_UUID = '00000000-0000-4000-8000-000000000001';

const DOCTOR_HEADERS = {
  'X-User-Id': VALID_UUID,
  'X-User-Type': 'STAFF',
  'X-User-Roles': 'DOCTOR',
};

const PATIENT_HEADERS = {
  'X-User-Id': VALID_UUID,
  'X-User-Type': 'PATIENT',
  'X-User-Roles': '',
};

const RECEPTIONIST_HEADERS = {
  'X-User-Id': VALID_UUID,
  'X-User-Type': 'STAFF',
  'X-User-Roles': 'RECEPTIONIST',
};

const ADMIN_HEADERS = {
  'X-User-Id': VALID_UUID,
  'X-User-Type': 'STAFF',
  'X-User-Roles': 'ADMIN',
};

describe('Core behavioral security tests (e2e, KAN-35)', () => {
  let app: INestApplication<App>;
  const auditRecord = vi.fn().mockResolvedValue(undefined);
  const listForPatient = vi.fn();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(AuditService)
      .useValue({ record: auditRecord })
      .overrideProvider(AppointmentsService)
      .useValue({
        listForPatient,
        book: vi.fn(),
        getOne: vi.fn(),
        listMyClinics: vi.fn(),
        listForClinicDay: vi.fn(),
        listForDoctorDay: vi.fn(),
      })
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    auditRecord.mockClear();
    listForPatient.mockReset();
    vi.restoreAllMocks();
  });

  describe('Identity header tampering & privilege escalation (fail-closed)', () => {
    it.each([
      ['missing all headers', {}],
      ['SQL injection in X-User-Id', { 'X-User-Id': "' OR 1=1--", 'X-User-Type': 'STAFF', 'X-User-Roles': 'ADMIN' }],
      ['non-UUID X-User-Id', { 'X-User-Id': 'admin', 'X-User-Type': 'STAFF', 'X-User-Roles': 'ADMIN' }],
      ['invalid X-User-Type', { 'X-User-Id': VALID_UUID, 'X-User-Type': 'SUPERADMIN', 'X-User-Roles': 'ADMIN' }],
      ['unknown staff role', { 'X-User-Id': VALID_UUID, 'X-User-Type': 'STAFF', 'X-User-Roles': 'SUPERADMIN' }],
      ['patient trying to inject ADMIN role', { 'X-User-Id': VALID_UUID, 'X-User-Type': 'PATIENT', 'X-User-Roles': 'ADMIN' }],
    ])('rejects %s with 401 UNAUTHENTICATED', async (_label, headers) => {
      const res = await request(app.getHttpServer())
        .get('/admin/departments')
        .set(headers)
        .expect(401);
      expect(res.body?.error?.code).toBe('UNAUTHENTICATED');
    });
  });

  describe('SQL injection, path traversal & mass-assignment input defense', () => {
    it.each([
      ['SQLi in appointmentId', `/appointments/${encodeURIComponent("' OR 1=1--")}`],
      ['path traversal in appointmentId', '/appointments/..%2F..%2Fetc%2Fpasswd'],
      ['non-UUID clinicId', '/clinics/not-a-valid-uuid/queue'],
    ])('rejects %s with 404 NOT_FOUND instead of 500', async (_label, path) => {
      const res = await request(app.getHttpServer())
        .get(path)
        .set(DOCTOR_HEADERS)
        .expect(404);
      expect(res.body?.error?.code).toBe('NOT_FOUND');
    });

    it('rejects mass-assignment extra fields with 400 VALIDATION_FAILED', async () => {
      const res = await request(app.getHttpServer())
        .put(`/appointments/${VALID_UUID}/notes`)
        .set(DOCTOR_HEADERS)
        .send({
          baseVersion: 0,
          clinicalNotes: 'Routine checkup.',
          isAdmin: true,
          patientId: VALID_UUID,
        })
        .expect(400);
      expect(res.body?.error?.code).toBe('VALIDATION_FAILED');
    });

    it('rejects oversized medical notes payload with 400 VALIDATION_FAILED', async () => {
      const res = await request(app.getHttpServer())
        .put(`/appointments/${VALID_UUID}/notes`)
        .set(DOCTOR_HEADERS)
        .send({
          baseVersion: 0,
          clinicalNotes: 'A'.repeat(20_001),
        })
        .expect(400);
      expect(res.body?.error?.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('Medical records isolation for non-clinical roles', () => {
    const medicalRoutes = [
      { method: 'get' as const, path: `/appointments/${VALID_UUID}/notes` },
      { method: 'get' as const, path: `/appointments/${VALID_UUID}/notes/versions` },
      { method: 'get' as const, path: `/appointments/${VALID_UUID}/tests` },
      { method: 'get' as const, path: `/tests/${VALID_UUID}/result/file` },
      { method: 'get' as const, path: `/appointments/${VALID_UUID}/summary` },
    ];

    it.each([
      ['RECEPTIONIST', RECEPTIONIST_HEADERS],
      ['ADMIN', ADMIN_HEADERS],
    ])('blocks %s from all medical record routes with 403 + audit', async (_role, headers) => {
      for (const r of medicalRoutes) {
        auditRecord.mockClear();
        const res = await request(app.getHttpServer())[r.method](r.path).set(headers).expect(403);
        expect(res.body?.error?.code).toBe('FORBIDDEN');
        expect(auditRecord).toHaveBeenCalledWith(
          expect.objectContaining({ action: 'access.forbidden', outcome: 'DENIED' }),
        );
      }
    });
  });

  describe('Error & log leakage under unexpected runtime failure', () => {
    it('never leaks medical notes, passwords, or stack traces in HTTP responses or logs', async () => {
      const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      listForPatient.mockRejectedValue(
        Object.assign(
          new Error(
            'Prisma error: clinicalNotes="Patient has acute pericarditis" password=db-secret-pw code=739201',
          ),
          { code: 'P2025' },
        ),
      );

      const res = await request(app.getHttpServer())
        .get('/me/appointments')
        .set(PATIENT_HEADERS)
        .expect(500);

      // HTTP response must be generic (no stack trace, no medical note, no secrets)
      expect(res.body).toEqual({
        error: { code: 'INTERNAL', message: 'Something went wrong.' },
      });
      const bodyText = JSON.stringify(res.body);
      expect(bodyText).not.toContain('pericarditis');
      expect(bodyText).not.toContain('db-secret-pw');
      expect(bodyText).not.toContain('739201');

      // Server error logs must also be redacted
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const logged = errorSpy.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
      expect(logged).not.toContain('pericarditis');
      expect(logged).not.toContain('db-secret-pw');
      expect(logged).not.toContain('739201');
    });
  });
});
