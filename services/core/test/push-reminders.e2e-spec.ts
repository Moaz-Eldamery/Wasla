import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/shared/prisma.service.js';
import { NotificationsService } from '../src/modules/notifications/notifications.service.js';
import { ExpoPushService } from '../src/modules/notifications/expo-push.service.js';
import { PushWorker } from '../src/modules/notifications/push-worker.js';

const enabled = Boolean(
  process.env.DATABASE_URL && process.env.SEED_DATABASE_URL,
);
describe.skipIf(!enabled)(
  'KAN-61 durable push and Cairo reminders',
  { timeout: 15_000 },
  () => {
    let app: INestApplication;
    let seed: PrismaClient;
    let core: PrismaService;
    let notifications: NotificationsService;
    const expo = { send: vi.fn(), receipt: vi.fn() };
    const createdDevices: string[] = [];
    beforeAll(async () => {
      seed = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: process.env.SEED_DATABASE_URL,
        }),
      });
      const module = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(ExpoPushService)
        .useValue(expo)
        .compile();
      app = module.createNestApplication();
      await app.init();
      app.get(PushWorker).onModuleDestroy();
      core = app.get(PrismaService);
      notifications = app.get(NotificationsService);
    });
    afterAll(async () => {
      await app?.close();
      await seed?.$disconnect();
    });
    beforeEach(() => {
      vi.stubEnv('PUSH_ENABLED', 'true');
      expo.send
        .mockReset()
        .mockResolvedValue({ status: 'ok', ticket: 'synthetic-ticket' });
      expo.receipt.mockReset().mockResolvedValue({ status: 'ok' });
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      await seed.pushDelivery.updateMany({
        where: { deviceId: { in: createdDevices } },
        data: { status: 'SKIPPED' },
      });
    });
    const fixture = async (
      startsAt = new Date(Date.now() + 2 * 86_400_000),
    ) => {
      const patient = await seed.account.create({
        data: {
          type: 'PATIENT',
          name: 'Synthetic Secret Name',
          phone: `+201${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`,
          passwordHash: 'fake',
        },
      });
      const session = await seed.session.create({
        data: {
          accountId: patient.id,
          tokenHash: randomUUID(),
          expiresAt: new Date('2028-01-01T00:00:00Z'),
        },
      });
      const device = await seed.pushDevice.create({
        data: {
          patientId: patient.id,
          sessionId: session.id,
          expiresAt: session.expiresAt,
          token: `ExpoPushToken[${randomUUID()}]`,
          language: 'en',
        },
      });
      createdDevices.push(device.id);
      const slot = await seed.slot.findFirstOrThrow({
        where: {
          appointments: { none: {} },
          startsAt: { gt: new Date() },
          status: 'OPEN',
        },
      });
      const doctor = await seed.account.create({
        data: {
          type: 'STAFF',
          roles: ['DOCTOR'],
          name: 'Synthetic Push Doctor',
          email: `${randomUUID()}@synthetic.test`,
          passwordHash: 'fake',
        },
      });
      const ownedSlot = await seed.slot.create({
        data: {
          clinicId: slot.clinicId,
          doctorId: doctor.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 900_000),
        },
      });
      const appointment = await seed.appointment.create({
        data: { patientId: patient.id, slotId: ownedSlot.id },
      });
      return { patient, session, device, appointment, slot: ownedSlot };
    };
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    const confirm = (f: Fixture) =>
      core.$transaction((db) =>
        notifications.confirmed(db, {
          id: f.appointment.id,
          patient: { id: f.patient.id },
        }),
      );
    const job = (f: Fixture) =>
      seed.pushDelivery.findFirstOrThrow({
        where: { deviceId: f.device.id },
        orderBy: { createdAt: 'desc' },
      });
    const worker = () => {
      const scheduling = {
        remind: vi.fn().mockResolvedValue(0),
      } as unknown as NotificationsService;
      return new PushWorker(
        core,
        scheduling,
        expo as unknown as ExpoPushService,
      );
    };
    it('commits jobs with the inbox and rolls both back when the business transaction fails', async () => {
      const f = await fixture();
      await expect(
        core.$transaction(async (db) => {
          await notifications.confirmed(db, {
            id: f.appointment.id,
            patient: { id: f.patient.id },
          });
          throw new Error('synthetic rollback');
        }),
      ).rejects.toThrow('synthetic rollback');
      expect(
        await seed.notification.count({
          where: { appointmentId: f.appointment.id },
        }),
      ).toBe(0);
      expect(
        await seed.pushDelivery.count({ where: { deviceId: f.device.id } }),
      ).toBe(0);
      await confirm(f);
      expect((await job(f)).status).toBe('PENDING');
    });
    it.each([
      ['2026-12-01T06:59:00Z', '2026-12-01T07:00:00Z', '2026-12-02T08:00:00Z'],
      ['2027-04-30T05:59:00Z', '2027-04-30T06:00:00Z', '2027-05-01T07:00:00Z'],
    ])(
      'uses 09:00 Cairo across winter and DST: %s',
      async (before, due, start) => {
        const f = await fixture(new Date(start));
        await notifications.remind(new Date(before));
        expect(
          await seed.notification.count({
            where: {
              appointmentId: f.appointment.id,
              kind: 'APPOINTMENT_REMINDER',
            },
          }),
        ).toBe(0);
        await Promise.all([
          notifications.remind(new Date(due)),
          notifications.remind(new Date(due)),
        ]);
        expect(
          await seed.notification.count({
            where: {
              appointmentId: f.appointment.id,
              kind: 'APPOINTMENT_REMINDER',
            },
          }),
        ).toBe(1);
        await notifications.remind(new Date(due));
        expect(
          await seed.pushDelivery.count({ where: { deviceId: f.device.id } }),
        ).toBe(1);
      },
    );
    it('catches late bookings and skips cancelled, rescheduled and checked-in reminders before send', async () => {
      for (const change of ['cancel', 'reschedule', 'check-in']) {
        const f = await fixture(new Date('2026-12-02T08:00:00Z'));
        await notifications.remind(new Date('2026-12-01T12:00:00Z'));
        // The job is stamped with the real clock; make it due at the test's fixed clock.
        await seed.pushDelivery.updateMany({
          where: { deviceId: f.device.id },
          data: { retryAt: new Date('2026-12-01T11:00:00Z') },
        });
        if (change === 'reschedule')
          await seed.slot.update({
            where: { id: f.slot.id },
            data: {
              startsAt: new Date('2026-12-02T09:00:00Z'),
              endsAt: new Date('2026-12-02T09:15:00Z'),
            },
          });
        else
          await seed.appointment.update({
            where: { id: f.appointment.id },
            data: { status: change === 'cancel' ? 'CANCELLED' : 'CHECKED_IN' },
          });
        await worker().tick(new Date('2026-12-01T12:00:00Z'));
        expect((await job(f)).status).toBe('SKIPPED');
      }
      expect(expo.send).not.toHaveBeenCalled();
    });
    it('leases a job once across workers, stores a ticket, then checks its receipt', async () => {
      const f = await fixture();
      await confirm(f);
      const now = new Date();
      await Promise.all([worker().tick(now), worker().tick(now)]);
      expect(expo.send).toHaveBeenCalledTimes(1);
      expect((await job(f)).status).toBe('RECEIPT');
      await worker().tick(new Date(now.getTime() + 15 * 60_000));
      expect(expo.receipt).toHaveBeenCalledWith('synthetic-ticket');
      expect((await job(f)).status).toBe('SENT');
    });
    it('recovers an expired lease and retries temporary failure with a bounded backoff', async () => {
      const f = await fixture();
      await confirm(f);
      const now = new Date();
      await seed.pushDelivery.update({
        where: { id: (await job(f)).id },
        data: {
          lockedUntil: new Date(now.getTime() - 1),
          claimId: randomUUID(),
        },
      });
      expo.send.mockResolvedValue({ status: 'retry' });
      const w = worker();
      for (let i = 0; i < 5; i++)
        await w.tick(new Date(now.getTime() + i * 3_600_000));
      expect(expo.send).toHaveBeenCalledTimes(5);
      expect((await job(f)).status).toBe('FAILED');
    });
    it.each(['disabled', 'expired', 'rebound'])(
      'skips a %s destination without sending',
      async (state) => {
        const f = await fixture();
        await confirm(f);
        if (state === 'disabled')
          await seed.pushDevice.update({
            where: { id: f.device.id },
            data: { enabled: false },
          });
        if (state === 'rebound') {
          const other = await seed.session.create({
            data: {
              accountId: f.patient.id,
              tokenHash: randomUUID(),
              expiresAt: f.session.expiresAt,
            },
          });
          await seed.pushDevice.update({
            where: { id: f.device.id },
            data: { sessionId: other.id },
          });
        }
        await worker().tick(
          state === 'expired'
            ? new Date(f.session.expiresAt.getTime() + 1)
            : new Date(),
        );
        expect(expo.send).not.toHaveBeenCalled();
        expect((await job(f)).status).toBe('SKIPPED');
      },
    );
    it('disables invalid tokens and does no network work while disabled', async () => {
      const f = await fixture();
      await confirm(f);
      vi.stubEnv('PUSH_ENABLED', 'false');
      await worker().tick();
      expect(expo.send).not.toHaveBeenCalled();
      vi.stubEnv('PUSH_ENABLED', 'true');
      expo.send.mockResolvedValue({ status: 'invalid' });
      await worker().tick();
      expect(
        (
          await seed.pushDevice.findUniqueOrThrow({
            where: { id: f.device.id },
          })
        ).enabled,
      ).toBe(false);
      await expect(
        core.pushDevice.create({
          data: {
            patientId: f.patient.id,
            sessionId: f.session.id,
            expiresAt: f.session.expiresAt,
            token: `ExpoPushToken[${randomUUID()}]`,
            language: 'en',
          },
        }),
      ).rejects.toThrow();
      await expect(core.session.findMany()).rejects.toThrow();
    });
  },
);
