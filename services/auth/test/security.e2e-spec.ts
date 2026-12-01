// Behavioral security test cases for the auth service (KAN-35).
// Tests fail-closed forward-auth (/auth/check) under malformed/forged tokens,
// verifies OTP codes and full phone numbers never leak into logs, verifies
// mass-assignment rejection, and proves unexpected exceptions never leak
// passwords, OTP codes, or session tokens in HTTP responses or logs.
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { vi } from 'vitest';
import { AppModule, GLOBAL_PREFIX } from '../src/app.module.js';
import { AuditService } from '../src/audit.service.js';
import { OtpService } from '../src/authentication/otp.service.js';
import { SessionService } from '../src/authentication/session.service.js';
import { PrismaService } from '../src/prisma.service.js';

describe('Auth behavioral security tests (e2e, KAN-35)', () => {
  let app: INestApplication<App>;
  const auditRecord = vi.fn().mockResolvedValue(undefined);
  const validate = vi.fn();
  const otpCreate = vi.fn();
  const otpFindMany = vi.fn();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(AuditService)
      .useValue({ record: auditRecord })
      .overrideProvider(SessionService)
      .useValue({ validate, create: vi.fn(), revoke: vi.fn(), revokeAll: vi.fn() })
      .overrideProvider(PrismaService)
      .useValue({
        otpCode: {
          findMany: otpFindMany,
          create: otpCreate,
        },
      })
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix(GLOBAL_PREFIX);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    auditRecord.mockClear();
    validate.mockReset();
    otpCreate.mockReset();
    otpFindMany.mockReset();
    vi.restoreAllMocks();
  });

  describe('Forward-auth /auth/check fails closed on hostile Authorization headers', () => {
    it.each([
      ['missing Authorization header', undefined],
      ['Basic auth instead of Bearer', 'Basic dXNlcjpwYXNz'],
      ['empty Bearer token', 'Bearer '],
      ['SQLi token payload', "Bearer ' OR '1'='1"],
      ['invalid/revoked token', 'Bearer revoked-or-expired-token'],
    ])('refuses %s with 401 and emits zero X-User-* headers', async (_label, authHeader) => {
      validate.mockResolvedValue(null);
      const req = request(app.getHttpServer()).get('/auth/check');
      if (authHeader !== undefined) req.set('Authorization', authHeader);

      const res = await req.expect(401);
      expect(res.body?.error?.code).toBe('UNAUTHENTICATED');
      expect(res.headers['x-user-id']).toBeUndefined();
      expect(res.headers['x-user-type']).toBeUndefined();
      expect(res.headers['x-user-roles']).toBeUndefined();
    });
  });

  describe('OTP logging redaction behavior', () => {
    it('never writes the 6-digit verification code or full phone number to logs', async () => {
      const logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      otpFindMany.mockResolvedValue([]);
      otpCreate.mockResolvedValue({ id: '00000000-0000-4000-8000-000000000099' });

      const otpService = app.get(OtpService);
      const sent = await otpService.send({
        id: '00000000-0000-4000-8000-000000000001',
        phone: '+201099887766',
      });

      expect(sent.simulatedCode).toMatch(/^\d{6}$/);
      expect(logSpy).toHaveBeenCalledTimes(1);
      const logged = String(logSpy.mock.calls[0]?.[0] ?? '');
      expect(logged).not.toContain(sent.simulatedCode);
      expect(logged).not.toContain('+201099887766');
      expect(logged).toContain('…766');
    });
  });

  describe('Mass-assignment & validation defense', () => {
    it('rejects unexpected extra fields on POST /auth/login with 400 VALIDATION_FAILED', async () => {
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .send({
          phone: '+201000000006',
          password: 'demo-password',
          roles: ['ADMIN'],
        })
        .expect(400);
      expect(res.body?.error?.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('Error & log leakage under unexpected runtime failure', () => {
    it('never leaks passwords, OTP codes, or session tokens in HTTP responses or logs', async () => {
      const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      validate.mockRejectedValue(
        Object.assign(
          new Error('Session lookup failed: password=my-secret-pw code=654321 token=tok_live_abc'),
          { code: 'ECONNREFUSED' },
        ),
      );

      const res = await request(app.getHttpServer())
        .get('/auth/check')
        .set('Authorization', 'Bearer tok_live_abc')
        .expect(500);

      expect(res.body).toEqual({
        error: { code: 'INTERNAL', message: 'Something went wrong.' },
      });
      const bodyText = JSON.stringify(res.body);
      expect(bodyText).not.toContain('my-secret-pw');
      expect(bodyText).not.toContain('654321');
      expect(bodyText).not.toContain('tok_live_abc');

      expect(errorSpy).toHaveBeenCalledTimes(1);
      const logged = errorSpy.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
      expect(logged).not.toContain('my-secret-pw');
      expect(logged).not.toContain('654321');
      expect(logged).not.toContain('tok_live_abc');
    });
  });
});
