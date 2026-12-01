// KAN-37: desk registration and later app sign-up against the real auth DB.
import { Test } from '@nestjs/testing';
import { Logger, type INestApplication } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule, GLOBAL_PREFIX } from '../src/app.module.js';
import { AuditService } from '../src/audit.service.js';
import { hashPassword } from '../src/authentication/password.js';
import { PrismaClient } from '../src/generated/prisma/client.js';

const enabled = Boolean(
  process.env.DATABASE_URL && process.env.SEED_DATABASE_URL,
);
const PASSWORD = 'synthetic-walk-in-password';
let phoneCounter = Math.floor(Math.random() * 1e8);
const phone = () => `+2016${String(phoneCounter++).padStart(8, '0').slice(-8)}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe.skipIf(!enabled)(
  'KAN-37 walk-in registration (real database)',
  { timeout: 15_000 },
  () => {
    let app: INestApplication<App>;
    let seed: PrismaClient;
    let recId: string;
    let recToken: string;
    let passwordHash: string;
    const http = () => request(app.getHttpServer());
    const register = (number: string, name = 'Synthetic Walk In') =>
      http()
        .post('/auth/walk-in-patients')
        .set(bearer(recToken))
        .send({ name, phone: number });

    beforeAll(async () => {
      seed = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: process.env.SEED_DATABASE_URL,
        }),
      });
      passwordHash = await hashPassword(PASSWORD);
      const rec = await seed.account.create({
        data: {
          type: 'STAFF',
          name: 'Synthetic Desk',
          email: `${randomUUID()}@synthetic.test`,
          roles: ['RECEPTIONIST'],
          passwordHash,
        },
      });
      recId = rec.id;
      const module = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();
      app = module.createNestApplication();
      app.setGlobalPrefix(GLOBAL_PREFIX);
      await app.listen(0);
      const login = await http()
        .post('/auth/staff/login')
        .send({ email: rec.email, password: PASSWORD })
        .expect(200);
      recToken = login.body.token;
    });
    afterAll(async () => {
      await app?.close();
      await seed?.$disconnect();
    });

    it('registers an unverified account without exposing credentials or sending a code', async () => {
      const number = phone();
      const result = await register(number, '  Synthetic Walk In  ').expect(
        201,
      );
      expect(result.body).toEqual({
        patient: {
          id: expect.any(String),
          name: 'Synthetic Walk In',
          phone: number,
        },
        existing: false,
      });
      const row = await seed.account.findUniqueOrThrow({
        where: { phone: number },
      });
      expect(row).toMatchObject({
        type: 'PATIENT',
        active: true,
        phoneVerifiedAt: null,
        roles: [],
      });
      expect(row.passwordHash).toMatch(/^\$argon2/);
      expect(row.passwordHash).not.toBe(passwordHash);
      expect(await seed.otpCode.count({ where: { accountId: row.id } })).toBe(
        0,
      );
      expect(await seed.session.count({ where: { accountId: row.id } })).toBe(
        0,
      );
      await http()
        .post('/auth/login')
        .send({ phone: number, password: PASSWORD })
        .expect(401);
      const audit = await seed.auditLog.findMany({
        where: { entityId: row.id, action: 'auth.register_walk_in' },
      });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actorId: recId,
        actorType: 'STAFF',
        outcome: 'SUCCESS',
      });
      expect(JSON.stringify(audit[0].details)).not.toContain(number);
      expect(JSON.stringify(audit[0].details)).not.toContain(
        'Synthetic Walk In',
      );
    });

    it.each([false, true])(
      'reuses a patient unchanged (verified=%s), with the stored name winning',
      async (verified) => {
        const old = await seed.account.create({
          data: {
            type: 'PATIENT',
            name: 'Synthetic Existing',
            phone: phone(),
            passwordHash,
            phoneVerifiedAt: verified ? new Date() : null,
          },
        });
        const result = await register(old.phone!, 'Replacement Name').expect(
          200,
        );
        expect(result.body).toEqual({
          patient: { id: old.id, name: old.name, phone: old.phone },
          existing: true,
        });
        expect(
          await seed.account.findUniqueOrThrow({ where: { id: old.id } }),
        ).toEqual(old);
        expect(
          await seed.auditLog.count({
            where: { entityId: old.id, action: 'auth.register_walk_in' },
          }),
        ).toBe(0);
      },
    );

    it.each(['STAFF', 'INACTIVE'] as const)(
      'refuses a %s phone without exposing or changing its account',
      async (kind) => {
        const row = await seed.account.create({
          data: {
            type: kind === 'STAFF' ? 'STAFF' : 'PATIENT',
            name: 'Private Synthetic Account',
            email: kind === 'STAFF' ? `${randomUUID()}@synthetic.test` : null,
            phone: phone(),
            active: kind !== 'INACTIVE',
            passwordHash,
            roles: kind === 'STAFF' ? ['DOCTOR'] : [],
          },
        });
        const refused = await register(row.phone!).expect(409);
        expect(refused.body.error.code).toBe('PHONE_TAKEN');
        expect(JSON.stringify(refused.body)).not.toContain(row.id);
        expect(JSON.stringify(refused.body)).not.toContain(row.name);
        expect(
          await seed.account.findUniqueOrThrow({ where: { id: row.id } }),
        ).toEqual(row);
      },
    );

    it('creates one account for simultaneous registrations and reuses the winner without overwriting it', async () => {
      const number = phone();
      const results = await Promise.all([
        register(number, 'First Synthetic'),
        register(number, 'Second Synthetic'),
      ]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        200, 201,
      ]);
      const created = results.find((r) => r.status === 201)!;
      const reused = results.find((r) => r.status === 200)!;
      expect(reused.body).toEqual({ ...created.body, existing: true });
      expect(await seed.account.count({ where: { phone: number } })).toBe(1);
      expect(
        await seed.auditLog.count({
          where: {
            entityId: created.body.patient.id,
            action: 'auth.register_walk_in',
          },
        }),
      ).toBe(1);
    });

    it('rolls registration back if auditing fails, redacts query arguments and allows a clean retry', async () => {
      const number = phone();
      const logger = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const audit = vi
        .spyOn(app.get(AuditService), 'record')
        .mockRejectedValueOnce(new Error('Private synthetic query arguments'));
      try {
        const result = await register(number).expect(500);
        expect(result.body.error.code).toBe('INTERNAL');
        expect(JSON.stringify(result.body)).not.toContain('Private synthetic');
        expect(JSON.stringify(logger.mock.calls)).not.toContain(
          'Private synthetic',
        );
        expect(await seed.account.count({ where: { phone: number } })).toBe(0);
      } finally {
        audit.mockRestore();
        logger.mockRestore();
      }
      await register(number).expect(201);
    });

    it.each([
      { name: ' ', phone: '+201000000001' },
      { name: 'Synthetic', phone: 'invalid' },
      { name: 'Synthetic', phone: '+201000000001', roles: ['ADMIN'] },
      { name: 'Synthetic', phone: '+201000000001', patientId: randomUUID() },
    ])(
      'validates the desk body before creating an account: %j',
      async (body) => {
        const result = await http()
          .post('/auth/walk-in-patients')
          .set(bearer(recToken))
          .send(body)
          .expect(400);
        expect(result.body.error.code).toBe('VALIDATION_FAILED');
      },
    );

    it('requires a real active receptionist session before body validation, ignoring forged headers', async () => {
      await http().post('/auth/walk-in-patients').send({}).expect(401);
      await http()
        .post('/auth/walk-in-patients')
        .set({
          'X-User-Id': recId,
          'X-User-Type': 'STAFF',
          'X-User-Roles': 'RECEPTIONIST',
        })
        .send({})
        .expect(401);
      for (const role of [
        'DOCTOR',
        'ADMIN',
        'PATIENT',
        'INACTIVE',
        'EXPIRED',
        'REVOKED',
      ] as const) {
        const account = await seed.account.create({
          data: {
            type: role === 'PATIENT' ? 'PATIENT' : 'STAFF',
            name: 'Synthetic Access',
            phone: role === 'PATIENT' ? phone() : null,
            email: role !== 'PATIENT' ? `${randomUUID()}@synthetic.test` : null,
            passwordHash,
            active: role !== 'INACTIVE',
            roles:
              role === 'PATIENT'
                ? []
                : [
                    role === 'DOCTOR' || role === 'ADMIN'
                      ? role
                      : 'RECEPTIONIST',
                  ],
          },
        });
        const token = randomBytes(32).toString('base64url');
        await seed.session.create({
          data: {
            accountId: account.id,
            tokenHash: createHash('sha256').update(token).digest('hex'),
            expiresAt: new Date(
              Date.now() + (role === 'EXPIRED' ? -60_000 : 60_000),
            ),
            revokedAt: role === 'REVOKED' ? new Date() : null,
          },
        });
        await http()
          .post('/auth/walk-in-patients')
          .set(bearer(token))
          .send({})
          .expect(['DOCTOR', 'ADMIN', 'PATIENT'].includes(role) ? 403 : 401);
      }
    });

    it('lets a walk-in later sign up, verify and log in without losing their booked visits', async () => {
      const number = phone();
      const registered = await register(number).expect(201);
      const id = registered.body.patient.id as string;
      const doctor = await seed.account.create({
        data: {
          type: 'STAFF',
          name: 'Synthetic Doctor',
          email: `${randomUUID()}@synthetic.test`,
          roles: ['DOCTOR'],
          passwordHash,
        },
      });
      const department = await seed.department.create({
        data: { kind: 'CLINICAL', nameAr: 'تجريبي', nameEn: 'Synthetic' },
      });
      const clinic = await seed.clinic.create({
        data: {
          departmentId: department.id,
          nameAr: 'تجريبية',
          nameEn: 'Synthetic',
          building: 'A',
          floor: '1',
          directionsAr: 'تجريبي',
          directionsEn: 'Synthetic',
        },
      });
      const slot = await seed.slot.create({
        data: {
          clinicId: clinic.id,
          doctorId: doctor.id,
          startsAt: new Date(),
          endsAt: new Date(Date.now() + 900_000),
        },
      });
      const visit = await seed.appointment.create({
        data: {
          slotId: slot.id,
          patientId: id,
          status: 'CHECKED_IN',
          checkedInAt: new Date(),
        },
      });
      const sent = await http()
        .post('/auth/register')
        .send({
          name: 'Patient Chosen Name',
          phone: number,
          password: PASSWORD,
        })
        .expect(201);
      await http()
        .post('/auth/verify-phone')
        .send({ phone: number, code: sent.body.simulatedCode })
        .expect(204);
      const login = await http()
        .post('/auth/login')
        .send({ phone: number, password: PASSWORD })
        .expect(200);
      expect(login.body.user.id).toBe(id);
      expect(login.body.user.name).toBe('Patient Chosen Name');
      expect(await seed.account.count({ where: { phone: number } })).toBe(1);
      expect(
        (await seed.appointment.findUniqueOrThrow({ where: { id: visit.id } }))
          .patientId,
      ).toBe(id);
    });
  },
);
