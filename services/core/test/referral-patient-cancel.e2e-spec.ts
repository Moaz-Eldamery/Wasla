// KAN-58 × KAN-25 × KAN-38: a patient cancelling a visit booked for a referral, against a real database.
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaClient } from '../src/generated/prisma/client.js';

const enabled = Boolean(process.env.DATABASE_URL && process.env.SEED_DATABASE_URL);
let phoneCounter = Math.floor(Math.random() * 1e8);
const phone = () => `+2018${String(phoneCounter++).padStart(8, '0').slice(-8)}`;
const as = (id: string, role: string) => ({
  'X-User-Id': id,
  'X-User-Type': role === 'PATIENT' ? 'PATIENT' : 'STAFF',
  'X-User-Roles': role === 'PATIENT' ? '' : role,
});

describe.skipIf(!enabled)('Referral visit cancelled by the patient (e2e, real database)', { timeout: 15_000 }, () => {
  let app: INestApplication<App>;
  let seed: PrismaClient;
  const http = () => request(app.getHttpServer());
  beforeAll(async () => {
    seed = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.SEED_DATABASE_URL }) });
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    await app.listen(0);
  });
  afterAll(async () => {
    await app?.close();
    await seed?.$disconnect();
  });

  const department = async (tag: string) => {
    const dep = await seed.department.create({
      data: { kind: 'CLINICAL', nameAr: `قسم تجريبي ${tag}`, nameEn: `Synthetic Department ${tag}` },
    });
    const clinic = await seed.clinic.create({
      data: {
        departmentId: dep.id,
        nameAr: 'عيادة تجريبية',
        nameEn: `Synthetic Clinic ${tag}`,
        building: 'A',
        floor: '1',
        directionsAr: 'بيانات تجريبية',
        directionsEn: 'Synthetic directions',
      },
    });
    return { dep, clinic };
  };
  const staff = (role: 'DOCTOR' | 'RECEPTIONIST') =>
    seed.account.create({
      data: { type: 'STAFF', name: `Synthetic ${role}`, email: `${randomUUID()}@synthetic.test`, roles: [role], passwordHash: 'fake' },
    });
  const slot = (doctorId: string, clinicId: string, startsAt: Date) =>
    seed.slot.create({ data: { doctorId, clinicId, startsAt, endsAt: new Date(startsAt.getTime() + 900_000) } });

  /** A visit in department A where doctor A referred the patient to department B. */
  const fixture = async () => {
    const tag = randomUUID().slice(0, 8);
    const from = await department(`${tag}-from`);
    const to = await department(`${tag}-to`);
    const referringDoctor = await staff('DOCTOR');
    const receivingDoctor = await staff('DOCTOR');
    const receptionist = await staff('RECEPTIONIST');
    const patient = await seed.account.create({
      data: { type: 'PATIENT', name: 'Synthetic Patient', phone: phone(), phoneVerifiedAt: new Date(), passwordHash: 'fake' },
    });
    await seed.staffClinic.createMany({
      data: [
        { staffId: referringDoctor.id, clinicId: from.clinic.id },
        { staffId: receivingDoctor.id, clinicId: to.clinic.id },
        { staffId: receptionist.id, clinicId: to.clinic.id },
      ],
    });
    const visitSlot = await slot(referringDoctor.id, from.clinic.id, new Date(Date.now() - 3_600_000));
    const visit = await seed.appointment.create({
      data: { patientId: patient.id, slotId: visitSlot.id, status: 'IN_CONSULTATION' },
    });
    const referral = await seed.referral.create({
      data: { appointmentId: visit.id, patientId: patient.id, doctorId: referringDoctor.id, departmentId: to.dep.id, reason: 'Synthetic reason' },
    });
    const freeSlot = () => slot(receivingDoctor.id, to.clinic.id, new Date(Date.now() + 2 * 86_400_000 + Math.random() * 3_600_000));
    return {
      patient,
      referral,
      freeSlot,
      rec: as(receptionist.id, 'RECEPTIONIST'),
      doc: as(referringDoctor.id, 'DOCTOR'),
      pat: as(patient.id, 'PATIENT'),
    };
  };
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const bookReferral = async (f: Fixture) => {
    const s = await f.freeSlot();
    const res = await http().post(`/referrals/${f.referral.id}/book`).set(f.rec).send({ slotId: s.id }).expect(201);
    return res.body.id as string;
  };
  const toBook = async (f: Fixture) =>
    ((await http().get('/referrals').set(f.rec).expect(200)).body as { id: string; status: string }[]).find((r) => r.id === f.referral.id);

  it('shows "patient cancelled" to reception, who can book it again; the patient gets each inbox item', async () => {
    const f = await fixture();
    const first = await bookReferral(f);
    expect(await toBook(f)).toBeUndefined();

    await http().post(`/appointments/${first}/cancel`).set(f.pat).expect(200);
    expect((await toBook(f))?.status).toBe('PATIENT_CANCELLED');

    const second = await bookReferral(f);
    expect(await toBook(f)).toBeUndefined();
    const row = await seed.referral.findUniqueOrThrow({ where: { id: f.referral.id } });
    expect(row.bookedAppointmentId).toBe(second);

    const kinds = await seed.notification.findMany({ where: { patientId: f.patient.id }, select: { kind: true } });
    expect(kinds.map((n) => n.kind).toSorted()).toEqual(['APPOINTMENT_CANCELLED', 'BOOKING_CONFIRMED', 'BOOKING_CONFIRMED']);
  });

  it('lets the referring doctor cancel a referral the patient cancelled, and not one still booked', async () => {
    const f = await fixture();
    const visit = await bookReferral(f);
    await http().post(`/referrals/${f.referral.id}/cancel`).set(f.doc).expect(409);

    await http().post(`/appointments/${visit}/cancel`).set(f.pat).expect(200);
    const res = await http().post(`/referrals/${f.referral.id}/cancel`).set(f.doc).expect(200);
    expect(res.body.status).toBe('CANCELLED');
    expect(await toBook(f)).toBeUndefined();
  });
});
