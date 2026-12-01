// KAN-37: assisted booking, immediate check-in and printed ticket positions.
import { Test } from '@nestjs/testing';
import { Logger, type INestApplication } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { AppointmentsService } from '../src/modules/appointments/appointments.service.js';
import { AuditService } from '../src/shared/audit.service.js';
import {
  addDays,
  cairoToday,
  startOfCairoDay,
} from '../src/shared/cairo-time.js';

const enabled = Boolean(
  process.env.DATABASE_URL && process.env.SEED_DATABASE_URL,
);
let phoneCounter = Math.floor(Math.random() * 1e8);
const phone = () => `+2018${String(phoneCounter++).padStart(8, '0').slice(-8)}`;
const as = (id: string, role: string) => ({
  'X-User-Id': id,
  'X-User-Type': role === 'PATIENT' ? 'PATIENT' : 'STAFF',
  'X-User-Roles': role === 'PATIENT' ? '' : role,
});

describe.skipIf(!enabled)(
  'KAN-37 walk-in booking and tickets (real database)',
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
    const patient = () =>
      seed.account.create({
        data: {
          type: 'PATIENT',
          name: 'Synthetic Walk In',
          phone: phone(),
          passwordHash: 'fake',
        },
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
          floor: '2',
          directionsAr: 'يمين المصعد',
          directionsEn: 'Right of the lift',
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
        department,
        clinic,
        doctor,
        receptionist,
        patient: p,
        rec: as(receptionist.id, 'RECEPTIONIST'),
      };
    };
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    // A long slot crossing now is valid at the desk, even before today's last minute.
    const slot = (f: Fixture, offset = 0) =>
      seed.slot.create({
        data: {
          doctorId: f.doctor.id,
          clinicId: f.clinic.id,
          startsAt: new Date(startOfCairoDay(cairoToday()).getTime() + offset),
          endsAt: startOfCairoDay(addDays(cairoToday(), 1)),
        },
      });
    const book = (f: Fixture, slotId: string, patientId = f.patient.id) =>
      http()
        .post(`/clinics/${f.clinic.id}/walk-ins`)
        .set(f.rec)
        .send({ patientId, slotId });

    it('books an unverified desk patient directly into CHECKED_IN with a complete ticket and audit/events', async () => {
      const f = await fixture();
      const available = await slot(f);
      const result = await book(f, available.id).expect(201);
      expect(result.body).toMatchObject({
        queueNumber: 1,
        peopleAhead: 0,
        appointment: {
          status: 'CHECKED_IN',
          patient: { id: f.patient.id, name: f.patient.name },
          doctor: { id: f.doctor.id, name: f.doctor.name },
          clinic: {
            id: f.clinic.id,
            building: 'A',
            floor: '2',
            directions: { en: 'Right of the lift' },
          },
          startsAt: available.startsAt.toISOString(),
        },
      });
      const visit = await seed.appointment.findUniqueOrThrow({
        where: { id: result.body.appointment.id },
      });
      expect(visit.status).toBe('CHECKED_IN');
      expect(visit.checkedInAt).toEqual(visit.bookedAt);
      expect(
        (await seed.account.findUniqueOrThrow({ where: { id: f.patient.id } }))
          .phoneVerifiedAt,
      ).toBeNull();
      const audit = await seed.auditLog.findMany({
        where: { entityId: visit.id },
        orderBy: { id: 'asc' },
      });
      expect(audit.map((r) => r.action)).toEqual([
        'appointment.book',
        'appointment.check_in',
      ]);
      expect(
        audit.every(
          (r) => r.actorId === f.receptionist.id && r.outcome === 'SUCCESS',
        ),
      ).toBe(true);
      expect(
        await seed.outboxEvent.count({
          where: {
            type: 'appointment.changed',
            payload: { path: ['appointmentId'], equals: visit.id },
          },
        }),
      ).toBe(1);
      expect(JSON.stringify(result.body)).not.toMatch(
        /password|phoneVerified|summary|medical|diagnosis/,
      );
      const board = await http()
        .get(`/clinics/${f.clinic.id}/queue`)
        .set(f.rec)
        .expect(200);
      expect(
        board.body.waiting.map(
          (v: { appointmentId: string }) => v.appointmentId,
        ),
      ).toContain(visit.id);
    });

    it('counts only waiting patients with this doctor in this clinic, matching the queue board', async () => {
      const f = await fixture();
      const other = await fixture();
      const earlier = new Date(Date.now() - 60_000);
      const waitingSlot = await slot(f);
      await seed.appointment.create({
        data: {
          slotId: waitingSlot.id,
          patientId: (await patient()).id,
          status: 'CHECKED_IN',
          checkedInAt: earlier,
        },
      });
      for (const [offset, status] of [
        [1, 'BOOKED'],
        [2, 'IN_CONSULTATION'],
        [3, 'NO_SHOW'],
      ] as const) {
        const s = await slot(f, offset);
        await seed.appointment.create({
          data: {
            slotId: s.id,
            patientId: (await patient()).id,
            status,
            checkedInAt: earlier,
          },
        });
      }
      const anotherDoctorSlot = await slot(other);
      await seed.slot.update({
        where: { id: anotherDoctorSlot.id },
        data: { clinicId: f.clinic.id },
      });
      await seed.appointment.create({
        data: {
          slotId: anotherDoctorSlot.id,
          patientId: (await patient()).id,
          status: 'CHECKED_IN',
          checkedInAt: earlier,
        },
      });
      const anotherClinicSlot = await slot(f, 4);
      await seed.slot.update({
        where: { id: anotherClinicSlot.id },
        data: { clinicId: other.clinic.id },
      });
      await seed.appointment.create({
        data: {
          slotId: anotherClinicSlot.id,
          patientId: (await patient()).id,
          status: 'CHECKED_IN',
          checkedInAt: earlier,
        },
      });
      const available = await slot(f, 5);
      const result = await book(f, available.id).expect(201);
      expect(result.body).toMatchObject({ queueNumber: 2, peopleAhead: 1 });
      const position = await http()
        .get(`/appointments/${result.body.appointment.id}/queue-position`)
        .set(as(f.patient.id, 'PATIENT'))
        .expect(200);
      expect(position.body.peopleAhead).toBe(result.body.peopleAhead);
    });

    it('uses the queue ID tie-breaker when two check-ins have the same timestamp', async () => {
      const f = await fixture();
      const slots = [await slot(f), await slot(f, 1)];
      const secondPatient = await patient();
      const now = new Date();
      const appointments = app.get(AppointmentsService);
      const original = appointments.bookWalkIn.bind(appointments);
      let count = 0;
      let release!: () => void;
      const bothBooked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const spy = vi
        .spyOn(appointments, 'bookWalkIn')
        .mockImplementation(async (caller, clinicId, input) => {
          const visit = await original(caller, clinicId, input, now);
          if (++count === 2) release();
          await bothBooked;
          return visit;
        });
      try {
        const results = await Promise.all([
          book(f, slots[0].id).expect(201),
          book(f, slots[1].id, secondPatient.id).expect(201),
        ]);
        const ordered = results.sort((a, b) =>
          a.body.appointment.id.localeCompare(b.body.appointment.id),
        );
        expect(ordered.map((r) => r.body.queueNumber)).toEqual([1, 2]);
        for (const r of ordered) {
          const position = await http()
            .get(`/appointments/${r.body.appointment.id}/queue-position`)
            .set(as(r.body.appointment.patient.id, 'PATIENT'))
            .expect(200);
          expect(position.body.peopleAhead).toBe(r.body.peopleAhead);
        }
      } finally {
        release();
        spy.mockRestore();
      }
    });

    it('includes patients moved to the front even if they checked in later than the ticket holder', async () => {
      const f = await fixture();
      const available = await slot(f);
      const prioritySlot = await slot(f, 1);
      const appointments = app.get(AppointmentsService);
      const original = appointments.bookWalkIn.bind(appointments);
      const spy = vi
        .spyOn(appointments, 'bookWalkIn')
        .mockImplementation(async (...args) => {
          const visit = await original(...args);
          const later = new Date(visit.checkedInAt!.getTime() + 1000);
          await seed.appointment.create({
            data: {
              slotId: prioritySlot.id,
              patientId: (await patient()).id,
              status: 'CHECKED_IN',
              checkedInAt: later,
              movedUpAt: later,
              moveUpReason: 'Synthetic priority',
            },
          });
          return visit;
        });
      try {
        expect((await book(f, available.id).expect(201)).body).toMatchObject({
          peopleAhead: 1,
          queueNumber: 2,
        });
      } finally {
        spy.mockRestore();
      }
    });

    it.each([
      'blocked',
      'cancelled',
      'ended',
      'tomorrow',
      'inactive doctor',
      'inactive clinic',
      'inactive department',
      'removed doctor role',
      'unassigned doctor',
    ])(
      'refuses an unavailable %s slot and audits the failed booking',
      async (kind) => {
        const f = await fixture();
        const available = await slot(f);
        if (kind === 'blocked' || kind === 'cancelled')
          await seed.slot.update({
            where: { id: available.id },
            data: {
              status: kind === 'blocked' ? 'BLOCKED' : 'CANCELLED',
              statusReason: 'Synthetic reason',
            },
          });
        if (kind === 'ended')
          await seed.slot.update({
            where: { id: available.id },
            data: {
              startsAt: new Date(Date.now() - 120_000),
              endsAt: new Date(Date.now() - 60_000),
            },
          });
        if (kind === 'tomorrow')
          await seed.slot.update({
            where: { id: available.id },
            data: {
              startsAt: startOfCairoDay(addDays(cairoToday(), 1)),
              endsAt: startOfCairoDay(addDays(cairoToday(), 2)),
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
            data: { roles: ['ADMIN'] },
          });
        if (kind === 'unassigned doctor')
          await seed.staffClinic.delete({
            where: {
              staffId_clinicId: { staffId: f.doctor.id, clinicId: f.clinic.id },
            },
          });
        const result = await book(f, available.id).expect(409);
        expect(result.body.error.code).toBe('SLOT_UNAVAILABLE');
        expect(
          await seed.appointment.count({ where: { slotId: available.id } }),
        ).toBe(0);
        expect(
          await seed.auditLog.count({
            where: {
              entityId: available.id,
              action: 'appointment.book',
              outcome: 'FAILED',
            },
          }),
        ).toBe(1);
      },
    );

    it.each(['missing', 'inactive', 'staff'])(
      'refuses a %s patient before booking',
      async (kind) => {
        const f = await fixture();
        const available = await slot(f);
        if (kind === 'inactive')
          await seed.account.update({
            where: { id: f.patient.id },
            data: { active: false },
          });
        await book(
          f,
          available.id,
          kind === 'missing'
            ? randomUUID()
            : kind === 'staff'
              ? f.receptionist.id
              : f.patient.id,
        ).expect(400);
        expect(
          await seed.appointment.count({ where: { slotId: available.id } }),
        ).toBe(0);
      },
    );

    it('hides an unassigned clinic and refuses a different clinic slot without booking it', async () => {
      const f = await fixture();
      const other = await fixture();
      const available = await slot(other);
      await http()
        .post(`/clinics/${other.clinic.id}/walk-ins`)
        .set(f.rec)
        .send({ patientId: f.patient.id, slotId: available.id })
        .expect(404);
      await book(f, available.id).expect(400);
      expect(
        await seed.appointment.count({ where: { slotId: available.id } }),
      ).toBe(0);
      expect(
        await seed.auditLog.count({
          where: {
            entityId: other.clinic.id,
            actorId: f.receptionist.id,
            outcome: 'DENIED',
          },
        }),
      ).toBe(1);
    });

    it('does not double-book when two desk requests compete for one slot', async () => {
      const f = await fixture();
      const available = await slot(f);
      const other = await patient();
      const results = await Promise.all([
        book(f, available.id),
        book(f, available.id, other.id),
      ]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        201, 409,
      ]);
      expect(results.find((r) => r.status === 409)!.body.error.code).toBe(
        'SLOT_TAKEN',
      );
      expect(
        await seed.appointment.count({
          where: { slotId: available.id, status: 'CHECKED_IN' },
        }),
      ).toBe(1);
      expect(
        await seed.auditLog.count({
          where: { entityId: available.id, outcome: 'FAILED' },
        }),
      ).toBe(1);
    });

    const followUp = async (f: Fixture) => {
      const oldSlot = await seed.slot.create({
        data: {
          clinicId: f.clinic.id,
          doctorId: f.doctor.id,
          startsAt: startOfCairoDay(addDays(cairoToday(), -1)),
          endsAt: startOfCairoDay(cairoToday()),
        },
      });
      const oldVisit = await seed.appointment.create({
        data: {
          slotId: oldSlot.id,
          patientId: f.patient.id,
          status: 'COMPLETED',
        },
      });
      return seed.followUpRequest.create({
        data: {
          appointmentId: oldVisit.id,
          patientId: f.patient.id,
          doctorId: f.doctor.id,
          dueOn: new Date(),
        },
      });
    };
    it('links a pending follow-up to the walk-in', async () => {
      const f = await fixture();
      const pending = await followUp(f);
      const available = await slot(f);
      const booked = await book(f, available.id).expect(201);
      expect(
        (
          await seed.followUpRequest.findUniqueOrThrow({
            where: { id: pending.id },
          })
        ).bookedAppointmentId,
      ).toBe(booked.body.appointment.id);
    });

    it('rolls booking, check-in, follow-up and events back if the second audit write fails', async () => {
      const f = await fixture();
      const pending = await followUp(f);
      const available = await slot(f);
      const audit = app.get(AuditService);
      const original = audit.record.bind(audit);
      let rolledBackId: string | undefined;
      const spy = vi
        .spyOn(audit, 'record')
        .mockImplementation(async (entry, db) => {
          if (entry.action === 'appointment.book')
            rolledBackId = entry.entityId;
          if (entry.action === 'appointment.check_in')
            throw new Error('Private synthetic query arguments');
          return original(entry, db);
        });
      const logger = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        const result = await book(f, available.id).expect(500);
        expect(JSON.stringify(result.body)).not.toContain('Private synthetic');
        expect(JSON.stringify(logger.mock.calls)).not.toContain(
          'Private synthetic',
        );
      } finally {
        spy.mockRestore();
        logger.mockRestore();
      }
      expect(
        await seed.appointment.count({ where: { slotId: available.id } }),
      ).toBe(0);
      expect(
        (
          await seed.followUpRequest.findUniqueOrThrow({
            where: { id: pending.id },
          })
        ).bookedAppointmentId,
      ).toBeNull();
      expect(
        await seed.auditLog.count({
          where: {
            actorId: f.receptionist.id,
            action: { in: ['appointment.book', 'appointment.check_in'] },
          },
        }),
      ).toBe(0);
      expect(rolledBackId).toBeDefined();
      expect(
        await seed.outboxEvent.count({
          where: {
            type: 'appointment.changed',
            payload: { path: ['appointmentId'], equals: rolledBackId! },
          },
        }),
      ).toBe(0);
      // The released slot can be booked cleanly after the failed transaction.
      await book(f, available.id).expect(201);
    });
  },
);
