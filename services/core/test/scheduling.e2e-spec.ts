// KAN-25: staff schedules, patient changes and races against a real database.
import { Test } from '@nestjs/testing';
import { Logger, type INestApplication } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { AuditService } from '../src/shared/audit.service.js';
import { addDays, cairoToday } from '../src/shared/cairo-time.js';

const enabled = Boolean(
  process.env.DATABASE_URL && process.env.SEED_DATABASE_URL,
);
let phoneCounter = Math.floor(Math.random() * 1e8);
const phone = () => `+2017${String(phoneCounter++).padStart(8, '0').slice(-8)}`;
const as = (id: string, role: string) => ({
  'X-User-Id': id,
  'X-User-Type': role === 'PATIENT' ? 'PATIENT' : 'STAFF',
  'X-User-Roles': role === 'PATIENT' ? '' : role,
});

describe.skipIf(!enabled)(
  'KAN-25 schedules and booking races (real database)',
  { timeout: 15_000 },
  () => {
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
      await app.listen(0);
    });
    afterAll(async () => {
      await app?.close();
      await seed?.$disconnect();
    });

    const fixture = async () => {
      const tag = randomUUID().slice(0, 8);
      const department = await seed.department.create({
        data: {
          kind: 'CLINICAL',
          nameAr: `قسم تجريبي ${tag}`,
          nameEn: `Synthetic Department ${tag}`,
        },
      });
      const clinic = await seed.clinic.create({
        data: {
          departmentId: department.id,
          nameAr: 'عيادة تجريبية',
          nameEn: `Synthetic Clinic ${tag}`,
          building: 'A',
          floor: '1',
          directionsAr: 'بيانات تجريبية',
          directionsEn: 'Synthetic directions',
        },
      });
      const staff = (role: 'DOCTOR' | 'RECEPTIONIST') =>
        seed.account.create({
          data: {
            type: 'STAFF',
            name: `Synthetic ${role}`,
            email: `${randomUUID()}@synthetic.test`,
            roles: [role],
            passwordHash: 'fake',
          },
        });
      const doctor = await staff('DOCTOR');
      const receptionist = await staff('RECEPTIONIST');
      const outsider = await staff('RECEPTIONIST');
      const patient = await seed.account.create({
        data: {
          type: 'PATIENT',
          name: 'Synthetic Patient',
          phone: phone(),
          phoneVerifiedAt: new Date(),
          passwordHash: 'fake',
        },
      });
      await seed.staffClinic.createMany({
        data: [doctor, receptionist].map((s) => ({
          staffId: s.id,
          clinicId: clinic.id,
        })),
      });
      return {
        department,
        clinic,
        doctor,
        receptionist,
        outsider,
        patient,
        rec: as(receptionist.id, 'RECEPTIONIST'),
        pat: as(patient.id, 'PATIENT'),
      };
    };
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    const makeSlot = (
      f: Fixture,
      startsAt = new Date(Date.now() + 3_600_000),
    ) =>
      seed.slot.create({
        data: {
          doctorId: f.doctor.id,
          clinicId: f.clinic.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 900_000),
        },
      });
    const book = (f: Fixture, slotId: string) =>
      http().post('/appointments').set(f.pat).send({ slotId });

    const cancel = (f: Fixture, id: string) =>
      http().post(`/appointments/${id}/cancel`).set(f.pat);
    const move = (f: Fixture, id: string, slotId: string) =>
      http().post(`/appointments/${id}/reschedule`).set(f.pat).send({ slotId });

    it('cancels until check-in, frees the slot, and keeps cancellation retries harmless', async () => {
      const f = await fixture();
      const other = await fixture();
      const slot = await makeSlot(f);
      const visit = await book(f, slot.id).expect(201);
      await cancel(f, visit.body.id).expect(200);
      expect(
        (
          await seed.appointment.findUniqueOrThrow({
            where: { id: visit.body.id },
          })
        ).cancelledAt,
      ).toBeInstanceOf(Date);
      expect(
        (await seed.slot.findUniqueOrThrow({ where: { id: slot.id } })).status,
      ).toBe('OPEN');
      const replacement = await book(other, slot.id).expect(201);
      await cancel(f, visit.body.id).expect(200);
      expect(
        (
          await seed.appointment.findUniqueOrThrow({
            where: { id: replacement.body.id },
          })
        ).status,
      ).toBe('BOOKED');
      const history = await http()
        .get('/me/appointments?when=past')
        .set(f.pat)
        .expect(200);
      expect(history.body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: visit.body.id, status: 'CANCELLED' }),
        ]),
      );
      expect(
        await seed.auditLog.count({
          where: {
            actorId: f.patient.id,
            action: 'appointment.cancel',
            outcome: 'SUCCESS',
          },
        }),
      ).toBe(1);
    });

    it.each(['cancel', 'reschedule'])(
      'allows a late BOOKED visit to %s after its original slot ended',
      async (action) => {
        const f = await fixture();
        const old = await makeSlot(f, new Date(Date.now() - 86_400_000));
        const visit = await seed.appointment.create({
          data: { patientId: f.patient.id, slotId: old.id },
        });
        if (action === 'cancel') await cancel(f, visit.id).expect(200);
        else {
          const target = await makeSlot(f);
          await move(f, visit.id, target.id).expect(200);
          expect(
            (
              await seed.appointment.findUniqueOrThrow({
                where: { id: visit.id },
              })
            ).slotId,
          ).toBe(target.id);
        }
      },
    );

    it('retains the appointment ID and booking time, releases its old slot and updates both clinics', async () => {
      const f = await fixture();
      const other = await fixture();
      const old = await makeSlot(f);
      const target = await makeSlot(other);
      const visit = await book(f, old.id).expect(201);
      const moved = await move(
        f,
        visit.body.id,
        target.id.toUpperCase(),
      ).expect(200);
      expect(moved.body).toMatchObject({
        id: visit.body.id,
        status: 'BOOKED',
        bookedAt: visit.body.bookedAt,
        doctor: { id: other.doctor.id },
        clinic: { id: other.clinic.id },
      });
      await move(f, visit.body.id, target.id).expect(200);
      await book(other, old.id).expect(201);
      expect(
        await seed.auditLog.count({
          where: {
            actorId: f.patient.id,
            action: 'appointment.reschedule',
            outcome: 'SUCCESS',
          },
        }),
      ).toBe(1);
      const events = await seed.outboxEvent.findMany({
        where: { type: 'slots.changed' },
        select: { payload: true },
      });
      expect(events.map((e) => e.payload)).toEqual(
        expect.arrayContaining([
          { clinicId: f.clinic.id },
          { clinicId: other.clinic.id },
        ]),
      );
    });

    it.each([
      'taken',
      'blocked',
      'cancelled',
      'past',
      'inactive doctor',
      'inactive clinic',
      'inactive department',
      'removed doctor role',
      'unassigned doctor',
      'missing',
    ])('preserves the old booking when the target is %s', async (kind) => {
      const f = await fixture();
      const old = await makeSlot(f);
      const visit = await book(f, old.id).expect(201);
      const target = await makeSlot(
        f,
        new Date(Date.now() + (kind === 'past' ? -3_600_000 : 7_200_000)),
      );
      if (kind === 'taken') {
        const other = await fixture();
        await book(other, target.id).expect(201);
      }
      if (kind === 'blocked' || kind === 'cancelled')
        await seed.slot.update({
          where: { id: target.id },
          data: {
            status: kind === 'blocked' ? 'BLOCKED' : 'CANCELLED',
            statusReason: 'Synthetic change',
          },
        });
      if (kind === 'inactive doctor')
        await seed.account.update({
          where: { id: f.doctor.id },
          data: { active: false },
        });
      if (kind === 'inactive clinic')
        await seed.clinic.update({
          where: { id: f.clinic.id },
          data: { active: false },
        });
      if (kind === 'inactive department')
        await seed.department.update({
          where: { id: f.department.id },
          data: { active: false },
        });
      if (kind === 'removed doctor role')
        await seed.account.update({
          where: { id: f.doctor.id },
          data: { roles: [] },
        });
      if (kind === 'unassigned doctor')
        await seed.staffClinic.delete({
          where: {
            staffId_clinicId: { staffId: f.doctor.id, clinicId: f.clinic.id },
          },
        });
      const response = await move(
        f,
        visit.body.id,
        kind === 'missing' ? randomUUID() : target.id,
      ).expect(409);
      expect(response.body.error.code).toBe(
        kind === 'taken' ? 'SLOT_TAKEN' : 'SLOT_UNAVAILABLE',
      );
      expect(
        await seed.appointment.findUniqueOrThrow({
          where: { id: visit.body.id },
        }),
      ).toMatchObject({ slotId: old.id, status: 'BOOKED' });
    });

    it.each(['CHECKED_IN', 'IN_CONSULTATION', 'COMPLETED', 'NO_SHOW'] as const)(
      'refuses both patient changes after reaching %s',
      async (status) => {
        const f = await fixture();
        const old = await makeSlot(f);
        const target = await makeSlot(f, new Date(Date.now() + 7_200_000));
        const visit = await seed.appointment.create({
          data: { slotId: old.id, patientId: f.patient.id, status },
        });
        await cancel(f, visit.id).expect(409);
        await move(f, visit.id, target.id).expect(409);
        expect(
          await seed.appointment.findUniqueOrThrow({ where: { id: visit.id } }),
        ).toMatchObject({ slotId: old.id, status });
      },
    );

    it('keeps staff cancellation reasons on retries and refuses to reschedule a cancelled visit', async () => {
      const f = await fixture();
      const slot = await makeSlot(f);
      const target = await makeSlot(f, new Date(Date.now() + 7_200_000));
      const visit = await book(f, slot.id).expect(201);
      await http()
        .post(`/slots/${slot.id}/cancel`)
        .set(f.rec)
        .send({ reason: 'Doctor is away' })
        .expect(200);
      const retry = await cancel(f, visit.body.id).expect(200);
      expect(retry.body.cancelReason).toBe('Doctor is away');
      await move(f, visit.body.id, target.id).expect(409);
    });

    it('hides other patients and missing appointments identically, and audits ownership denials', async () => {
      const f = await fixture();
      const other = await fixture();
      const slot = await makeSlot(f);
      const target = await makeSlot(f, new Date(Date.now() + 7_200_000));
      const visit = await book(f, slot.id).expect(201);
      for (const action of ['cancel', 'reschedule']) {
        const send = (id: string) =>
          http()
            .post(`/appointments/${id}/${action}`)
            .set(other.pat)
            .send(action === 'reschedule' ? { slotId: target.id } : {});
        const actual = await send(visit.body.id).expect(404);
        const missing = await send(randomUUID()).expect(404);
        expect(actual.body).toEqual(missing.body);
      }
      expect(
        await seed.auditLog.count({
          where: {
            actorId: other.patient.id,
            entityId: visit.body.id,
            outcome: 'DENIED',
          },
        }),
      ).toBe(2);
      expect(
        (
          await seed.appointment.findUniqueOrThrow({
            where: { id: visit.body.id },
          })
        ).status,
      ).toBe('BOOKED');
    });

    it('rejects missing/invalid slots and extra patient selectors before changing a booking', async () => {
      const f = await fixture();
      const old = await makeSlot(f);
      const visit = await book(f, old.id).expect(201);
      for (const body of [
        {},
        { slotId: 'invalid' },
        { slotId: old.id, patientId: randomUUID() },
      ]) {
        await http()
          .post(`/appointments/${visit.body.id}/reschedule`)
          .set(f.pat)
          .send(body)
          .expect(400);
      }
      expect(
        (
          await seed.appointment.findUniqueOrThrow({
            where: { id: visit.body.id },
          })
        ).slotId,
      ).toBe(old.id);
    });

    const followUp = async (doctorFixture: Fixture, patientId: string) => {
      const slot = await makeSlot(
        doctorFixture,
        new Date(Date.now() - 86_400_000),
      );
      const origin = await seed.appointment.create({
        data: { slotId: slot.id, patientId, status: 'COMPLETED' },
      });
      return seed.followUpRequest.create({
        data: {
          appointmentId: origin.id,
          patientId,
          doctorId: doctorFixture.doctor.id,
          dueOn: new Date(),
        },
      });
    };

    it('makes a cancelled follow-up pending again', async () => {
      const f = await fixture();
      const follow = await followUp(f, f.patient.id);
      const slot = await makeSlot(f);
      const visit = await book(f, slot.id).expect(201);
      expect(
        (
          await seed.followUpRequest.findUniqueOrThrow({
            where: { id: follow.id },
          })
        ).bookedAppointmentId,
      ).toBe(visit.body.id);
      await cancel(f, visit.body.id).expect(200);
      expect(
        (
          await seed.followUpRequest.findUniqueOrThrow({
            where: { id: follow.id },
          })
        ).bookedAppointmentId,
      ).toBeNull();
    });

    it('preserves a same-doctor follow-up link, then relinks appropriately when changing doctors', async () => {
      const f = await fixture();
      const other = await fixture();
      const originalFollow = await followUp(f, f.patient.id);
      const newFollow = await followUp(other, f.patient.id);
      const old = await makeSlot(f);
      const sameDoctor = await makeSlot(f, new Date(Date.now() + 7_200_000));
      const differentDoctor = await makeSlot(other);
      const visit = await book(f, old.id).expect(201);
      await move(f, visit.body.id, sameDoctor.id).expect(200);
      expect(
        (
          await seed.followUpRequest.findUniqueOrThrow({
            where: { id: originalFollow.id },
          })
        ).bookedAppointmentId,
      ).toBe(visit.body.id);
      await move(f, visit.body.id, differentDoctor.id).expect(200);
      expect(
        (
          await seed.followUpRequest.findUniqueOrThrow({
            where: { id: originalFollow.id },
          })
        ).bookedAppointmentId,
      ).toBeNull();
      expect(
        (
          await seed.followUpRequest.findUniqueOrThrow({
            where: { id: newFollow.id },
          })
        ).bookedAppointmentId,
      ).toBe(visit.body.id);
    });

    it('lets only one of two patients acquire a target slot when rescheduling concurrently', async () => {
      const f = await fixture();
      const other = await fixture();
      const first = await makeSlot(f);
      const second = await makeSlot(other);
      const target = await makeSlot(f, new Date(Date.now() + 7_200_000));
      const a = await book(f, first.id).expect(201);
      const b = await book(other, second.id).expect(201);
      const results = await Promise.all([
        move(f, a.body.id, target.id),
        move(other, b.body.id, target.id),
      ]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        200, 409,
      ]);
      const loserId = results[0].status === 409 ? a.body.id : b.body.id;
      const loserSlot = results[0].status === 409 ? first.id : second.id;
      expect(
        (await seed.appointment.findUniqueOrThrow({ where: { id: loserId } }))
          .slotId,
      ).toBe(loserSlot);
      expect(
        await seed.appointment.count({
          where: { slotId: target.id, status: { not: 'CANCELLED' } },
        }),
      ).toBe(1);
    });

    it('serializes rescheduling against ordinary booking and staff blocking', async () => {
      for (const competing of ['booking', 'blocking']) {
        const f = await fixture();
        const other = await fixture();
        const old = await makeSlot(f);
        const target = await makeSlot(f, new Date(Date.now() + 7_200_000));
        const visit = await book(f, old.id).expect(201);
        const [moved, rival] = await Promise.all([
          move(f, visit.body.id, target.id),
          competing === 'booking'
            ? book(other, target.id)
            : http()
                .post(`/slots/${target.id}/block`)
                .set(f.rec)
                .send({ reason: 'Synthetic meeting' }),
        ]);
        expect([200, 409]).toContain(moved.status);
        expect([competing === 'booking' ? 201 : 200, 409]).toContain(
          rival.status,
        );
        expect(moved.status === 409 || rival.status === 409).toBe(true);
        expect(
          (
            await seed.appointment.findUniqueOrThrow({
              where: { id: visit.body.id },
            })
          ).slotId,
        ).toBe(moved.status === 200 ? target.id : old.id);
      }
    });

    it('does not check a rescheduled appointment into a new clinic/day using an old check-in request', async () => {
      const f = await fixture();
      const other = await fixture();
      const old = await makeSlot(f, new Date());
      const target = await makeSlot(other, new Date(Date.now() + 86_400_000));
      const visit = await seed.appointment.create({
        data: { slotId: old.id, patientId: f.patient.id },
      });
      let unlock!: () => void;
      let signalHeld!: (pid: number) => void;
      const held = new Promise<number>((resolve) => {
        signalHeld = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        unlock = resolve;
      });
      const holding = seed.$transaction(
        async (db) => {
          await db.$queryRaw`SELECT id FROM core.appointments WHERE id = ${visit.id}::uuid FOR UPDATE`;
          const [connection] = await db.$queryRaw<
            { pid: number }[]
          >`SELECT pg_backend_pid() AS pid`;
          signalHeld(connection.pid);
          await gate;
        },
        { timeout: 15_000 },
      );
      const pid = await held;
      const waitFor = async (atLeast: number) => {
        for (let tries = 0; tries < 100; tries++) {
          const [count] = await seed.$queryRaw<
            { n: number }[]
          >`WITH RECURSIVE blocked AS (
              SELECT pid FROM pg_stat_activity
              WHERE ${pid}::int = ANY(pg_blocking_pids(pid))
              UNION
              SELECT activity.pid FROM pg_stat_activity activity
              JOIN blocked ON blocked.pid = ANY(pg_blocking_pids(activity.pid))
            ) SELECT count(*)::int AS n FROM blocked`;
          if (count.n >= atLeast) return;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error('Expected database lock wait was not reached.');
      };
      const moved = move(f, visit.id, target.id).then((r) => r);
      let checkedIn: Promise<request.Response> | undefined;
      try {
        await waitFor(1); // The move is first in the appointment-lock queue.
        checkedIn = http()
          .post(`/appointments/${visit.id}/check-in`)
          .set(f.rec)
          .then((r) => r);
        await waitFor(2); // Check-in has read the old slot and is queued after it.
      } finally {
        unlock();
        await holding;
      }
      expect((await moved).status).toBe(200);
      expect((await checkedIn!).status).toBe(409);
      expect(
        await seed.appointment.findUniqueOrThrow({ where: { id: visit.id } }),
      ).toMatchObject({
        status: 'BOOKED',
        slotId: target.id,
        checkedInAt: null,
      });
    });

    it.each(['cancel', 'reschedule'])(
      'allows only one transition when patient %s races check-in',
      async (action) => {
        const f = await fixture();
        const old = await makeSlot(f, new Date());
        const target = await makeSlot(f, new Date(Date.now() + 86_400_000));
        const visit = await seed.appointment.create({
          data: { slotId: old.id, patientId: f.patient.id },
        });
        const [changed, checkedIn] = await Promise.all([
          action === 'cancel'
            ? cancel(f, visit.id)
            : move(f, visit.id, target.id),
          http().post(`/appointments/${visit.id}/check-in`).set(f.rec),
        ]);
        expect(
          [changed.status, checkedIn.status].sort((a, b) => a - b),
        ).toEqual([200, 409]);
        const saved = await seed.appointment.findUniqueOrThrow({
          where: { id: visit.id },
        });
        expect(saved.status).toBe(
          checkedIn.status === 200
            ? 'CHECKED_IN'
            : action === 'cancel'
              ? 'CANCELLED'
              : 'BOOKED',
        );
        expect(saved.slotId).toBe(
          action === 'reschedule' && changed.status === 200
            ? target.id
            : old.id,
        );
      },
    );

    it.each(['cancel', 'reschedule'])(
      'rolls back patient %s, follow-up and events if auditing fails',
      async (action) => {
        const f = await fixture();
        const follow = await followUp(f, f.patient.id);
        const old = await makeSlot(f);
        const other = await fixture();
        const target = await makeSlot(other);
        const visit = await book(f, old.id).expect(201);
        const eventFilter = {
          OR: [
            { payload: { path: ['appointmentId'], equals: visit.body.id } },
            { payload: { path: ['clinicId'], equals: f.clinic.id } },
            { payload: { path: ['clinicId'], equals: other.clinic.id } },
          ],
        };
        const before = await seed.outboxEvent.count({ where: eventFilter });
        const logger = vi
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const audit = vi
          .spyOn(app.get(AuditService), 'record')
          .mockRejectedValueOnce(
            new Error('Private synthetic query arguments'),
          );
        try {
          const failed = await (
            action === 'cancel'
              ? cancel(f, visit.body.id)
              : move(f, visit.body.id, target.id)
          ).expect(500);
          expect(JSON.stringify(failed.body)).not.toContain(
            'Private synthetic',
          );
          expect(JSON.stringify(logger.mock.calls)).not.toContain(
            'Private synthetic',
          );
        } finally {
          audit.mockRestore();
          logger.mockRestore();
        }
        expect(
          await seed.appointment.findUniqueOrThrow({
            where: { id: visit.body.id },
          }),
        ).toMatchObject({ status: 'BOOKED', slotId: old.id });
        expect(
          (
            await seed.followUpRequest.findUniqueOrThrow({
              where: { id: follow.id },
            })
          ).bookedAppointmentId,
        ).toBe(visit.body.id);
        expect(await seed.outboxEvent.count({ where: eventFilter })).toBe(
          before,
        );
      },
    );

    it('creates a week of slots, lists the day range and blocks/unblocks a free slot', async () => {
      const f = await fixture();
      const days = Array.from({ length: 7 }, (_, i) =>
        addDays(cairoToday(), i + 1),
      );
      const created = await http()
        .post(`/clinics/${f.clinic.id}/slots`)
        .set(f.rec)
        .send({
          doctorId: f.doctor.id,
          days,
          startTime: '09:00',
          endTime: '10:00',
          slotMinutes: 15,
        })
        .expect(201);
      expect(created.body.created).toHaveLength(28);
      expect(created.body.skipped).toBe(0);
      const listed = await http()
        .get(`/clinics/${f.clinic.id}/slots`)
        .query({ from: days[0], to: days[6] })
        .set(f.rec)
        .expect(200);
      expect(listed.body).toHaveLength(28);
      const slotId = created.body.created[0].id;
      await http()
        .post(`/slots/${slotId}/block`)
        .set(f.rec)
        .send({ reason: 'Synthetic meeting' })
        .expect(200);
      await book(f, slotId).expect(409);
      await http().post(`/slots/${slotId}/unblock`).set(f.rec).expect(200);
      await book(f, slotId).expect(201);
    });

    it('serializes overlapping schedule creation for the same doctor', async () => {
      const f = await fixture();
      const body = {
        doctorId: f.doctor.id,
        days: [addDays(cairoToday(), 1)],
        slotMinutes: 15,
      };
      const results = await Promise.all([
        http()
          .post(`/clinics/${f.clinic.id}/slots`)
          .set(f.rec)
          .send({ ...body, startTime: '09:00', endTime: '10:00' }),
        http()
          .post(`/clinics/${f.clinic.id}/slots`)
          .set(f.rec)
          .send({ ...body, startTime: '09:15', endTime: '10:15' }),
      ]);
      expect(results.map((r) => r.status)).toEqual([201, 201]);
      expect(results.reduce((n, r) => n + r.body.created.length, 0)).toBe(5);
      expect(results.reduce((n, r) => n + r.body.skipped, 0)).toBe(3);
    });

    it('returns a staff cancellation reason to the owning patient without medical fields', async () => {
      const f = await fixture();
      const slot = await makeSlot(f);
      const booking = await book(f, slot.id).expect(201);
      await http()
        .post(`/slots/${slot.id}/cancel`)
        .set(f.rec)
        .send({ reason: 'Doctor is away' })
        .expect(200);
      const view = await http()
        .get(`/appointments/${booking.body.id}`)
        .set(f.pat)
        .expect(200);
      expect(view.body).toMatchObject({
        status: 'CANCELLED',
        cancelReason: 'Doctor is away',
      });
      expect(view.body).not.toHaveProperty('clinicalNotes');
      const past = await http()
        .get('/me/appointments?when=past')
        .set(f.pat)
        .expect(200);
      expect(past.body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: booking.body.id,
            cancelReason: 'Doctor is away',
          }),
        ]),
      );
      await book(f, slot.id).expect(409);
    });

    it.each(['block', 'cancel'] as const)(
      'cannot leave an active booking on a concurrently %sed slot',
      async (action) => {
        const f = await fixture();
        for (let i = 0; i < 3; i++) {
          const slot = await makeSlot(
            f,
            new Date(Date.now() + (i + 1) * 3_600_000),
          );
          const [booking, changed] = await Promise.all([
            book(f, slot.id),
            http()
              .post(`/slots/${slot.id}/${action}`)
              .set(f.rec)
              .send({ reason: 'Synthetic schedule change' }),
          ]);
          expect([201, 409]).toContain(booking.status);
          expect([200, 409]).toContain(changed.status);
          const saved = await seed.slot.findUniqueOrThrow({
            where: { id: slot.id },
          });
          const active = await seed.appointment.count({
            where: { slotId: slot.id, status: { not: 'CANCELLED' } },
          });
          if (action === 'cancel') {
            expect(changed.status).toBe(200);
            expect(saved.status).toBe('CANCELLED');
            expect(active).toBe(0);
          } else if (saved.status === 'BLOCKED') {
            expect(active).toBe(0);
            expect(booking.status).toBe(409);
          } else {
            expect(saved.status).toBe('OPEN');
            expect(active).toBe(1);
            expect(changed.status).toBe(409);
          }
        }
      },
    );

    it('serializes a walk-in booking against blocking its slot', async () => {
      const f = await fixture();
      const slot = await makeSlot(f, new Date());
      const [walkIn, blocked] = await Promise.all([
        http()
          .post(`/clinics/${f.clinic.id}/walk-ins`)
          .set(f.rec)
          .send({ patientId: f.patient.id, slotId: slot.id }),
        http()
          .post(`/slots/${slot.id}/block`)
          .set(f.rec)
          .send({ reason: 'Synthetic meeting' }),
      ]);
      expect([201, 409]).toContain(walkIn.status);
      expect([200, 409]).toContain(blocked.status);
      const saved = await seed.slot.findUniqueOrThrow({
        where: { id: slot.id },
      });
      const active = await seed.appointment.count({
        where: { slotId: slot.id, status: { not: 'CANCELLED' } },
      });
      expect(saved.status === 'BLOCKED' ? active === 0 : active === 1).toBe(
        true,
      );
    });

    it('allows only cancellation or check-in when they race for the same booked visit', async () => {
      const f = await fixture();
      const slot = await makeSlot(f, new Date(Date.now() + 60_000));
      const visit = await seed.appointment.create({
        data: { slotId: slot.id, patientId: f.patient.id },
      });
      const results = await Promise.all([
        http()
          .post(`/slots/${slot.id}/cancel`)
          .set(f.rec)
          .send({ reason: 'Synthetic cancellation' }),
        http().post(`/appointments/${visit.id}/check-in`).set(f.rec),
      ]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        200, 409,
      ]);
      const final = await seed.appointment.findUniqueOrThrow({
        where: { id: visit.id },
      });
      expect(final.status).toBe(
        results[0].status === 200 ? 'CANCELLED' : 'CHECKED_IN',
      );
    });

    it('refuses staff from another clinic and audits the denied change', async () => {
      const f = await fixture();
      const slot = await makeSlot(f);
      await http()
        .post(`/slots/${slot.id}/cancel`)
        .set(as(f.outsider.id, 'RECEPTIONIST'))
        .send({ reason: 'Synthetic denial' })
        .expect(404);
      await http()
        .post(`/slots/${slot.id}/cancel`)
        .set(f.pat)
        .send({ reason: 'Synthetic denial' })
        .expect(403);
      expect(
        await seed.auditLog.count({
          where: {
            actorId: f.outsider.id,
            entityId: slot.id,
            outcome: 'DENIED',
          },
        }),
      ).toBe(1);
      expect(
        (await seed.slot.findUniqueOrThrow({ where: { id: slot.id } })).status,
      ).toBe('OPEN');
    });

    it('rolls back both the appointment and slot when cancellation cannot be audited', async () => {
      const f = await fixture();
      const slot = await makeSlot(f);
      const booking = await book(f, slot.id).expect(201);
      const audit = vi
        .spyOn(app.get(AuditService), 'record')
        .mockRejectedValueOnce(new Error('Synthetic audit outage'));
      try {
        await http()
          .post(`/slots/${slot.id}/cancel`)
          .set(f.rec)
          .send({ reason: 'Synthetic cancellation' })
          .expect(500);
      } finally {
        audit.mockRestore();
      }
      expect(
        (await seed.slot.findUniqueOrThrow({ where: { id: slot.id } })).status,
      ).toBe('OPEN');
      expect(
        (
          await seed.appointment.findUniqueOrThrow({
            where: { id: booking.body.id },
          })
        ).status,
      ).toBe('BOOKED');
    });
  },
);
