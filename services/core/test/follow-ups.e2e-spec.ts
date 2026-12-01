// KAN-40: patient follow-ups, linking races and the doctor's private to-do list.
import { Test } from '@nestjs/testing';
import { Logger, type INestApplication } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { AuditService } from '../src/shared/audit.service.js';

const enabled = Boolean(
  process.env.DATABASE_URL && process.env.SEED_DATABASE_URL,
);
let counter = Math.floor(Math.random() * 1e8);
let slotTick = 0;
const as = (id: string, role: string) => ({
  'X-User-Id': id,
  'X-User-Type': role === 'PATIENT' ? 'PATIENT' : 'STAFF',
  'X-User-Roles': role === 'PATIENT' ? '' : role,
});
describe.skipIf(!enabled)(
  'KAN-40 follow-ups (real database)',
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
            name: `Synthetic ${role}`,
            roles: [role],
            email: `${randomUUID()}@synthetic.test`,
            passwordHash: 'fake',
          },
        });
      const doctor = await staff('DOCTOR');
      const receptionist = await staff('RECEPTIONIST');
      const patient = await seed.account.create({
        data: {
          type: 'PATIENT',
          name: 'Synthetic Patient',
          phone: `+2012${String(counter++).padStart(8, '0').slice(-8)}`,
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
        patient,
        doc: as(doctor.id, 'DOCTOR'),
        rec: as(receptionist.id, 'RECEPTIONIST'),
        pat: as(patient.id, 'PATIENT'),
      };
    };
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    const slot = (
      f: Fixture,
      // Soon, so the slot is still on today's Cairo day (check-in only works
      // then) unless the run starts in the last minutes before midnight.
      startsAt = new Date(Date.now() + 60_000 + slotTick++ * 1000),
    ) =>
      seed.slot.create({
        data: {
          clinicId: f.clinic.id,
          doctorId: f.doctor.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 900_000),
        },
      });
    const origin = async (
      f: Fixture,
      status:
        | 'BOOKED'
        | 'CHECKED_IN'
        | 'IN_CONSULTATION'
        | 'COMPLETED'
        | 'CANCELLED'
        | 'NO_SHOW' = 'COMPLETED',
      startsAt = new Date(Date.now() - 86_400_000 + slotTick++ * 1000),
    ) => {
      const s = await slot(f, startsAt);
      return seed.appointment.create({
        data: { slotId: s.id, patientId: f.patient.id, status },
      });
    };
    const ask = (
      f: Fixture,
      appointmentId: string,
      weeks = 2,
      note = 'Patient-facing synthetic note',
    ) =>
      http()
        .put(`/appointments/${appointmentId}/follow-up`)
        .set(f.doc)
        .send({ weeks, note });
    const list = (f: Fixture) => http().get('/me/follow-ups').set(f.pat);
    const book = (f: Fixture, slotId: string) =>
      http().post('/appointments').set(f.pat).send({ slotId });

    it.each(['IN_CONSULTATION', 'COMPLETED'] as const)(
      'lets the own doctor request a follow-up during %s, with a Cairo due day and live event',
      async (status) => {
        const f = await fixture();
        const visit = await origin(f, status, new Date('2026-11-30T22:30:00Z'));
        const result = await ask(f, visit.id).expect(200);
        expect(result.body).toMatchObject({
          dueOn: '2026-12-15',
          note: 'Patient-facing synthetic note',
          bookedAppointment: null,
        });
        const own = await list(f).expect(200);
        expect(own.headers['cache-control']).toBe('private, no-store');
        expect(own.body).toEqual([
          expect.objectContaining({
            id: result.body.id,
            bookingDepartmentId: f.department.id,
          }),
        ]);
        expect(JSON.stringify(own.body)).not.toMatch(
          /clinicalNotes|passwordHash|staffClinics|roles|active/,
        );
        expect(
          await seed.outboxEvent.count({
            where: {
              type: 'appointment.changed',
              payload: { path: ['appointmentId'], equals: visit.id },
            },
          }),
        ).toBe(1);
      },
    );
    it('returns only the signed-in patient, regardless of a forged patient selector', async () => {
      const f = await fixture();
      const other = await fixture();
      const a = await origin(f);
      const b = await origin(other);
      const mine = await ask(f, a.id).expect(200);
      await ask(other, b.id, 2, 'Other patient private note').expect(200);
      const result = await http()
        .get('/me/follow-ups')
        .set(f.pat)
        .query({ patientId: other.patient.id })
        .expect(200);
      expect(result.body.map((r: { id: string }) => r.id)).toEqual([
        mine.body.id,
      ]);
      expect(JSON.stringify(result.body)).not.toContain(
        'Other patient private note',
      );
      await http()
        .get(`/appointments/${a.id}/follow-up`)
        .set(f.pat)
        .expect(403);
      const actual = await http()
        .get(`/appointments/${a.id}/follow-up`)
        .set(other.doc)
        .expect(404);
      const missing = await http()
        .get(`/appointments/${randomUUID()}/follow-up`)
        .set(other.doc)
        .expect(404);
      expect(actual.body).toEqual(missing.body);
    });
    it.each(['BOOKED', 'CHECKED_IN', 'CANCELLED', 'NO_SHOW'] as const)(
      'refuses requesting a follow-up in %s',
      async (status) => {
        const f = await fixture();
        const visit = await origin(f, status);
        await ask(f, visit.id).expect(409);
        expect(
          await seed.followUpRequest.count({
            where: { appointmentId: visit.id },
          }),
        ).toBe(0);
      },
    );
    it.each([
      { weeks: 0 },
      { weeks: 53 },
      { weeks: 1.5 },
      { weeks: 2, note: 'x'.repeat(501) },
    ])('validates follow-up input: %j', async (body) => {
      const f = await fixture();
      const visit = await origin(f);
      await http()
        .put(`/appointments/${visit.id}/follow-up`)
        .set(f.doc)
        .send(body)
        .expect(400);
      expect(
        await seed.followUpRequest.count({
          where: { appointmentId: visit.id },
        }),
      ).toBe(0);
    });
    it.each(['doctor', 'role', 'assignment', 'clinic', 'department'])(
      'keeps requests visible when the %s is unavailable, without offering a booking default',
      async (kind) => {
        const f = await fixture();
        const visit = await origin(f);
        await ask(f, visit.id).expect(200);
        if (kind === 'doctor')
          await seed.account.update({
            where: { id: f.doctor.id },
            data: { active: false },
          });
        if (kind === 'role')
          await seed.account.update({
            where: { id: f.doctor.id },
            data: { roles: ['ADMIN'] },
          });
        if (kind === 'assignment')
          await seed.staffClinic.delete({
            where: {
              staffId_clinicId: { staffId: f.doctor.id, clinicId: f.clinic.id },
            },
          });
        if (kind === 'clinic')
          await seed.clinic.update({
            where: { id: f.clinic.id },
            data: { active: false },
          });
        if (kind === 'department')
          await seed.department.update({
            where: { id: f.department.id },
            data: { active: false },
          });
        expect((await list(f).expect(200)).body).toEqual([
          expect.objectContaining({ bookingDepartmentId: null }),
        ]);
      },
    );
    it('serializes simultaneous requests for the same visit into one editable pending request', async () => {
      const f = await fixture();
      const visit = await origin(f);
      const results = await Promise.all([
        ask(f, visit.id, 1, 'First synthetic note'),
        ask(f, visit.id, 3, 'Second synthetic note'),
      ]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      expect(results[0].body.id).toBe(results[1].body.id);
      expect(
        await seed.followUpRequest.count({
          where: { appointmentId: visit.id },
        }),
      ).toBe(1);
    });
    it('books the oldest pending request, hides it from pending lists and refuses later doctor edits', async () => {
      const f = await fixture();
      const first = await origin(f);
      const later = await origin(
        f,
        'COMPLETED',
        new Date(Date.now() - 172_800_000),
      );
      const old = await ask(f, first.id, 1).expect(200);
      const next = await ask(f, later.id, 4).expect(200);
      expect(
        (await list(f).expect(200)).body.map((r: { id: string }) => r.id),
      ).toEqual([old.body.id, next.body.id]);
      const target = await slot(f);
      const booked = await book(f, target.id).expect(201);
      const linked = await seed.followUpRequest.findUniqueOrThrow({
        where: { id: old.body.id },
      });
      expect(linked.bookedAppointmentId).toBe(booked.body.id);
      await ask(f, first.id, 5).expect(409);
      expect(
        (await list(f).expect(200)).body.map((r: { id: string }) => r.id),
      ).toEqual([next.body.id]);
      expect(
        (
          await http().get('/doctors/me/to-do').set(f.doc).expect(200)
        ).body.followUps.map((r: { id: string }) => r.id),
      ).toEqual([next.body.id]);
    });
    it('links two simultaneous bookings to successive requests, even while the oldest row is locked', async () => {
      const f = await fixture();
      const sourceA = await origin(f);
      const sourceB = await origin(
        f,
        'COMPLETED',
        new Date(Date.now() - 172_800_000),
      );
      const a = await ask(f, sourceA.id, 1).expect(200);
      const b = await ask(f, sourceB.id, 4).expect(200);
      const s1 = await slot(f);
      const s2 = await slot(f, new Date(Date.now() + 7_200_000));
      let unlock!: () => void;
      let signal!: (pid: number) => void;
      const gate = new Promise<void>((resolve) => {
        unlock = resolve;
      });
      const held = new Promise<number>((resolve) => {
        signal = resolve;
      });
      const holding = seed.$transaction(
        async (db) => {
          await db.$queryRaw`SELECT id FROM core.follow_up_requests WHERE id = ${a.body.id}::uuid FOR UPDATE`;
          const [row] = await db.$queryRaw<
            { pid: number }[]
          >`SELECT pg_backend_pid() AS pid`;
          signal(row.pid);
          await gate;
        },
        { timeout: 15_000 },
      );
      const pid = await held;
      const requests = Promise.all([
        book(f, s1.id).then((r) => r),
        book(f, s2.id).then((r) => r),
      ]);
      try {
        let blocked = false;
        for (let tries = 0; tries < 200; tries++) {
          const [row] = await seed.$queryRaw<
            { n: number }[]
          >`WITH RECURSIVE blocked AS (
          SELECT pid FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))
          UNION SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid = ANY(pg_blocking_pids(a.pid))
        ) SELECT count(*)::int AS n FROM blocked`;
          if (row.n >= 2) {
            blocked = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(blocked).toBe(true);
      } finally {
        unlock();
        await holding;
      }
      const results = await requests;
      expect(results.map((r) => r.status)).toEqual([201, 201]);
      const saved = await seed.followUpRequest.findMany({
        where: { id: { in: [a.body.id, b.body.id] } },
      });
      expect(new Set(saved.map((r) => r.bookedAppointmentId))).toEqual(
        new Set(results.map((r) => r.body.id)),
      );
    });
    it.each(['patient', 'staff', 'no-show'])(
      'returns a linked request to both pending lists after %s cancellation/no-show',
      async (by) => {
        const f = await fixture();
        const source = await origin(f);
        const follow = await ask(f, source.id).expect(200);
        const target = await slot(f);
        const booked = await book(f, target.id).expect(201);
        expect((await list(f).expect(200)).body).toHaveLength(0);
        if (by === 'patient')
          await http()
            .post(`/appointments/${booked.body.id}/cancel`)
            .set(f.pat)
            .expect(200);
        if (by === 'staff')
          await http()
            .post(`/slots/${target.id}/cancel`)
            .set(f.rec)
            .send({ reason: 'Synthetic cancellation' })
            .expect(200);
        if (by === 'no-show') {
          await http()
            .post(`/appointments/${booked.body.id}/check-in`)
            .set(f.rec)
            .expect(200);
          await http()
            .post(`/appointments/${booked.body.id}/no-show`)
            .set(f.rec)
            .send({ reason: 'Synthetic no-show' })
            .expect(200);
        }
        expect(
          (await list(f).expect(200)).body.map((r: { id: string }) => r.id),
        ).toEqual([follow.body.id]);
        expect(
          (
            await http().get('/doctors/me/to-do').set(f.doc).expect(200)
          ).body.followUps.map((r: { id: string }) => r.id),
        ).toEqual([follow.body.id]);
      },
    );
    it('rolls a request and its event back on audit failure without logging its private note', async () => {
      const f = await fixture();
      const source = await origin(f);
      const audit = vi
        .spyOn(app.get(AuditService), 'record')
        .mockRejectedValueOnce(
          new Error('Private synthetic note in query arguments'),
        );
      const logger = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        const result = await ask(f, source.id).expect(500);
        expect(JSON.stringify(result.body)).not.toContain(
          'Private synthetic note',
        );
        expect(JSON.stringify(logger.mock.calls)).not.toContain(
          'Private synthetic note',
        );
      } finally {
        audit.mockRestore();
        logger.mockRestore();
      }
      expect(
        await seed.followUpRequest.count({
          where: { appointmentId: source.id },
        }),
      ).toBe(0);
      expect(
        await seed.outboxEvent.count({
          where: { payload: { path: ['appointmentId'], equals: source.id } },
        }),
      ).toBe(0);
    });
    it('shows only the calling doctor results, unfinished latest notes and pending follow-ups', async () => {
      const f = await fixture();
      const other = await fixture();
      const missing = await origin(f);
      const summaryMissing = await origin(f);
      const done = await origin(f);
      const old = await origin(
        f,
        'COMPLETED',
        new Date(Date.now() - 32 * 86_400_000),
      );
      await seed.visitNoteVersion.createMany({
        data: [
          {
            appointmentId: summaryMissing.id,
            version: 1,
            clinicalNotes: 'Private synthetic notes',
            patientSummary: null,
            authorId: f.doctor.id,
          },
          {
            appointmentId: done.id,
            version: 1,
            clinicalNotes: 'Private synthetic notes',
            patientSummary: 'Synthetic summary',
            authorId: f.doctor.id,
          },
        ],
      });
      const follow = await ask(f, missing.id).expect(200);
      const another = await origin(other);
      await ask(other, another.id).expect(200);
      const labDept = await seed.department.create({
        data: { kind: 'LAB', nameAr: 'تجريبي', nameEn: 'Synthetic Lab' },
      });
      const lab = await seed.clinic.create({
        data: {
          departmentId: labDept.id,
          nameAr: 'تجريبي',
          nameEn: 'Synthetic Lab',
          building: 'B',
          floor: '1',
          directionsAr: 'تجريبي',
          directionsEn: 'Synthetic',
        },
      });
      const tests = [];
      for (const [visit, doctorId, urgent] of [
        [missing, f.doctor.id, false],
        [missing, f.doctor.id, true],
        [another, other.doctor.id, false],
      ] as const) {
        tests.push(
          await seed.testOrder.create({
            data: {
              appointmentId: visit.id,
              clinicId: lab.id,
              orderedById: doctorId,
              testName: 'Synthetic test',
              status: 'AWAITING_REVIEW',
              urgent,
              urgentReason: urgent ? 'Synthetic urgent finding' : null,
            },
          }),
        );
      }
      const result = await http()
        .get('/doctors/me/to-do')
        .set(f.doc)
        .expect(200);
      expect(
        result.body.resultsToReview.map((r: { testId: string }) => r.testId),
      ).toEqual([tests[1].id, tests[0].id]);
      expect(result.body.notesToFinish).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            appointmentId: missing.id,
            missing: 'NOTES',
          }),
          expect.objectContaining({
            appointmentId: summaryMissing.id,
            missing: 'SUMMARY',
          }),
        ]),
      );
      expect(
        result.body.notesToFinish.map(
          (r: { appointmentId: string }) => r.appointmentId,
        ),
      ).not.toContain(done.id);
      expect(
        result.body.notesToFinish.map(
          (r: { appointmentId: string }) => r.appointmentId,
        ),
      ).not.toContain(old.id);
      expect(result.body.followUps.map((r: { id: string }) => r.id)).toEqual([
        follow.body.id,
      ]);
      expect(JSON.stringify(result.body)).not.toContain(another.id);
      expect(JSON.stringify((await list(f).expect(200)).body)).not.toContain(
        'Private synthetic notes',
      );
    });
  },
);
