import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule, GLOBAL_PREFIX } from '../src/app.module.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { SessionService } from '../src/authentication/session.service.js';
import { PrismaService } from '../src/prisma.service.js';
import { AuditService } from '../src/audit.service.js';
const enabled = Boolean(
  process.env.DATABASE_URL && process.env.SEED_DATABASE_URL,
);
describe.skipIf(!enabled)('KAN-61 session-bound push destinations', () => {
  let app: INestApplication<App>;
  let seed: PrismaClient;
  const http = () => request(app.getHttpServer());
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
  const patient = async () => {
    const p = await seed.account.create({
      data: {
        type: 'PATIENT',
        name: 'Synthetic Push Patient',
        phone: `+201${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`,
        passwordHash: 'fake',
        phoneVerifiedAt: new Date(),
      },
    });
    const session = await app.get(SessionService).create(p.id);
    return {
      ...p,
      token: session.token,
      headers: { Authorization: `Bearer ${session.token}` },
    };
  };
  const token = () => `ExpoPushToken[${randomUUID()}]`;
  it('keeps registration private, replaces a shared device owner, and isolates opt-out', async () => {
    const a = await patient();
    const b = await patient();
    const destination = token();
    expect(
      (await http().get('/auth/me/push-device').set(a.headers).expect(200))
        .body,
    ).toEqual({ enabled: false });
    const result = await http()
      .put('/auth/me/push-device')
      .set(a.headers)
      .send({ token: destination, language: 'ar' })
      .expect(200);
    expect(result.body).toEqual({ enabled: true });
    expect(result.headers['cache-control']).toBe('private, no-store');
    await http()
      .put('/auth/me/push-device')
      .set(b.headers)
      .send({ token: destination, language: 'en' })
      .expect(200);
    expect(
      (await http().get('/auth/me/push-device').set(a.headers).expect(200)).body
        .enabled,
    ).toBe(false);
    await http().delete('/auth/me/push-device').set(a.headers).expect(200);
    expect(
      (await http().get('/auth/me/push-device').set(b.headers).expect(200)).body
        .enabled,
    ).toBe(true);
    await http().delete('/auth/me/push-device').set(b.headers).expect(200);
    expect(
      (
        await seed.pushDevice.findUniqueOrThrow({
          where: { token: destination },
        })
      ).enabled,
    ).toBe(false);
  });
  it('disables destinations atomically on logout and all-session revocation', async () => {
    const a = await patient();
    const dest = token();
    await http()
      .put('/auth/me/push-device')
      .set(a.headers)
      .send({ token: dest, language: 'en' })
      .expect(200);
    await http().post('/auth/logout').set(a.headers).expect(204);
    expect(
      (await seed.pushDevice.findUniqueOrThrow({ where: { token: dest } }))
        .enabled,
    ).toBe(false);
    const b = await patient();
    const other = token();
    await http()
      .put('/auth/me/push-device')
      .set(b.headers)
      .send({ token: other, language: 'en' })
      .expect(200);
    await app.get(SessionService).revokeAll(b.id);
    expect(
      (await seed.pushDevice.findUniqueOrThrow({ where: { token: other } }))
        .enabled,
    ).toBe(false);
    await http().get('/auth/me/push-device').set(b.headers).expect(401);
  });
  it.each([
    { token: 'bad', language: 'en' },
    { token: 'ExpoPushToken[fake]', language: 'fr' },
    { token: 'ExpoPushToken[fake]', language: 'en', patientId: randomUUID() },
  ])('refuses invalid bodies and identity selectors', async (body) => {
    const a = await patient();
    await http()
      .put('/auth/me/push-device')
      .set(a.headers)
      .send(body)
      .expect(400);
  });
  it('rolls registration back on audit failure and stores no token in audit', async () => {
    const a = await patient();
    const dest = token();
    const spy = vi
      .spyOn(app.get(AuditService), 'record')
      .mockRejectedValueOnce(new Error('synthetic audit unavailable'));
    await http()
      .put('/auth/me/push-device')
      .set(a.headers)
      .send({ token: dest, language: 'en' })
      .expect(500);
    spy.mockRestore();
    expect(await seed.pushDevice.count({ where: { token: dest } })).toBe(0);
    await http()
      .put('/auth/me/push-device')
      .set(a.headers)
      .send({ token: dest, language: 'en' })
      .expect(200);
    expect(
      JSON.stringify(
        await seed.auditLog.findMany({
          where: { actorId: a.id },
          select: { action: true, entityId: true, details: true },
        }),
      ),
    ).not.toContain(dest);
    await expect(
      app.get(PrismaService).pushDelivery.findMany(),
    ).rejects.toThrow();
  });
});
