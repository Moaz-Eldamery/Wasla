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
let tick = 0;
const as = (id: string, role: string) => ({
  'X-User-Id': id,
  'X-User-Type': role === 'PATIENT' ? 'PATIENT' : 'STAFF',
  'X-User-Roles': role === 'PATIENT' ? '' : role,
});
describe.skipIf(!enabled)(
  'KAN-53 appointment-only delegation (real database)',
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
    const parent = () =>
      seed.account.create({
        data: {
          type: 'PATIENT',
          name: 'Synthetic Caregiver',
          phone: `+2014${String(counter++).padStart(8, '0').slice(-8)}`,
          passwordHash: 'fake',
        },
      });
    const child = async (caregiverId: string) => {
      const row = await seed.account.create({
        data: {
          type: 'PATIENT',
          managedOnly: true,
          name: 'Synthetic Dependent',
          passwordHash: 'fake',
        },
      });
      await seed.dependent.create({
        data: { id: row.id, caregiverId, relationship: 'Child' },
      });
      return row;
    };
    const fixture = async () => {
      const caregiver = await parent();
      const other = await parent();
      const dependent = await child(caregiver.id);
      const department = await seed.department.create({
        data: { kind: 'CLINICAL', nameAr: 'تجريبي', nameEn: 'Synthetic' },
      });
      const clinic = await seed.clinic.create({
        data: {
          departmentId: department.id,
          nameAr: 'تجريبي',
          nameEn: 'Synthetic',
          building: 'A',
          floor: '1',
          directionsAr: 'تجريبي',
          directionsEn: 'Synthetic',
        },
      });
      const doctor = await seed.account.create({
        data: {
          type: 'STAFF',
          name: 'Synthetic Doctor',
          email: `${randomUUID()}@synthetic.test`,
          roles: ['DOCTOR'],
          passwordHash: 'fake',
        },
      });
      await seed.staffClinic.create({
        data: { staffId: doctor.id, clinicId: clinic.id },
      });
      return {
        caregiver,
        other,
        dependent,
        clinic,
        doctor,
        pat: as(caregiver.id, 'PATIENT'),
        foreign: as(other.id, 'PATIENT'),
      };
    };
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    const slot = (
      f: Fixture,
      startsAt = new Date(Date.now() + 3_600_000 + tick++ * 1000),
    ) =>
      seed.slot.create({
        data: {
          clinicId: f.clinic.id,
          doctorId: f.doctor.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 900_000),
        },
      });
    const root = (id: string) => `/dependents/${id}/appointments`;
    const book = (f: Fixture, slotId: string) =>
      http().post(root(f.dependent.id)).set(f.pat).send({ slotId });
    it('books the dependent while auditing the actual caregiver and keeping self lists separate', async () => {
      const f = await fixture();
      const s = await slot(f);
      const visit = await book(f, s.id).expect(201);
      expect(visit.body.patient.id).toBe(f.dependent.id);
      await book(f, s.id).expect(200);
      const history = await http()
        .get(root(f.dependent.id))
        .set(f.pat)
        .expect(200);
      expect(history.headers['cache-control']).toBe('private, no-store');
      expect(history.body.map((a: { id: string }) => a.id)).toEqual([
        visit.body.id,
      ]);
      expect(
        (
          await http()
            .get('/me/appointments?when=upcoming')
            .set(f.pat)
            .expect(200)
        ).body,
      ).toEqual([]);
      const audit = await seed.auditLog.findMany({
        where: { entityId: visit.body.id, action: 'appointment.book' },
      });
      expect(audit).toHaveLength(1);
      expect(audit[0].actorId).toBe(f.caregiver.id);
      expect(
        (await http().get('/me/notifications').set(f.pat).expect(200)).body
          .items,
      ).toEqual([]);
    });
    it('makes foreign and missing profiles indistinguishable for every operation', async () => {
      const f = await fixture();
      const s = await slot(f);
      const visit = await book(f, s.id).expect(201);
      for (const action of ['list', 'book', 'cancel', 'reschedule']) {
        const send = (id: string) =>
          action === 'list'
            ? http().get(root(id)).set(f.foreign)
            : http()
                .post(
                  action === 'book'
                    ? root(id)
                    : `${root(id)}/${visit.body.id}/${action}`,
                )
                .set(f.foreign)
                .send({ slotId: s.id });
        const existing = await send(f.dependent.id).expect(404);
        const missing = await send(randomUUID()).expect(404);
        expect(existing.body).toEqual(missing.body);
      }
      expect(
        (
          await seed.appointment.findUniqueOrThrow({
            where: { id: visit.body.id },
          })
        ).status,
      ).toBe('BOOKED');
      expect(
        await seed.auditLog.count({
          where: {
            actorId: f.other.id,
            action: 'dependent.access',
            outcome: 'DENIED',
          },
        }),
      ).toBe(8);
    });
    it('does not treat a sibling, the caregiver or an independent account as the selected profile', async () => {
      const f = await fixture();
      const sibling = await child(f.caregiver.id);
      const s = await slot(f);
      const visit = await book(f, s.id).expect(201);
      await http()
        .post(`${root(sibling.id)}/${visit.body.id}/cancel`)
        .set(f.pat)
        .expect(404);
      await http().get(root(f.caregiver.id)).set(f.pat).expect(404);
      await http().get(root(f.other.id)).set(f.pat).expect(404);
      await http()
        .post(root(f.dependent.id))
        .set(f.pat)
        .send({ slotId: s.id, patientId: f.other.id })
        .expect(400);
    });
    it('never grants clinical reads through caregiver ownership', async () => {
      const f = await fixture();
      const s = await slot(f);
      const visit = await book(f, s.id).expect(201);
      for (const suffix of ['', '/summary', '/journey', '/queue-position'])
        await http()
          .get(`/appointments/${visit.body.id}${suffix}`)
          .set(f.pat)
          .expect(404);
      await http()
        .get(`/appointments/${visit.body.id}/notes`)
        .set(f.pat)
        .expect(403);
      const test = await seed.testOrder.create({
        data: {
          appointmentId: visit.body.id,
          clinicId: f.clinic.id,
          orderedById: f.doctor.id,
          testName: 'Private synthetic test',
          status: 'RELEASED',
          releasedById: f.doctor.id,
          releasedAt: new Date(),
        },
      });
      await http().get(`/tests/${test.id}/result/file`).set(f.pat).expect(404);
      expect(
        (await http().get('/me/results').set(f.pat).expect(200)).body,
      ).toEqual([]);
      expect(
        JSON.stringify(
          (await http().get(root(f.dependent.id)).set(f.pat).expect(200)).body,
        ),
      ).not.toContain('Private synthetic test');
    });
    it('reschedules and cancels with ordinary retry/state rules while preserving profile identity', async () => {
      const f = await fixture();
      const s = await slot(f);
      const target = await slot(f);
      const visit = await book(f, s.id).expect(201);
      const moved = await http()
        .post(`${root(f.dependent.id)}/${visit.body.id}/reschedule`)
        .set(f.pat)
        .send({ slotId: target.id })
        .expect(200);
      expect(moved.body).toMatchObject({
        id: visit.body.id,
        patient: { id: f.dependent.id },
        bookedAt: visit.body.bookedAt,
      });
      await http()
        .post(`${root(f.dependent.id)}/${visit.body.id}/cancel`)
        .set(f.pat)
        .expect(200);
      await http()
        .post(`${root(f.dependent.id)}/${visit.body.id}/cancel`)
        .set(f.pat)
        .expect(200);
      expect(
        (
          await seed.appointment.findUniqueOrThrow({
            where: { id: visit.body.id },
          })
        ).status,
      ).toBe('CANCELLED');
      const actions = await seed.auditLog.findMany({
        where: { entityId: visit.body.id, outcome: 'SUCCESS' },
      });
      expect(actions.every((a) => a.actorId === f.caregiver.id)).toBe(true);
      expect(
        await seed.appointment.count({
          where: { slotId: target.id, status: { not: 'CANCELLED' } },
        }),
      ).toBe(0);
    });
    it.each(['CHECKED_IN', 'COMPLETED'] as const)(
      'refuses caregiver changes once the visit is %s',
      async (status) => {
        const f = await fixture();
        const s = await slot(f);
        const target = await slot(f);
        const visit = await seed.appointment.create({
          data: { slotId: s.id, patientId: f.dependent.id, status },
        });
        await http()
          .post(`${root(f.dependent.id)}/${visit.id}/cancel`)
          .set(f.pat)
          .expect(409);
        await http()
          .post(`${root(f.dependent.id)}/${visit.id}/reschedule`)
          .set(f.pat)
          .send({ slotId: target.id })
          .expect(409);
      },
    );
    it('allows a late BOOKED dependent visit to change until check-in', async () => {
      const f = await fixture();
      const old = await slot(f, new Date(Date.now() - 86_400_000));
      const target = await slot(f);
      const visit = await seed.appointment.create({
        data: { slotId: old.id, patientId: f.dependent.id },
      });
      await http()
        .post(`${root(f.dependent.id)}/${visit.id}/reschedule`)
        .set(f.pat)
        .send({ slotId: target.id })
        .expect(200);
    });
    it('does not return a caregiver own booking as a dependent retry or double-book competing requests', async () => {
      const f = await fixture();
      const s = await slot(f);
      await http()
        .post('/appointments')
        .set(f.pat)
        .send({ slotId: s.id })
        .expect(201);
      await book(f, s.id).expect(409);
      const target = await slot(f);
      const sibling = await child(f.caregiver.id);
      const results = await Promise.all([
        book(f, target.id),
        http().post(root(sibling.id)).set(f.pat).send({ slotId: target.id }),
      ]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        201, 409,
      ]);
    });
    it('links the dependent follow-up rather than a caregiver follow-up', async () => {
      const f = await fixture();
      const follows = [];
      for (const patientId of [f.caregiver.id, f.dependent.id]) {
        const s = await slot(
          f,
          new Date(Date.now() - 86_400_000 + tick++ * 1000),
        );
        const origin = await seed.appointment.create({
          data: { slotId: s.id, patientId, status: 'COMPLETED' },
        });
        follows.push(
          await seed.followUpRequest.create({
            data: {
              appointmentId: origin.id,
              patientId,
              doctorId: f.doctor.id,
              dueOn: new Date(),
              note: 'Private follow-up note',
            },
          }),
        );
      }
      const s = await slot(f);
      const visit = await book(f, s.id).expect(201);
      expect(
        (
          await seed.followUpRequest.findUniqueOrThrow({
            where: { id: follows[0].id },
          })
        ).bookedAppointmentId,
      ).toBeNull();
      expect(
        (
          await seed.followUpRequest.findUniqueOrThrow({
            where: { id: follows[1].id },
          })
        ).bookedAppointmentId,
      ).toBe(visit.body.id);
      expect(
        (await http().get('/me/follow-ups').set(f.pat).expect(200)).body.map(
          (v: { id: string }) => v.id,
        ),
      ).toEqual([follows[0].id]);
    });
    it('rolls delegated booking back if its audit cannot be saved', async () => {
      const f = await fixture();
      const s = await slot(f);
      const audit = vi
        .spyOn(app.get(AuditService), 'record')
        .mockRejectedValueOnce(new Error('Synthetic audit outage'));
      const logger = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        await book(f, s.id).expect(500);
      } finally {
        audit.mockRestore();
        logger.mockRestore();
      }
      expect(await seed.appointment.count({ where: { slotId: s.id } })).toBe(0);
      expect(
        await seed.notification.count({ where: { patientId: f.dependent.id } }),
      ).toBe(0);
    });
  },
);
