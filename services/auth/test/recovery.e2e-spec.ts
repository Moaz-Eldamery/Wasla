// KAN-24: recovery, contact ownership and persistent limits against Postgres.
import { Test } from '@nestjs/testing';
import { Logger, type INestApplication } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule, GLOBAL_PREFIX } from '../src/app.module.js';
import { AuditService } from '../src/audit.service.js';
import {
  hashPassword,
  verifyPassword,
} from '../src/authentication/password.js';
import { PrismaClient } from '../src/generated/prisma/client.js';

const enabled = Boolean(
  process.env.DATABASE_URL && process.env.SEED_DATABASE_URL,
);
const PASSWORD = 'synthetic-original-password';
const NEW_PASSWORD = 'synthetic-replacement-password';
const digest = (text: string) =>
  createHash('sha256').update(text).digest('hex');
let phoneCounter = Math.floor(Math.random() * 1e8);
const phone = () => `+2015${String(phoneCounter++).padStart(8, '0').slice(-8)}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

// These cases include several real Argon2 hashes and HTTP/database requests.
describe.skipIf(!enabled)(
  'KAN-24 patient recovery (real database)',
  { timeout: 15_000 },
  () => {
    let app: INestApplication<App>;
    let seed: PrismaClient;
    const http = () => request(app.getHttpServer());
    const login = (number: string, password = PASSWORD) =>
      http().post('/auth/login').send({ phone: number, password });
    const resetRequest = (number: string) =>
      http().post('/auth/password-reset/request').send({ phone: number });
    const reset = (number: string, code: string, password = NEW_PASSWORD) =>
      http()
        .post('/auth/password-reset/confirm')
        .send({ phone: number, code, password });
    const profile = (token: string) =>
      http().get('/auth/me/profile').set(bearer(token));
    const changeRequest = (token: string, number: string) =>
      http()
        .post('/auth/me/phone-change/request')
        .set(bearer(token))
        .send({ phone: number });
    const change = (token: string, number: string, code: string) =>
      http()
        .post('/auth/me/phone-change/confirm')
        .set(bearer(token))
        .send({ phone: number, code });
    const patient = async () => {
      const row = await seed.account.create({
        data: {
          type: 'PATIENT',
          name: 'Synthetic Patient',
          phone: phone(),
          passwordHash: await hashPassword(PASSWORD),
          phoneVerifiedAt: new Date(),
        },
      });
      const result = await login(row.phone!).expect(200);
      return { ...row, token: result.body.token as string, phone: row.phone! };
    };

    beforeAll(async () => {
      seed = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: process.env.SEED_DATABASE_URL,
        }),
      });
      const module = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();
      app = module.createNestApplication();
      app.setGlobalPrefix(GLOBAL_PREFIX);
      await app.listen(0);
    });
    afterAll(async () => {
      await app?.close();
      await seed?.$disconnect();
    });

    it('resets only with a valid recovery code and logs out every device', async () => {
      const p = await patient();
      const second = await login(p.phone).expect(200);
      const sent = await resetRequest(p.phone).expect(202);
      const stored = await seed.otpCode.findFirstOrThrow({
        where: { accountId: p.id, purpose: 'PASSWORD_RESET' },
      });
      expect(stored.codeHash).toBe(digest(sent.body.simulatedCode));
      expect(stored.codeHash).not.toBe(sent.body.simulatedCode);
      await reset(p.phone, sent.body.simulatedCode).expect(204);
      for (const token of [p.token, second.body.token]) {
        await http().get('/auth/check').set(bearer(token)).expect(401);
        await profile(token).expect(401);
      }
      await login(p.phone).expect(401);
      await login(p.phone, NEW_PASSWORD).expect(200);
      await reset(p.phone, sent.body.simulatedCode).expect(400);
      const events = await seed.auditLog.findMany({
        where: { actorId: p.id, action: { startsWith: 'auth.password_reset' } },
      });
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: 'auth.password_reset',
            outcome: 'SUCCESS',
            details: { sessionsRevoked: 2 },
          }),
        ]),
      );
      const serialized = JSON.stringify(events, (_key, value: unknown) =>
        typeof value === 'bigint' ? value.toString() : value,
      );
      for (const secret of [
        p.phone,
        PASSWORD,
        NEW_PASSWORD,
        sent.body.simulatedCode,
      ])
        expect(serialized).not.toContain(secret);
    }, 15_000);

    it.each(['unknown', 'inactive', 'unverified', 'staff'] as const)(
      'gives %s phones a decoy and cannot reset them',
      async (kind) => {
        const number = phone();
        const originalHash = await hashPassword(PASSWORD);
        const row =
          kind === 'unknown'
            ? null
            : await seed.account.create({
                data: {
                  type: kind === 'staff' ? 'STAFF' : 'PATIENT',
                  name: 'Synthetic Ineligible',
                  phone: number,
                  email:
                    kind === 'staff' ? `${randomUUID()}@synthetic.test` : null,
                  roles: kind === 'staff' ? ['DOCTOR'] : [],
                  active: kind !== 'inactive',
                  phoneVerifiedAt: kind === 'unverified' ? null : new Date(),
                  passwordHash: originalHash,
                },
              });
        const sent = await resetRequest(number).expect(202);
        expect(Object.keys(sent.body).sort()).toEqual([
          'expiresAt',
          'simulatedCode',
        ]);
        expect(sent.body.simulatedCode).toMatch(/^\d{6}$/);
        const invalid = await reset(number, sent.body.simulatedCode).expect(
          400,
        );
        expect(invalid.body.error).toMatchObject({
          code: 'CODE_INVALID',
          message: 'Invalid or expired code.',
        });
        if (row)
          expect(
            (await seed.account.findUniqueOrThrow({ where: { id: row.id } }))
              .passwordHash,
          ).toBe(originalHash);
      },
    );

    it('commits five wrong guesses, refuses the right code afterward, and allows a fresh challenge', async () => {
      const p = await patient();
      const sent = await resetRequest(p.phone).expect(202);
      const wrong = sent.body.simulatedCode === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i++) await reset(p.phone, wrong).expect(400);
      expect(
        (
          await seed.otpCode.findFirstOrThrow({
            where: { accountId: p.id, purpose: 'PASSWORD_RESET' },
          })
        ).attempts,
      ).toBe(5);
      await reset(p.phone, sent.body.simulatedCode).expect(400);
      const fresh = await resetRequest(p.phone).expect(202);
      await reset(p.phone, fresh.body.simulatedCode).expect(204);
    });

    it('refuses expired recovery codes without altering the password', async () => {
      const p = await patient();
      const sent = await resetRequest(p.phone).expect(202);
      await seed.otpCode.updateMany({
        where: { accountId: p.id, purpose: 'PASSWORD_RESET' },
        data: { expiresAt: new Date(0) },
      });
      await reset(p.phone, sent.body.simulatedCode).expect(400);
      await login(p.phone).expect(200);
    });

    it('allows only one simultaneous use of a reset code', async () => {
      const p = await patient();
      const sent = await resetRequest(p.phone).expect(202);
      const results = await Promise.all([
        reset(p.phone, sent.body.simulatedCode, 'synthetic-first-password'),
        reset(p.phone, sent.body.simulatedCode, 'synthetic-second-password'),
      ]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        204, 400,
      ]);
      const final = await seed.account.findUniqueOrThrow({
        where: { id: p.id },
      });
      expect(
        await verifyPassword(
          final.passwordHash,
          results[0].status === 204
            ? 'synthetic-first-password'
            : 'synthetic-second-password',
        ),
      ).toBe(true);
      await profile(p.token).expect(401);
    });

    it.each(['existing', 'unknown'])(
      'serializes simultaneous sends for an %s phone',
      async (kind) => {
        const number = kind === 'existing' ? (await patient()).phone : phone();
        const results = await Promise.all(
          Array.from({ length: 6 }, () => resetRequest(number)),
        );
        expect(results.filter((r) => r.status === 202)).toHaveLength(3);
        expect(results.filter((r) => r.status === 429)).toHaveLength(3);
        for (const limited of results.filter((r) => r.status === 429))
          expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
        const keyHash = digest(`otp-send:${number}`);
        await seed.rateLimit.update({
          where: { keyHash },
          data: {
            windowStartedAt: new Date(Date.now() - 3_600_001),
            blockedUntil: new Date(0),
            attemptedAt: [],
          },
        });
        await resetRequest(number).expect(202);
      },
    );

    it('reads and replaces only the signed-in patient profile, and can clear the contact', async () => {
      const p = await patient();
      const other = await patient();
      await profile(p.token).expect(200, {
        id: p.id,
        name: p.name,
        phone: p.phone,
        emergencyContact: null,
      });
      const contact = { name: 'Synthetic Contact', phone: phone() };
      await http()
        .put('/auth/me/profile')
        .set(bearer(p.token))
        .send({ name: ' Updated Patient ', emergencyContact: contact })
        .expect(200, {
          id: p.id,
          name: 'Updated Patient',
          phone: p.phone,
          emergencyContact: contact,
        });
      expect((await profile(other.token)).body.name).toBe(other.name);
      await http()
        .put('/auth/me/profile')
        .set(bearer(p.token))
        .send({ name: 'Updated Patient', emergencyContact: null })
        .expect(200);
      expect((await profile(p.token)).body.emergencyContact).toBeNull();
    });

    it.each([
      { name: 'Synthetic', emergencyContact: null, id: randomUUID() },
      { name: 'Synthetic', emergencyContact: { name: 'Only Name' } },
      {
        name: 'Synthetic',
        emergencyContact: { name: 'Contact', phone: '+123' },
      },
      { name: '  ', emergencyContact: null },
      { name: 'Synthetic' },
    ])('refuses invalid or extra profile fields %#', async (body) => {
      const p = await patient();
      await http()
        .put('/auth/me/profile')
        .set(bearer(p.token))
        .send(body)
        .expect(400);
      expect((await profile(p.token)).body.name).toBe(p.name);
    });

    it('keeps the old phone until the new phone is verified, then changes the login identifier', async () => {
      const p = await patient();
      const number = phone();
      const sent = await changeRequest(p.token, number).expect(202);
      expect((await profile(p.token)).body.phone).toBe(p.phone);
      const wrong = sent.body.simulatedCode === '000000' ? '111111' : '000000';
      await change(p.token, number, wrong).expect(400);
      expect((await profile(p.token)).body.phone).toBe(p.phone);
      await change(p.token, number, sent.body.simulatedCode).expect(200);
      expect((await profile(p.token)).body.phone).toBe(number);
      await login(p.phone).expect(401);
      await login(number).expect(200);
      await change(p.token, number, sent.body.simulatedCode).expect(400);
    });

    it('binds a phone code to its patient, target and purpose', async () => {
      const p = await patient();
      const other = await patient();
      const number = phone();
      const sent = await changeRequest(p.token, number).expect(202);
      await change(other.token, number, sent.body.simulatedCode).expect(400);
      await change(p.token, phone(), sent.body.simulatedCode).expect(400);
      await reset(p.phone, sent.body.simulatedCode).expect(400);
      await change(p.token, number, sent.body.simulatedCode).expect(200);
    });

    it('refuses a phone already held by another account, including concurrent claims', async () => {
      const p = await patient();
      const other = await patient();
      await changeRequest(p.token, other.phone).expect(409);
      const number = phone();
      const first = await changeRequest(p.token, number).expect(202);
      const second = await changeRequest(other.token, number).expect(202);
      const results = await Promise.all([
        change(p.token, number, first.body.simulatedCode),
        change(other.token, number, second.body.simulatedCode),
      ]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        200, 409,
      ]);
      expect(await seed.account.count({ where: { phone: number } })).toBe(1);
    });

    it('invalidates old recovery codes when the phone changes', async () => {
      const p = await patient();
      const resetCode = await resetRequest(p.phone).expect(202);
      const number = phone();
      const changeCode = await changeRequest(p.token, number).expect(202);
      await change(p.token, number, changeCode.body.simulatedCode).expect(200);
      await reset(number, resetCode.body.simulatedCode).expect(400);
      await reset(p.phone, resetCode.body.simulatedCode).expect(400);
      await login(number).expect(200);
    });

    it('limits phone-change sends by patient even when every target is different', async () => {
      const p = await patient();
      for (let i = 0; i < 3; i++)
        await changeRequest(p.token, phone()).expect(202);
      await changeRequest(p.token, phone()).expect(429);
    });

    it.each(['patient', 'unknown', 'staff'])(
      'enforces the login cooldown for %s identifiers',
      async (kind) => {
        const p = kind === 'patient' ? await patient() : null;
        const identifier =
          p?.phone ??
          (kind === 'staff' ? `${randomUUID()}@synthetic.test` : phone());
        if (kind === 'staff')
          await seed.account.create({
            data: {
              type: 'STAFF',
              name: 'Synthetic Staff',
              email: identifier,
              roles: ['DOCTOR'],
              passwordHash: await hashPassword(PASSWORD),
            },
          });
        const attempt = (password = 'wrong') =>
          kind === 'staff'
            ? http()
                .post('/auth/staff/login')
                .send({ email: identifier.toUpperCase(), password })
            : login(identifier, password);
        const results = await Promise.all(
          Array.from({ length: 8 }, () => attempt()),
        );
        expect(results.filter((r) => r.status === 401)).toHaveLength(5);
        expect(results.filter((r) => r.status === 429)).toHaveLength(3);
        const limited = await attempt(PASSWORD).expect(429);
        expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
        const keyHash = digest(
          `login:${kind === 'staff' ? 'STAFF' : 'PATIENT'}:${identifier}`,
        );
        await seed.rateLimit.update({
          where: { keyHash },
          data: {
            windowStartedAt: new Date(Date.now() - 900_001),
            blockedUntil: new Date(0),
            attemptedAt: [],
          },
        });
        await attempt(PASSWORD).expect(kind === 'unknown' ? 401 : 200);
      },
    );

    it('clears earlier login failures after success', async () => {
      const p = await patient();
      for (let i = 0; i < 4; i++) await login(p.phone, 'wrong').expect(401);
      await login(p.phone).expect(200);
      for (let i = 0; i < 4; i++) await login(p.phone, 'wrong').expect(401);
      await login(p.phone).expect(200);
    });

    it.each(['sends', 'logins'])(
      'keeps recent %s in a rolling window when the oldest attempt expires',
      async (kind) => {
        const p = await patient();
        const sends = kind === 'sends';
        const period = sends ? 3_600_000 : 900_000;
        const limit = sends ? 3 : 5;
        const now = Date.now();
        const keyHash = digest(
          `${sends ? 'otp-send' : 'login:PATIENT'}:${p.phone}`,
        );
        const data = {
          windowStartedAt: new Date(now - period - 1_000),
          attempts: limit,
          blockedUntil: new Date(0),
          attemptedAt: [
            new Date(now - period - 1_000),
            ...Array.from(
              { length: limit - 1 },
              (_, i) => new Date(now - 10_000 + i),
            ),
          ],
        };
        await seed.rateLimit.upsert({
          where: { keyHash },
          create: { keyHash, ...data },
          update: data,
        });
        if (sends) {
          await resetRequest(p.phone).expect(202);
          await resetRequest(p.phone).expect(429);
        } else {
          await login(p.phone, 'wrong').expect(401);
          await login(p.phone).expect(429);
        }
      },
    );

    it('rolls back the new password, revoked sessions and consumed code if auditing fails', async () => {
      const p = await patient();
      const sent = await resetRequest(p.phone).expect(202);
      const logger = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const audit = vi
        .spyOn(app.get(AuditService), 'record')
        .mockRejectedValueOnce(
          new Error(`Database: ${NEW_PASSWORD} ${p.phone}`),
        );
      try {
        const failed = await reset(p.phone, sent.body.simulatedCode).expect(
          500,
        );
        expect(JSON.stringify(failed.body)).not.toContain(p.phone);
        expect(JSON.stringify(logger.mock.calls)).not.toContain(NEW_PASSWORD);
      } finally {
        audit.mockRestore();
        logger.mockRestore();
      }
      await profile(p.token).expect(200);
      await login(p.phone).expect(200);
      await reset(p.phone, sent.body.simulatedCode).expect(204);
    });

    it('rolls back a profile change and a phone change if auditing fails', async () => {
      const p = await patient();
      const audit = vi.spyOn(app.get(AuditService), 'record');
      audit.mockRejectedValueOnce(new Error('Synthetic audit outage'));
      await http()
        .put('/auth/me/profile')
        .set(bearer(p.token))
        .send({ name: 'Should Roll Back', emergencyContact: null })
        .expect(500);
      audit.mockRestore();
      expect((await profile(p.token)).body.name).toBe(p.name);
      const number = phone();
      const sent = await changeRequest(p.token, number).expect(202);
      const again = vi
        .spyOn(app.get(AuditService), 'record')
        .mockRejectedValueOnce(new Error('Synthetic audit outage'));
      try {
        await change(p.token, number, sent.body.simulatedCode).expect(500);
      } finally {
        again.mockRestore();
      }
      expect((await profile(p.token)).body.phone).toBe(p.phone);
      await change(p.token, number, sent.body.simulatedCode).expect(200);
    });

    it('keeps emergency contacts and limit counters inaccessible to the core DB user', async () => {
      const privileges = await seed.$queryRaw<
        { contact: boolean; counters: boolean }[]
      >`
      SELECT has_column_privilege('wasla_core', 'auth.accounts', 'emergency_contact_phone', 'SELECT') AS contact,
        has_table_privilege('wasla_core', 'auth.rate_limits', 'SELECT') AS counters`;
      expect(privileges).toEqual([{ contact: false, counters: false }]);
    });

    it('never leaves an old-password login live after a simultaneous reset', async () => {
      for (let i = 0; i < 3; i++) {
        const p = await patient();
        const sent = await resetRequest(p.phone).expect(202);
        const [recovered, signingIn] = await Promise.all([
          reset(p.phone, sent.body.simulatedCode),
          login(p.phone),
        ]);
        expect(recovered.status).toBe(204);
        expect([200, 401]).toContain(signingIn.status);
        if (signingIn.status === 200) {
          await http()
            .get('/auth/check')
            .set(bearer(signingIn.body.token))
            .expect(401);
        }
        await login(p.phone, NEW_PASSWORD).expect(200);
      }
    });

    it('does not create a login session when the success cannot be audited', async () => {
      const p = await patient();
      const before = await seed.session.count({ where: { accountId: p.id } });
      const audit = vi
        .spyOn(app.get(AuditService), 'record')
        .mockRejectedValueOnce(new Error('Synthetic audit outage'));
      try {
        await login(p.phone).expect(500);
      } finally {
        audit.mockRestore();
      }
      expect(await seed.session.count({ where: { accountId: p.id } })).toBe(
        before,
      );
    });
  },
);
