import { Test } from '@nestjs/testing';
import { Logger, type INestApplication } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule, GLOBAL_PREFIX } from '../src/app.module.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { SessionService } from '../src/authentication/session.service.js';
import { hashPassword } from '../src/authentication/password.js';
import { AuditService } from '../src/audit.service.js';
const enabled = Boolean(
  process.env.DATABASE_URL && process.env.SEED_DATABASE_URL,
);
let counter = Math.floor(Math.random() * 1e8);
describe.skipIf(!enabled)(
  'KAN-53 managed profiles (real database)',
  { timeout: 15_000 },
  () => {
    let app: INestApplication<App>;
    let seed: PrismaClient;
    let passwordHash: string;
    const http = () => request(app.getHttpServer());
    beforeAll(async () => {
      seed = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: process.env.SEED_DATABASE_URL,
        }),
      });
      passwordHash = await hashPassword('synthetic-parent-password');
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
    const parent = async () => {
      const row = await seed.account.create({
        data: {
          type: 'PATIENT',
          name: 'Synthetic Caregiver',
          phone: `+2013${String(counter++).padStart(8, '0').slice(-8)}`,
          phoneVerifiedAt: new Date(),
          passwordHash,
        },
      });
      const session = await app.get(SessionService).create(row.id);
      return { ...row, headers: { Authorization: `Bearer ${session.token}` } };
    };
    it('creates a new phone-less profile, returns no credentials, and lists only its caregiver', async () => {
      const p = await parent();
      const other = await parent();
      const result = await http()
        .post('/auth/me/dependents')
        .set(p.headers)
        .send({ name: '  Synthetic Child  ', relationship: '  Child  ' })
        .expect(201);
      expect(result.body).toEqual({
        id: expect.any(String),
        name: 'Synthetic Child',
        relationship: 'Child',
        createdAt: expect.any(String),
      });
      expect(result.headers['cache-control']).toBe('private, no-store');
      const row = await seed.account.findUniqueOrThrow({
        where: { id: result.body.id },
      });
      expect(row).toMatchObject({
        managedOnly: true,
        type: 'PATIENT',
        phone: null,
        email: null,
        phoneVerifiedAt: null,
        roles: [],
      });
      expect(row.passwordHash).toMatch(/^\$argon2/);
      expect(
        (await http().get('/auth/me/dependents').set(p.headers).expect(200))
          .body,
      ).toEqual([result.body]);
      expect(
        (await http().get('/auth/me/dependents').set(other.headers).expect(200))
          .body,
      ).toEqual([]);
      const audit = await seed.auditLog.findFirstOrThrow({
        where: { entityId: row.id, action: 'dependent.create' },
      });
      expect(audit.actorId).toBe(p.id);
      expect(audit.details).toBeNull();
    });
    it('rejects a managed profile session even if a session row is manufactured internally', async () => {
      const p = await parent();
      const created = await http()
        .post('/auth/me/dependents')
        .set(p.headers)
        .send({ name: 'Synthetic Relative', relationship: 'Relative' })
        .expect(201);
      const session = await app.get(SessionService).create(created.body.id);
      await http()
        .get('/auth/check')
        .set('Authorization', `Bearer ${session.token}`)
        .expect(401);
      await http()
        .get('/auth/me')
        .set('Authorization', `Bearer ${session.token}`)
        .expect(401);
      await http()
        .post('/auth/me/dependents')
        .set('Authorization', `Bearer ${session.token}`)
        .send({ name: 'Invalid Nested', relationship: 'Child' })
        .expect(401);
      const login = await http()
        .post('/auth/login')
        .send({ phone: p.phone, password: 'synthetic-parent-password' })
        .expect(200);
      expect(login.body.user).not.toHaveProperty('managedOnly');
    });
    it.each([
      { name: ' ', relationship: 'Child' },
      { name: 'Valid Synthetic', relationship: ' ' },
      { name: 'Valid Synthetic', relationship: 'Child', id: randomUUID() },
      {
        name: 'Valid Synthetic',
        relationship: 'Child',
        caregiverId: randomUUID(),
      },
      {
        name: 'Valid Synthetic',
        relationship: 'Child',
        phone: '+201000000001',
      },
      { name: 'Valid Synthetic', relationship: 'Child', managedOnly: false },
    ])(
      'refuses invalid bodies or existing-account selectors: %j',
      async (body) => {
        const p = await parent();
        await http()
          .post('/auth/me/dependents')
          .set(p.headers)
          .send(body)
          .expect(400);
        expect(
          await seed.dependent.count({ where: { caregiverId: p.id } }),
        ).toBe(0);
      },
    );
    it('requires the real patient session before validation, ignoring forged identity headers', async () => {
      const p = await parent();
      await http().post('/auth/me/dependents').send({}).expect(401);
      await http()
        .get('/auth/me/dependents')
        .set({ 'X-User-Id': p.id, 'X-User-Type': 'PATIENT' })
        .expect(401);
      const staff = await seed.account.create({
        data: {
          type: 'STAFF',
          name: 'Synthetic Staff',
          email: `${randomUUID()}@synthetic.test`,
          roles: ['ADMIN'],
          passwordHash,
        },
      });
      const session = await app.get(SessionService).create(staff.id);
      await http()
        .post('/auth/me/dependents')
        .set('Authorization', `Bearer ${session.token}`)
        .send({})
        .expect(403);
    });
    it('rolls account creation and ownership back if auditing fails, without leaking private arguments', async () => {
      const p = await parent();
      const childName = `Synthetic Rollback ${randomUUID()}`;
      const audit = vi
        .spyOn(app.get(AuditService), 'record')
        .mockRejectedValueOnce(new Error('Private synthetic query arguments'));
      const logger = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        const result = await http()
          .post('/auth/me/dependents')
          .set(p.headers)
          .send({ name: childName, relationship: 'Child' })
          .expect(500);
        expect(JSON.stringify(result.body)).not.toContain('Private synthetic');
        expect(JSON.stringify(logger.mock.calls)).not.toContain(
          'Private synthetic',
        );
      } finally {
        audit.mockRestore();
        logger.mockRestore();
      }
      expect(await seed.dependent.count({ where: { caregiverId: p.id } })).toBe(
        0,
      );
      expect(await seed.account.count({ where: { name: childName } })).toBe(0);
    });
    it('enforces managed-only ownership and runtime grants at the database boundary', async () => {
      const p = await parent();
      const existing = await parent();
      await expect(
        seed.dependent.create({
          data: {
            id: existing.id,
            caregiverId: p.id,
            relationship: 'Relative',
          },
        }),
      ).rejects.toThrow();
      await expect(
        seed.account.create({
          data: {
            type: 'PATIENT',
            name: 'Invalid ordinary profile',
            passwordHash,
          },
        }),
      ).rejects.toThrow();
      await expect(
        seed.account.create({
          data: {
            type: 'PATIENT',
            managedOnly: true,
            name: 'Invalid login profile',
            phone: '+201000009999',
            passwordHash,
          },
        }),
      ).rejects.toThrow();
      const [rights] = await seed.$queryRaw<
        { authInsert: boolean; coreInsert: boolean; coreUpdate: boolean }[]
      >`SELECT
      has_table_privilege('wasla_auth', 'core.dependents', 'INSERT') AS "authInsert",
      has_table_privilege('wasla_core', 'core.dependents', 'INSERT') AS "coreInsert",
      has_table_privilege('wasla_core', 'core.dependents', 'UPDATE') AS "coreUpdate"`;
      expect(rights).toEqual({
        authInsert: true,
        coreInsert: false,
        coreUpdate: false,
      });
    });
  },
);
