// KAN-25: staff schedules and booking races against a real, migrated database.
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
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
