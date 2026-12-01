import { Prisma } from '../../generated/prisma/client.js';
import { ApiError } from '../../shared/api-error.js';
import type { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import type { PrismaService } from '../../shared/prisma.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { AppointmentsService } from './appointments.service.js';

const NOW = new Date('2026-11-05T10:00:00Z');
const LATER = new Date('2026-11-06T10:00:00Z');
const SLOT = 'a0000000-0000-4000-8000-000000000001';
const APPT = 'a0000000-0000-4000-8000-000000000002';

const alice: Caller = { id: 'b0000000-0000-4000-8000-000000000001', type: 'PATIENT', roles: [] };
const bob: Caller = { id: 'b0000000-0000-4000-8000-000000000002', type: 'PATIENT', roles: [] };
const receptionist: Caller = {
  id: 'b0000000-0000-4000-8000-000000000003',
  type: 'STAFF',
  roles: ['RECEPTIONIST'],
};

const clinic = {
  id: 'c0000000-0000-4000-8000-000000000001',
  departmentId: 'd0000000-0000-4000-8000-000000000001',
  nameAr: 'عيادة ١',
  nameEn: 'Clinic 1',
  building: 'A',
  floor: '2',
  directionsAr: 'يمين المصعد',
  directionsEn: 'Right of the lift',
};

function appointmentRow(patientId: string) {
  return {
    id: APPT,
    status: 'BOOKED',
    patientId,
    bookedAt: NOW,
    checkedInAt: null,
    startedAt: null,
    completedAt: null,
    patient: { id: patientId, name: 'Test Patient' },
    slot: {
      startsAt: LATER,
      endsAt: new Date(LATER.getTime() + 15 * 60_000),
      doctorId: 'e0000000-0000-4000-8000-000000000001',
      clinicId: clinic.id,
      doctor: { id: 'e0000000-0000-4000-8000-000000000001', name: 'Dr. Test' },
      clinic,
    },
  };
}

function openSlot(holders: { id: string; patientId: string }[] = []) {
  return {
    status: 'OPEN',
    startsAt: LATER,
    doctorId: 'e0000000-0000-4000-8000-000000000001',
    clinic: { active: true, department: { active: true } },
    doctor: { active: true },
    appointments: holders,
  };
}

function setup() {
  const prisma = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    $executeRaw: vi.fn().mockResolvedValue(1),
    slot: { findUnique: vi.fn(), findFirst: vi.fn() },
    account: { findFirst: vi.fn() },
    followUpRequest: { findFirst: vi.fn().mockResolvedValue(null), updateMany: vi.fn() },
    appointment: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    staffClinic: { findUnique: vi.fn() },
    outboxEvent: { create: vi.fn().mockResolvedValue({}) },
    $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const notifications = {
    confirmed: vi.fn().mockResolvedValue(undefined),
    queueChanged: vi.fn().mockResolvedValue(undefined),
  };
  const service = new AppointmentsService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
    notifications as unknown as NotificationsService,
  );
  return { prisma, audit, notifications, service };
}

async function apiErrorCode(promise: Promise<unknown>): Promise<string> {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  return (error as ApiError).code;
}

describe('AppointmentsService.book', () => {
  it('books a free slot and audits it in the same transaction', async () => {
    const { prisma, audit, notifications, service } = setup();
    prisma.slot.findUnique.mockResolvedValue(openSlot());
    prisma.appointment.create.mockResolvedValue(appointmentRow(alice.id));

    const result = await service.book(alice, SLOT, NOW);

    expect(result.created).toBe(true);
    expect(result.appointment.id).toBe(APPT);
    expect(prisma.appointment.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { patientId: alice.id, slotId: SLOT } }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'appointment.book', outcome: 'SUCCESS' }),
      prisma,
    );
    expect(notifications.confirmed).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({ id: APPT }),
    );
  });

  it('returns the existing booking when the same patient retries', async () => {
    const { prisma, service } = setup();
    prisma.slot.findUnique.mockResolvedValue(openSlot([{ id: APPT, patientId: alice.id }]));
    prisma.appointment.findUniqueOrThrow.mockResolvedValue(appointmentRow(alice.id));

    const result = await service.book(alice, SLOT, NOW);

    expect(result.created).toBe(false);
    expect(prisma.appointment.create).not.toHaveBeenCalled();
  });

  it("refuses a slot someone else holds with SLOT_TAKEN, and audits it", async () => {
    const { prisma, audit, service } = setup();
    prisma.slot.findUnique.mockResolvedValue(openSlot([{ id: APPT, patientId: alice.id }]));

    expect(await apiErrorCode(service.book(bob, SLOT, NOW))).toBe('SLOT_TAKEN');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'FAILED', details: { reason: 'SLOT_TAKEN' } }),
    );
  });

  it('turns a lost race (unique violation) into SLOT_TAKEN', async () => {
    const { prisma, service } = setup();
    prisma.slot.findUnique.mockResolvedValue(openSlot());
    prisma.appointment.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    prisma.appointment.findFirst.mockResolvedValue({ id: APPT, patientId: alice.id });

    expect(await apiErrorCode(service.book(bob, SLOT, NOW))).toBe('SLOT_TAKEN');
  });

  it.each([
    ['blocked', { status: 'BLOCKED' }],
    ['in the past', { startsAt: new Date('2026-11-04T10:00:00Z') }],
    ['in an inactive clinic', { clinic: { active: false, department: { active: true } } }],
    ['in an active clinic of an inactive department', { clinic: { active: true, department: { active: false } } }],
    ['with an inactive doctor', { doctor: { active: false } }],
  ])('refuses a slot %s with SLOT_UNAVAILABLE', async (_name, change) => {
    const { prisma, service } = setup();
    prisma.slot.findUnique.mockResolvedValue({ ...openSlot(), ...change });

    expect(await apiErrorCode(service.book(alice, SLOT, NOW))).toBe('SLOT_UNAVAILABLE');
  });

  it("returns NOT_FOUND for a slot that doesn't exist", async () => {
    const { prisma, service } = setup();
    prisma.slot.findUnique.mockResolvedValue(null);

    expect(await apiErrorCode(service.book(alice, SLOT, NOW))).toBe('NOT_FOUND');
  });
});

describe('AppointmentsService.getOne', () => {
  it("shows a patient their own appointment", async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(appointmentRow(alice.id));

    expect((await service.getOne(alice, APPT)).id).toBe(APPT);
  });

  it("answers NOT_FOUND for another patient's appointment, and audits it", async () => {
    const { prisma, audit, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(appointmentRow(alice.id));

    expect(await apiErrorCode(service.getOne(bob, APPT))).toBe('NOT_FOUND');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'appointment.read', outcome: 'DENIED' }),
    );
  });

  it("only shows a receptionist their own clinics' appointments", async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(appointmentRow(alice.id));

    prisma.staffClinic.findUnique.mockResolvedValue({ clinicId: clinic.id });
    expect((await service.getOne(receptionist, APPT)).id).toBe(APPT);

    prisma.staffClinic.findUnique.mockResolvedValue(null);
    expect(await apiErrorCode(service.getOne(receptionist, APPT))).toBe('NOT_FOUND');
  });
});

describe('AppointmentsService.listClinicDay', () => {
  it("answers NOT_FOUND for a clinic the receptionist isn't assigned to", async () => {
    const { prisma, service } = setup();
    prisma.staffClinic.findUnique.mockResolvedValue(null);

    expect(await apiErrorCode(service.listClinicDay(receptionist, clinic.id))).toBe('NOT_FOUND');
    expect(prisma.appointment.findMany).not.toHaveBeenCalled();
  });

  it("queries the whole Cairo day, in UTC", async () => {
    const { prisma, service } = setup();
    prisma.staffClinic.findUnique.mockResolvedValue({ clinicId: clinic.id });
    prisma.appointment.findMany.mockResolvedValue([]);

    await service.listClinicDay(receptionist, clinic.id, '2026-11-05');

    expect(prisma.appointment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          slot: {
            clinicId: clinic.id,
            startsAt: {
              gte: new Date('2026-11-04T22:00:00Z'),
              lt: new Date('2026-11-05T22:00:00Z'),
            },
          },
        }),
      }),
    );
  });
});

describe('AppointmentsService.listDoctorDay', () => {
  const doctor: Caller = {
    id: 'e0000000-0000-4000-8000-000000000001',
    type: 'STAFF',
    roles: ['DOCTOR'],
  };

  it("lists only the calling doctor's appointments for the whole Cairo day, leaving out cancelled ones", async () => {
    const { prisma, service } = setup();
    prisma.appointment.findMany.mockResolvedValue([appointmentRow(alice.id)]);

    const day = await service.listDoctorDay(doctor, '2026-11-05');

    expect(day.map((a) => a.id)).toEqual([APPT]);
    expect(prisma.appointment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: { not: 'CANCELLED' },
          slot: {
            doctorId: doctor.id,
            startsAt: {
              gte: new Date('2026-11-04T22:00:00Z'),
              lt: new Date('2026-11-05T22:00:00Z'),
            },
          },
        },
      }),
    );
  });

  it('defaults to today in Cairo', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findMany.mockResolvedValue([]);

    // 23:30 UTC on 4 Nov is already 5 Nov in Cairo.
    await service.listDoctorDay(doctor, undefined, new Date('2026-11-04T23:30:00Z'));

    const where = prisma.appointment.findMany.mock.calls[0][0].where;
    expect(where.slot.startsAt.gte).toEqual(new Date('2026-11-04T22:00:00Z'));
  });
});

describe('AppointmentsService.book and follow-ups', () => {
  it("links the patient's pending follow-up with that doctor to the new booking", async () => {
    const { prisma, service } = setup();
    prisma.slot.findUnique.mockResolvedValue(openSlot());
    prisma.appointment.create.mockResolvedValue(appointmentRow(alice.id));
    prisma.followUpRequest.findFirst.mockResolvedValue({ id: 'f0000000-0000-4000-8000-000000000001' });

    await service.book(alice, SLOT, NOW);

    expect(prisma.followUpRequest.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          patientId: alice.id,
          doctorId: 'e0000000-0000-4000-8000-000000000001',
          bookedAppointmentId: null,
        }),
      }),
    );
    expect(prisma.followUpRequest.updateMany).toHaveBeenCalledWith({
      where: { id: 'f0000000-0000-4000-8000-000000000001', bookedAppointmentId: null },
      data: { bookedAppointmentId: APPT },
    });
  });
});

describe('AppointmentsService.bookWalkIn', () => {
  // 10:00 UTC is noon in Cairo; the slot started at 11:45 and ends at 12:15 Cairo time.
  const walkInSlot = (overrides: Record<string, unknown> = {}) => ({
    status: 'OPEN',
    startsAt: new Date('2026-11-05T09:45:00Z'),
    endsAt: new Date('2026-11-05T10:15:00Z'),
    doctorId: 'e0000000-0000-4000-8000-000000000001',
    clinic: { active: true, department: { active: true, kind: 'CLINICAL' } },
    doctor: { active: true, type: 'STAFF', roles: ['DOCTOR'] },
    appointments: [],
    ...overrides,
  });

  it('books a slot that has started but not ended, checked in at once, audited twice', async () => {
    const { prisma, audit, service } = setup();
    prisma.staffClinic.findUnique.mockResolvedValue({ clinicId: clinic.id });
    prisma.account.findFirst.mockResolvedValue({ id: alice.id });
    prisma.slot.findFirst.mockResolvedValue(walkInSlot());
    prisma.appointment.create.mockResolvedValue({ ...appointmentRow(alice.id), status: 'CHECKED_IN', checkedInAt: NOW });

    const result = await service.bookWalkIn(receptionist, clinic.id, { patientId: alice.id, slotId: SLOT }, NOW);

    expect(result.status).toBe('CHECKED_IN');
    expect(prisma.appointment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { patientId: alice.id, slotId: SLOT, status: 'CHECKED_IN', bookedAt: NOW, checkedInAt: NOW },
      }),
    );
    const actions = audit.record.mock.calls.map(([entry]) => (entry as { action: string }).action);
    expect(actions).toEqual(['appointment.book', 'appointment.check_in']);
  });

  it('refuses a slot on another day, or one that is over, with SLOT_UNAVAILABLE', async () => {
    const { prisma, service } = setup();
    prisma.staffClinic.findUnique.mockResolvedValue({ clinicId: clinic.id });
    prisma.account.findFirst.mockResolvedValue({ id: alice.id });

    prisma.slot.findFirst.mockResolvedValue(walkInSlot({ startsAt: LATER, endsAt: new Date(LATER.getTime() + 900_000) }));
    expect(await apiErrorCode(service.bookWalkIn(receptionist, clinic.id, { patientId: alice.id, slotId: SLOT }, NOW))).toBe('SLOT_UNAVAILABLE');

    prisma.slot.findFirst.mockResolvedValue(walkInSlot({ endsAt: new Date('2026-11-05T09:59:00Z') }));
    expect(await apiErrorCode(service.bookWalkIn(receptionist, clinic.id, { patientId: alice.id, slotId: SLOT }, NOW))).toBe('SLOT_UNAVAILABLE');
    expect(prisma.appointment.create).not.toHaveBeenCalled();
  });

  it('refuses a slot someone holds with SLOT_TAKEN', async () => {
    const { prisma, service } = setup();
    prisma.staffClinic.findUnique.mockResolvedValue({ clinicId: clinic.id });
    prisma.account.findFirst.mockResolvedValue({ id: alice.id });
    prisma.slot.findFirst.mockResolvedValue(walkInSlot({ appointments: [{ id: APPT }] }));

    expect(await apiErrorCode(service.bookWalkIn(receptionist, clinic.id, { patientId: alice.id, slotId: SLOT }, NOW))).toBe('SLOT_TAKEN');
  });

  it("hides a clinic the receptionist doesn't work in, and audits the attempt", async () => {
    const { prisma, audit, service } = setup();
    prisma.staffClinic.findUnique.mockResolvedValue(null);

    expect(await apiErrorCode(service.bookWalkIn(receptionist, clinic.id, { patientId: alice.id, slotId: SLOT }, NOW))).toBe('NOT_FOUND');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'appointment.walk_in', outcome: 'DENIED' }));
  });
});
