import { ApiError } from '../../shared/api-error.js';
import type { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import type { PrismaService } from '../../shared/prisma.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { ReferralsService, referralStatus } from './referrals.service.js';

const NOW = new Date('2026-11-30T10:00:00Z');
const LATER = new Date('2026-12-02T08:00:00Z');
const doctor: Caller = { id: 'd0000000-0000-4000-8000-000000000001', type: 'STAFF', roles: ['DOCTOR'] };
const receptionist: Caller = { id: 'r0000000-0000-4000-8000-000000000001', type: 'STAFF', roles: ['RECEPTIONIST'] };
const VISIT = 'a0000000-0000-4000-8000-000000000001';
const REFERRAL = 'f0000000-0000-4000-8000-000000000001';
const SLOT = 's0000000-0000-4000-8000-000000000001';
const CARDIO = 'dep-cardio';
const DERMA = 'dep-derma';

const referralRow = {
  id: REFERRAL,
  appointmentId: VISIT,
  reason: 'Irregular heartbeat on exam',
  cancelledAt: null,
  createdAt: NOW,
  patient: { id: 'p1', name: 'Mona Adel' },
  doctor: { id: doctor.id, name: 'Dr. Rania' },
  appointment: { slot: { clinic: { department: { nameEn: 'Internal Medicine', nameAr: 'الباطنة' } } } },
  department: { id: CARDIO, nameEn: 'Cardiology', nameAr: 'القلب' },
  bookedAppointment: null,
}

const createdAppointment = {
  id: 'new-appt',
  status: 'BOOKED',
  bookedAt: NOW,
  checkedInAt: null,
  startedAt: null,
  completedAt: null,
  cancelReason: null,
  noShowReason: null,
  patient: { id: 'p1', name: 'Mona Adel' },
  slot: {
    startsAt: LATER,
    endsAt: new Date(LATER.getTime() + 15 * 60_000),
    doctorId: 'd2',
    clinicId: 'cardio-1',
    doctor: { id: 'd2', name: 'Dr. Karim' },
    clinic: {
      id: 'cardio-1',
      departmentId: CARDIO,
      nameEn: 'Cardiology 1',
      nameAr: 'القلب ١',
      building: 'A',
      floor: '1',
      directionsEn: 'Left',
      directionsAr: 'يسار',
    },
  },
}

function setup() {
  const prisma = {
    appointment: {
      findUnique: vi.fn().mockResolvedValue({
        status: 'IN_CONSULTATION',
        patientId: 'p1',
        slot: { doctorId: doctor.id, clinicId: 'im-1', clinic: { departmentId: 'dep-im' } },
      }),
      create: vi.fn().mockResolvedValue(createdAppointment),
    },
    department: { findFirst: vi.fn().mockResolvedValue({ id: CARDIO }) },
    staffClinic: {
      findUnique: vi.fn().mockResolvedValue({ clinicId: 'x' }),
      findMany: vi.fn().mockResolvedValue([{ clinic: { departmentId: CARDIO } }]),
    },
    referral: {
      create: vi.fn().mockResolvedValue(referralRow),
      findMany: vi.fn().mockResolvedValue([referralRow]),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ ...referralRow, cancelledAt: NOW }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    slot: {
      findUnique: vi.fn().mockResolvedValue({
        clinicId: 'cardio-1',
        doctorId: 'd2',
        status: 'OPEN',
        startsAt: LATER,
        clinic: { active: true, departmentId: CARDIO, department: { active: true } },
        doctor: { active: true },
        appointments: [],
      }),
    },
    followUpRequest: { findFirst: vi.fn().mockResolvedValue(null), updateMany: vi.fn() },
    outboxEvent: { create: vi.fn().mockResolvedValue({}) },
    // linkFollowUp takes a per-patient/doctor advisory lock (KAN-40).
    $executeRaw: vi.fn().mockResolvedValue(1),
    $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const notifications = { confirmed: vi.fn().mockResolvedValue(undefined), cancelled: vi.fn().mockResolvedValue(undefined) };
  const service = new ReferralsService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
    notifications as unknown as NotificationsService,
  );
  return { prisma, audit, notifications, service };
}

async function apiError(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

describe('referralStatus (KAN-58)', () => {
  it('is worked out from the referral and its booked visit', () => {
    expect(referralStatus({ cancelledAt: null, bookedAppointment: null })).toBe('PENDING');
    expect(referralStatus({ cancelledAt: null, bookedAppointment: { status: 'BOOKED' } })).toBe('BOOKED');
    expect(referralStatus({ cancelledAt: null, bookedAppointment: { status: 'CHECKED_IN' } })).toBe('BOOKED');
    expect(referralStatus({ cancelledAt: null, bookedAppointment: { status: 'COMPLETED' } })).toBe('COMPLETED');
    expect(referralStatus({ cancelledAt: NOW, bookedAppointment: null })).toBe('CANCELLED');
    // Only the patient's own cancellation leaves the visit linked (staff cancels unlink it).
    expect(referralStatus({ cancelledAt: null, bookedAppointment: { status: 'CANCELLED' } })).toBe('PATIENT_CANCELLED');
  });
});

describe('ReferralsService.create', () => {
  it("refers the visit's patient to another clinical department, with the reason, audited", async () => {
    const { prisma, audit, service } = setup();
    const view = await service.create(doctor, VISIT, { departmentId: CARDIO, reason: 'Irregular heartbeat on exam' });

    expect(prisma.referral.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { appointmentId: VISIT, patientId: 'p1', doctorId: doctor.id, departmentId: CARDIO, reason: 'Irregular heartbeat on exam' },
      }),
    );
    expect(view).toMatchObject({ status: 'PENDING', reason: 'Irregular heartbeat on exam', toDepartment: { id: CARDIO } });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'referral.create', outcome: 'SUCCESS' }), prisma);
  });

  it("refuses the visit's own department, or an inactive or non-clinical one", async () => {
    const { prisma, service } = setup();
    prisma.department.findFirst.mockResolvedValueOnce({ id: 'dep-im' });
    expect((await apiError(service.create(doctor, VISIT, { departmentId: 'dep-im', reason: 'x' }))).code).toBe('VALIDATION_FAILED');
    prisma.department.findFirst.mockResolvedValueOnce(null);
    expect((await apiError(service.create(doctor, VISIT, { departmentId: 'lab', reason: 'x' }))).code).toBe('VALIDATION_FAILED');
    expect(prisma.referral.create).not.toHaveBeenCalled();
  });

  it('refuses before the patient is with the doctor', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue({ status: 'BOOKED', patientId: 'p1', slot: { doctorId: doctor.id, clinicId: 'im-1', clinic: { departmentId: 'dep-im' } } });
    expect((await apiError(service.create(doctor, VISIT, { departmentId: CARDIO, reason: 'x' }))).code).toBe('INVALID_TRANSITION');
  });

  it("hides another doctor's visit as not found, and audits it", async () => {
    const { prisma, audit, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue({ status: 'IN_CONSULTATION', patientId: 'p1', slot: { doctorId: 'other', clinicId: 'im-1', clinic: { departmentId: 'dep-im' } } });
    expect((await apiError(service.create(doctor, VISIT, { departmentId: CARDIO, reason: 'x' }))).code).toBe('NOT_FOUND');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'referral.create', outcome: 'DENIED' }));
  });
});

describe('ReferralsService for receptionists', () => {
  it("lists pending and patient-cancelled referrals to their departments without the reason", async () => {
    const { prisma, service } = setup();
    const list = await service.pendingForReceptionist(receptionist);
    expect(prisma.referral.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          departmentId: { in: [CARDIO] },
          cancelledAt: null,
          OR: [{ bookedAppointmentId: null }, { bookedAppointment: { status: 'CANCELLED' } }],
        },
      }),
    );
    expect(list[0].reason).toBeNull();
    expect(list[0].patient.name).toBe('Mona Adel');
  });

  it('books a free slot of the department for the patient and links the referral', async () => {
    const { prisma, notifications, service } = setup();
    prisma.referral.findUnique.mockResolvedValue({ patientId: 'p1', departmentId: CARDIO, cancelledAt: null, bookedAppointmentId: null, bookedAppointment: null });

    const appointment = await service.book(receptionist, REFERRAL, { slotId: SLOT }, NOW);

    expect(prisma.appointment.create).toHaveBeenCalledWith(expect.objectContaining({ data: { patientId: 'p1', slotId: SLOT } }));
    expect(prisma.referral.updateMany).toHaveBeenCalledWith({
      where: { id: REFERRAL, cancelledAt: null, bookedAppointmentId: null },
      data: { bookedAppointmentId: 'new-appt' },
    });
    expect(prisma.outboxEvent.create).toHaveBeenCalled();
    // The patient's inbox (KAN-38), in the same transaction.
    expect(notifications.confirmed).toHaveBeenCalledWith(prisma, expect.objectContaining({ id: 'new-appt' }));
    expect(appointment.id).toBe('new-appt');
  });

  it('rebooks a referral whose visit the patient cancelled, replacing the link', async () => {
    const { prisma, service } = setup();
    prisma.referral.findUnique.mockResolvedValue({
      patientId: 'p1', departmentId: CARDIO, cancelledAt: null, bookedAppointmentId: 'cancelled-appt', bookedAppointment: { status: 'CANCELLED' },
    });

    await service.book(receptionist, REFERRAL, { slotId: SLOT }, NOW);

    expect(prisma.referral.updateMany).toHaveBeenCalledWith({
      where: { id: REFERRAL, cancelledAt: null, bookedAppointmentId: 'cancelled-appt' },
      data: { bookedAppointmentId: 'new-appt' },
    });
  });

  it("refuses a slot in another department, and a referral to a department they don't work in", async () => {
    const { prisma, service } = setup();
    prisma.referral.findUnique.mockResolvedValue({ patientId: 'p1', departmentId: CARDIO, cancelledAt: null, bookedAppointmentId: null });
    prisma.slot.findUnique.mockResolvedValueOnce({
      clinicId: 'derma-1', doctorId: 'd3', status: 'OPEN', startsAt: LATER,
      clinic: { active: true, departmentId: DERMA, department: { active: true } }, doctor: { active: true }, appointments: [],
    });
    expect((await apiError(service.book(receptionist, REFERRAL, { slotId: SLOT }, NOW))).code).toBe('VALIDATION_FAILED');

    prisma.staffClinic.findMany.mockResolvedValue([{ clinic: { departmentId: DERMA } }]);
    expect((await apiError(service.book(receptionist, REFERRAL, { slotId: SLOT }, NOW))).code).toBe('NOT_FOUND');
    expect(prisma.appointment.create).not.toHaveBeenCalled();
  });

  it('refuses a referral that is already booked, and a taken slot', async () => {
    const { prisma, service } = setup();
    prisma.referral.findUnique.mockResolvedValue({ patientId: 'p1', departmentId: CARDIO, cancelledAt: null, bookedAppointmentId: 'x', bookedAppointment: { status: 'BOOKED' } });
    expect((await apiError(service.book(receptionist, REFERRAL, { slotId: SLOT }, NOW))).code).toBe('INVALID_TRANSITION');

    prisma.referral.findUnique.mockResolvedValue({ patientId: 'p1', departmentId: CARDIO, cancelledAt: null, bookedAppointmentId: null });
    prisma.slot.findUnique.mockResolvedValueOnce({
      clinicId: 'cardio-1', doctorId: 'd2', status: 'OPEN', startsAt: LATER,
      clinic: { active: true, departmentId: CARDIO, department: { active: true } }, doctor: { active: true }, appointments: [{ id: 'held' }],
    });
    expect((await apiError(service.book(receptionist, REFERRAL, { slotId: SLOT }, NOW))).code).toBe('SLOT_TAKEN');
  });
});

describe('ReferralsService.cancel', () => {
  it('lets the referring doctor cancel a pending or patient-cancelled referral', async () => {
    const { prisma, service } = setup();
    prisma.referral.findUnique.mockResolvedValue({ doctorId: doctor.id });
    const view = await service.cancel(doctor, REFERRAL, NOW);
    expect(prisma.referral.updateMany).toHaveBeenCalledWith({
      where: { id: REFERRAL, cancelledAt: null, OR: [{ bookedAppointmentId: null }, { bookedAppointment: { status: 'CANCELLED' } }] },
      data: { cancelledAt: NOW },
    });
    expect(view.status).toBe('CANCELLED');
  });

  it("refuses once it's booked, and hides another doctor's referral", async () => {
    const { prisma, service } = setup();
    prisma.referral.findUnique.mockResolvedValue({ doctorId: doctor.id });
    prisma.referral.updateMany.mockResolvedValue({ count: 0 });
    expect((await apiError(service.cancel(doctor, REFERRAL, NOW))).code).toBe('INVALID_TRANSITION');
    prisma.referral.findUnique.mockResolvedValue({ doctorId: 'someone-else' });
    expect((await apiError(service.cancel(doctor, REFERRAL, NOW))).code).toBe('NOT_FOUND');
  });
});
