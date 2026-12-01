// KAN-38: durable inbox, atomic business triggers and queue thresholds.
import { Test } from '@nestjs/testing';
import { Logger, type INestApplication } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { NotificationsService } from '../src/modules/notifications/notifications.service.js';
import { PrismaService } from '../src/shared/prisma.service.js';
import { AuditService } from '../src/shared/audit.service.js';
import { audienceOf, patientRoom } from '../src/realtime/audience.js';

const enabled = Boolean(
  process.env.DATABASE_URL && process.env.SEED_DATABASE_URL,
);
let counter = Math.floor(Math.random() * 1e8);
const as = (id: string, role: string) => ({
  'X-User-Id': id,
  'X-User-Type': role === 'PATIENT' ? 'PATIENT' : 'STAFF',
  'X-User-Roles': role === 'PATIENT' ? '' : role,
});
describe.skipIf(!enabled)(
  'KAN-38 notifications (real database)',
  { timeout: 15_000 },
  () => {
    let app: INestApplication<App>;
    let seed: PrismaClient;
    const http = () => request(app.getHttpServer());
    const patient = () =>
      seed.account.create({
        data: {
          type: 'PATIENT',
          name: 'Private Synthetic Name',
          phone: `+2019${String(counter++).padStart(8, '0').slice(-8)}`,
          passwordHash: 'fake',
        },
      });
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
      await app.listen(0);
    });
    afterAll(async () => {
      await app?.close();
      await seed?.$disconnect();
    });
    const fixture = async () => {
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
      const staff = (role: 'DOCTOR' | 'RECEPTIONIST') =>
        seed.account.create({
          data: {
            type: 'STAFF',
            name: 'Synthetic Staff',
            roles: [role],
            email: `${randomUUID()}@synthetic.test`,
            passwordHash: 'fake',
          },
        });
      const doctor = await staff('DOCTOR');
      const receptionist = await staff('RECEPTIONIST');
      const p = await patient();
      await seed.staffClinic.createMany({
        data: [doctor, receptionist].map((s) => ({
          staffId: s.id,
          clinicId: clinic.id,
        })),
      });
      return {
        clinic,
        department,
        doctor,
        receptionist,
        patient: p,
        pat: as(p.id, 'PATIENT'),
        rec: as(receptionist.id, 'RECEPTIONIST'),
        doc: as(doctor.id, 'DOCTOR'),
      };
    };
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    const slot = (f: Fixture, i = 0) =>
      seed.slot.create({
        data: {
          clinicId: f.clinic.id,
          doctorId: f.doctor.id,
          // Soon, so the slot is still on today's Cairo day (check-in and
          // walk-ins only work then) unless the run starts in the last
          // minutes before midnight.
          startsAt: new Date(Date.now() + 60_000 + i * 60_000),
          endsAt: new Date(Date.now() + 120_000 + i * 60_000),
        },
      });
    const book = async (f: Fixture, i = 0) => {
      const s = await slot(f, i);
      const result = await http()
        .post('/appointments')
        .set(f.pat)
        .send({ slotId: s.id })
        .expect(201);
      return { slot: s, visit: result.body };
    };
    const inbox = (f: Fixture) => http().get('/me/notifications').set(f.pat);
    const count = (
      appointmentId: string,
      kind:
        | 'TURN_CLOSE'
        | 'BOOKING_CONFIRMED'
        | 'APPOINTMENT_CANCELLED'
        | 'RESULT_READY',
    ) => seed.notification.count({ where: { appointmentId, kind } });

    it('persists bilingual booking/rescheduling notifications while retries do not duplicate them', async () => {
      const f = await fixture();
      const { slot: old, visit } = await book(f);
      await http()
        .post('/appointments')
        .set(f.pat)
        .send({ slotId: old.id })
        .expect(200);
      expect(await count(visit.id, 'BOOKING_CONFIRMED')).toBe(1);
      const target = await slot(f, 1);
      await http()
        .post(`/appointments/${visit.id}/reschedule`)
        .set(f.pat)
        .send({ slotId: target.id })
        .expect(200);
      await http()
        .post(`/appointments/${visit.id}/reschedule`)
        .set(f.pat)
        .send({ slotId: target.id })
        .expect(200);
      expect(await count(visit.id, 'BOOKING_CONFIRMED')).toBe(2);
      const response = await inbox(f).expect(200);
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(response.body).toMatchObject({ unreadCount: 2, nextCursor: null });
      expect(response.body.items[0]).toMatchObject({
        appointmentId: visit.id,
        testId: null,
        readAt: null,
        title: { ar: expect.any(String), en: 'Appointment confirmed' },
      });
      expect(JSON.stringify(response.body)).not.toMatch(
        /Private Synthetic Name|passwordHash|dedupeKey|patientId/,
      );
    });

    it.each(['patient', 'staff'])(
      'saves one cancellation notification for %s cancellation',
      async (by) => {
        const f = await fixture();
        const { slot: old, visit } = await book(f);
        if (by === 'patient')
          await http()
            .post(`/appointments/${visit.id}/cancel`)
            .set(f.pat)
            .expect(200);
        else
          await http()
            .post(`/slots/${old.id}/cancel`)
            .set(f.rec)
            .send({ reason: 'Private synthetic reason' })
            .expect(200);
        await http()
          .post(`/appointments/${visit.id}/cancel`)
          .set(f.pat)
          .expect(200);
        expect(await count(visit.id, 'APPOINTMENT_CANCELLED')).toBe(1);
        const response = await inbox(f).expect(200);
        expect(JSON.stringify(response.body)).not.toContain(
          'Private synthetic reason',
        );
      },
    );

    it('notifies for released results, excludes clinical contents, and rejects repeated release', async () => {
      const f = await fixture();
      const { visit } = await book(f);
      await seed.appointment.update({
        where: { id: visit.id },
        data: { status: 'IN_CONSULTATION' },
      });
      const test = await seed.testOrder.create({
        data: {
          appointmentId: visit.id,
          clinicId: f.clinic.id,
          orderedById: f.doctor.id,
          testName: 'Private clinical contents',
          status: 'AWAITING_REVIEW',
        },
      });
      await seed.testResultFile.create({
        data: {
          testOrderId: test.id,
          storageKey: randomUUID(),
          fileName: 'synthetic.pdf',
          contentType: 'application/pdf',
          sizeBytes: 100,
          uploadedById: f.doctor.id,
        },
      });
      expect(await count(visit.id, 'RESULT_READY')).toBe(0);
      await http().post(`/tests/${test.id}/release`).set(f.doc).expect(200);
      await http().post(`/tests/${test.id}/release`).set(f.doc).expect(409);
      expect(await count(visit.id, 'RESULT_READY')).toBe(1);
      const response = await inbox(f).expect(200);
      expect(response.body.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'RESULT_READY', testId: test.id }),
        ]),
      );
      expect(JSON.stringify(response.body)).not.toContain(
        'Private clinical contents',
      );
    });

    const waiting = async (f: Fixture, size: number) => {
      const visits = [];
      for (let i = 0; i < size; i++) {
        const s = await slot(f, i);
        const p = await patient();
        visits.push(
          await seed.appointment.create({
            data: {
              slotId: s.id,
              patientId: p.id,
              status: 'CHECKED_IN',
              checkedInAt: new Date(Date.now() - 60_000 + i),
            },
          }),
        );
      }
      return visits;
    };
    const refreshQueue = (f: Fixture) =>
      app
        .get(PrismaService)
        .$transaction((db) =>
          app
            .get(NotificationsService)
            .queueChanged(db, f.clinic.id, f.doctor.id),
        );
    it('alerts exactly the first three waiting patients, then alerts the fourth when the line advances', async () => {
      const f = await fixture();
      const visits = await waiting(f, 4);
      await Promise.all([refreshQueue(f), refreshQueue(f)]);
      expect(
        await Promise.all(visits.map((v) => count(v.id, 'TURN_CLOSE'))),
      ).toEqual([1, 1, 1, 0]);
      await http()
        .post('/doctors/me/queue/call-next')
        .set(f.doc)
        .send({ clinicId: f.clinic.id })
        .expect(200);
      expect(await count(visits[3].id, 'TURN_CLOSE')).toBe(1);
      await Promise.all([refreshQueue(f), refreshQueue(f)]);
      expect(
        await Promise.all(visits.map((v) => count(v.id, 'TURN_CLOSE'))),
      ).toEqual([1, 1, 1, 1]);
    });
    it.each(['no-show', 'move-up'])(
      'refreshes close-turn alerts after %s without crossing clinics/doctors',
      async (action) => {
        const f = await fixture();
        const other = await fixture();
        const visits = await waiting(f, 4);
        const foreign = await waiting(other, 1);
        await refreshQueue(f);
        await http()
          .post(
            `/appointments/${action === 'no-show' ? visits[0].id : visits[3].id}/${action}`,
          )
          .set(f.rec)
          .send({ reason: 'Synthetic reason' })
          .expect(200);
        expect(await count(visits[3].id, 'TURN_CLOSE')).toBe(1);
        expect(await count(foreign[0].id, 'TURN_CLOSE')).toBe(0);
      },
    );
    it('creates saved confirmation and close-turn alerts for walk-ins checked in immediately', async () => {
      const f = await fixture();
      const s = await slot(f);
      const response = await http()
        .post(`/clinics/${f.clinic.id}/walk-ins`)
        .set(f.rec)
        .send({ patientId: f.patient.id, slotId: s.id })
        .expect(201);
      expect(
        await count(response.body.appointment.id, 'BOOKING_CONFIRMED'),
      ).toBe(1);
      expect(await count(response.body.appointment.id, 'TURN_CLOSE')).toBe(1);
    });
    it('alerts a normally booked patient only after check-in, once they are near the front', async () => {
      const f = await fixture();
      const { visit } = await book(f, 9);
      await waiting(f, 3);
      expect(await count(visit.id, 'TURN_CLOSE')).toBe(0);
      await http()
        .post(`/appointments/${visit.id}/check-in`)
        .set(f.rec)
        .expect(200);
      expect(await count(visit.id, 'TURN_CLOSE')).toBe(0);
      await http()
        .post('/doctors/me/queue/call-next')
        .set(f.doc)
        .send({ clinicId: f.clinic.id })
        .expect(200);
      expect(await count(visit.id, 'TURN_CLOSE')).toBe(1);
    });

    it('paginates tied timestamps without duplicates, isolates owners and counts unread across all pages', async () => {
      const f = await fixture();
      const other = await fixture();
      const { visit } = await book(f);
      const { visit: foreign } = await book(other);
      await seed.notification.deleteMany({
        where: { patientId: f.patient.id },
      });
      await seed.notification.createMany({
        data: Array.from({ length: 101 }, () => ({
          patientId: f.patient.id,
          appointmentId: visit.id,
          kind: 'BOOKING_CONFIRMED' as const,
          titleAr: 'تجريبي',
          titleEn: 'Synthetic',
          bodyAr: 'تجريبي',
          bodyEn: 'Synthetic',
          createdAt: new Date('2026-12-01T00:00:00Z'),
        })),
      });
      const ids: string[] = [];
      let cursor: string | null = null;
      for (const length of [50, 50, 1]) {
        const response = await http()
          .get('/me/notifications')
          .set(f.pat)
          .query(cursor ? { cursor } : {})
          .expect(200);
        expect(response.body.items).toHaveLength(length);
        expect(response.body.unreadCount).toBe(101);
        ids.push(...response.body.items.map((n: { id: string }) => n.id));
        cursor = response.body.nextCursor;
      }
      expect(cursor).toBeNull();
      expect(new Set(ids).size).toBe(101);
      const foreignItem = await seed.notification.findFirstOrThrow({
        where: { appointmentId: foreign.id },
      });
      const actual = await http()
        .get('/me/notifications')
        .set(f.pat)
        .query({ cursor: foreignItem.id })
        .expect(404);
      const missing = await http()
        .get('/me/notifications')
        .set(f.pat)
        .query({ cursor: randomUUID() })
        .expect(404);
      expect(actual.body).toEqual(missing.body);
      await http()
        .get('/me/notifications')
        .set(f.pat)
        .query({ patientId: other.patient.id })
        .expect(400);
      await http()
        .get('/me/notifications')
        .set(f.pat)
        .query({ cursor: 'invalid' })
        .expect(400);
    });
    it('marks only owned notifications read, with one timestamp and audit for concurrent/repeated requests', async () => {
      const f = await fixture();
      const other = await fixture();
      await book(f);
      const item = (await inbox(f).expect(200)).body.items[0];
      const results = await Promise.all(
        [1, 2].map(() =>
          http().post(`/notifications/${item.id}/read`).set(f.pat).expect(200),
        ),
      );
      expect(results[0].body.readAt).toBeTruthy();
      expect(results[0].body.readAt).toBe(results[1].body.readAt);
      expect((await inbox(f).expect(200)).body.unreadCount).toBe(0);
      const denied = await http()
        .post(`/notifications/${item.id}/read`)
        .set(other.pat)
        .expect(404);
      const missing = await http()
        .post(`/notifications/${randomUUID()}/read`)
        .set(other.pat)
        .expect(404);
      expect(denied.body).toEqual(missing.body);
      expect(
        await seed.auditLog.count({
          where: { entityId: item.id, outcome: 'SUCCESS' },
        }),
      ).toBe(1);
      expect(
        await seed.auditLog.count({
          where: { entityId: item.id, outcome: 'DENIED' },
        }),
      ).toBe(1);
    });
    it('rolls back marking read when auditing fails', async () => {
      const f = await fixture();
      await book(f);
      const item = (await inbox(f).expect(200)).body.items[0];
      const audit = vi
        .spyOn(app.get(AuditService), 'record')
        .mockRejectedValueOnce(new Error('Synthetic audit outage'));
      const logger = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        await http()
          .post(`/notifications/${item.id}/read`)
          .set(f.pat)
          .expect(500);
      } finally {
        audit.mockRestore();
        logger.mockRestore();
      }
      expect(
        (await seed.notification.findUniqueOrThrow({ where: { id: item.id } }))
          .readAt,
      ).toBeNull();
    });
    it('rolls the originating booking back if its notification cannot be saved', async () => {
      const f = await fixture();
      const s = await slot(f);
      const save = vi
        .spyOn(app.get(NotificationsService), 'confirmed')
        .mockRejectedValueOnce(new Error('Synthetic notification outage'));
      const logger = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        await http()
          .post('/appointments')
          .set(f.pat)
          .send({ slotId: s.id })
          .expect(500);
      } finally {
        save.mockRestore();
        logger.mockRestore();
      }
      expect(await seed.appointment.count({ where: { slotId: s.id } })).toBe(0);
      expect(
        await seed.notification.count({ where: { patientId: f.patient.id } }),
      ).toBe(0);
    });
    it('sends inbox live messages only to their patient room, with no message content or staff audience', async () => {
      const f = await fixture();
      expect(
        await audienceOf(app.get(PrismaService), {
          type: 'notifications.changed',
          patientId: f.patient.id,
        }),
      ).toEqual([
        {
          room: patientRoom(f.patient.id),
          payload: { type: 'notifications.changed' },
        },
      ]);
      const [rights] = await seed.$queryRaw<
        { auth: boolean; core: boolean }[]
      >`SELECT has_table_privilege('wasla_auth', 'core.notifications', 'SELECT') AS auth, has_table_privilege('wasla_core', 'core.notifications', 'SELECT') AS core`;
      expect(rights).toEqual({ auth: false, core: true });
    });
  },
);
