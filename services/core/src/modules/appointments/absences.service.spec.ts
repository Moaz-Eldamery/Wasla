import { ApiError } from '../../shared/api-error.js';
import type { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import type { PrismaService } from '../../shared/prisma.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { AbsencesService } from './absences.service.js';

// Monday 30 November 2026, 12:00 in Cairo.
const NOW = new Date('2026-11-30T10:00:00Z');
const receptionist: Caller = { id: 'r0000000-0000-4000-8000-000000000001', type: 'STAFF', roles: ['RECEPTIONIST'] };
const DOCTOR = 'd0000000-0000-4000-8000-000000000001';
const OTHER = 'd0000000-0000-4000-8000-000000000002';
const CLINIC = 'c0000000-0000-4000-8000-000000000001';
const APPT = 'a0000000-0000-4000-8000-000000000001';
const SLOT = 's0000000-0000-4000-8000-000000000009';

const clinicRow = { id: CLINIC, departmentId: 'dep', nameEn: 'Cardiology 1', nameAr: 'القلب ١', building: 'A', floor: '1', directionsEn: 'Left', directionsAr: 'يسار' };
const absenceRow = {
  id: 'abs-1',
  fromDay: new Date('2026-12-02T00:00:00Z'),
  toDay: new Date('2026-12-04T00:00:00Z'),
  reason: 'Conference abroad',
  createdAt: NOW,
  doctor: { id: DOCTOR, name: 'Dr. Rania' },
};
const bookingRow = {
  id: APPT, status: 'BOOKED', patientId: 'p1', bookedAt: NOW, checkedInAt: null, startedAt: null, completedAt: null,
  cancelReason: null, noShowReason: null, rescheduledAt: null, rescheduleReason: null,
  patient: { id: 'p1', name: 'Mona Adel' },
  slot: { startsAt: new Date('2026-12-03T08:30:00Z'), endsAt: new Date('2026-12-03T08:45:00Z'), doctorId: DOCTOR, clinicId: CLINIC, doctor: { id: DOCTOR, name: 'Dr. Rania' }, clinic: clinicRow },
};
const suggestion = (id: string, iso: string, doctorId: string) => ({ id, startsAt: new Date(iso), doctor: { id: doctorId, name: doctorId === DOCTOR ? 'Dr. Rania' : 'Dr. Karim' }, clinic: clinicRow });

function setup() {
  const prisma = {
    staffClinic: {
      findUnique: vi.fn().mockResolvedValue({ clinicId: CLINIC }),
      findFirst: vi.fn().mockResolvedValue({ staffId: DOCTOR }),
      findMany: vi.fn().mockResolvedValue([{ staffId: DOCTOR, clinicId: CLINIC }]),
    },
    clinic: { findUnique: vi.fn().mockResolvedValue({ departmentId: 'dep' }) },
    doctorAbsence: {
      create: vi.fn().mockResolvedValue(absenceRow),
      findMany: vi.fn().mockResolvedValue([absenceRow]),
      findFirst: vi.fn().mockResolvedValue({ id: 'abs-1', reason: 'Conference abroad' }),
    },
    slot: {
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 4 }),
      findUnique: vi.fn().mockResolvedValue({
        clinicId: CLINIC, doctorId: OTHER, status: 'OPEN', startsAt: new Date('2026-12-03T09:00:00Z'),
        clinic: { active: true, departmentId: 'dep', department: { active: true } }, doctor: { active: true }, appointments: [],
      }),
    },
    appointment: {
      findMany: vi.fn().mockResolvedValue([bookingRow]),
      findUnique: vi.fn().mockResolvedValue({
        status: 'BOOKED', slotId: 'old-slot',
        slot: { clinicId: CLINIC, doctorId: DOCTOR, startsAt: new Date('2026-12-03T08:30:00Z'), clinic: { departmentId: 'dep' } },
      }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ ...bookingRow, rescheduledAt: NOW, rescheduleReason: 'Conference abroad' }),
    },
    followUpRequest: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    outboxEvent: { create: vi.fn().mockResolvedValue({}) },
    $executeRaw: vi.fn().mockResolvedValue(1),
    $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const notifications = { confirmed: vi.fn().mockResolvedValue(undefined), cancelled: vi.fn().mockResolvedValue(undefined) };
  const service = new AbsencesService(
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

const away = { doctorId: DOCTOR, from: '2026-12-02', to: '2026-12-04', reason: 'Conference abroad' };

describe('AbsencesService.markAway (KAN-54)', () => {
  it("records the absence and blocks the doctor's free future slots in those days, in every clinic", async () => {
    const { prisma, audit, service } = setup();
    prisma.slot.findMany.mockResolvedValueOnce([{ clinicId: CLINIC }, { clinicId: 'other-clinic' }]);

    const result = await service.markAway(receptionist, CLINIC, away, NOW);

    expect(prisma.doctorAbsence.create).toHaveBeenCalledWith(expect.objectContaining({
      data: { doctorId: DOCTOR, fromDay: new Date('2026-12-02T00:00:00Z'), toDay: new Date('2026-12-04T00:00:00Z'), reason: 'Conference abroad', recordedById: receptionist.id },
    }));
    expect(prisma.slot.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ doctorId: DOCTOR, status: 'OPEN', startsAt: { gte: new Date('2026-12-01T22:00:00Z'), lt: new Date('2026-12-04T22:00:00Z') } }),
      data: { status: 'BLOCKED', statusReason: 'Conference abroad' },
    });
    expect(prisma.outboxEvent.create).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ blocked: 4, absence: { from: '2026-12-02', to: '2026-12-04' } });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'absence.create', outcome: 'SUCCESS' }), prisma);
  });

  it('refuses past days, a backwards or too long range, and a doctor not of the clinic', async () => {
    const { prisma, service } = setup();
    expect((await apiError(service.markAway(receptionist, CLINIC, { ...away, from: '2026-11-29' }, NOW))).code).toBe('VALIDATION_FAILED');
    expect((await apiError(service.markAway(receptionist, CLINIC, { ...away, to: '2026-12-01' }, NOW))).code).toBe('VALIDATION_FAILED');
    expect((await apiError(service.markAway(receptionist, CLINIC, { ...away, to: '2027-02-15' }, NOW))).code).toBe('VALIDATION_FAILED');
    prisma.staffClinic.findFirst.mockResolvedValue(null);
    expect((await apiError(service.markAway(receptionist, CLINIC, away, NOW))).code).toBe('VALIDATION_FAILED');
    expect(prisma.doctorAbsence.create).not.toHaveBeenCalled();
  });

  it("hides a clinic the receptionist doesn't work in", async () => {
    const { prisma, service } = setup();
    prisma.staffClinic.findUnique.mockResolvedValue(null);
    expect((await apiError(service.markAway(receptionist, CLINIC, away, NOW))).code).toBe('NOT_FOUND');
  });
});

describe('AbsencesService.forClinic (KAN-54)', () => {
  it('lists bookings to move, with other doctors closest to the time first, then the same doctor once back', async () => {
    const { prisma, service } = setup();
    prisma.slot.findMany
      .mockResolvedValueOnce([
        suggestion('far', '2026-12-05T12:00:00Z', OTHER),
        suggestion('close', '2026-12-03T09:00:00Z', OTHER),
      ])
      .mockResolvedValueOnce([suggestion('back', '2026-12-07T08:30:00Z', DOCTOR)]);

    const view = await service.forClinic(receptionist, CLINIC, NOW);

    expect(view.absences).toHaveLength(1);
    expect(view.toMove).toHaveLength(1);
    expect(view.toMove[0]).toMatchObject({ absenceId: 'abs-1', reason: 'Conference abroad', appointment: { id: APPT } });
    expect(view.toMove[0].suggestions.map((s) => [s.slotId, s.kind])).toEqual([
      ['close', 'OTHER_DOCTOR'],
      ['far', 'OTHER_DOCTOR'],
      ['back', 'SAME_DOCTOR_LATER'],
    ]);
    // The same doctor is looked for from the day after the absence ends.
    expect(prisma.slot.findMany.mock.calls[1][0]).toMatchObject({ where: { doctorId: DOCTOR, startsAt: { gte: new Date('2026-12-04T22:00:00Z') } } });
  });
});

describe('AbsencesService.reassign (KAN-54)', () => {
  it('moves the booking to the chosen slot with the absence reason, and unlinks a follow-up when the doctor changes', async () => {
    const { prisma, audit, notifications, service } = setup();
    const moved = await service.reassign(receptionist, APPT, { slotId: SLOT }, NOW);

    expect(prisma.appointment.updateMany).toHaveBeenCalledWith({
      where: { id: APPT, status: 'BOOKED', slotId: 'old-slot' },
      data: { slotId: SLOT, rescheduledAt: NOW, rescheduleReason: 'Conference abroad' },
    });
    expect(prisma.followUpRequest.updateMany).toHaveBeenCalledWith({ where: { bookedAppointmentId: APPT }, data: { bookedAppointmentId: null } });
    expect(moved.rescheduleReason).toBe('Conference abroad');
    // The patient's inbox (KAN-38), in the same transaction as the move.
    expect(notifications.confirmed).toHaveBeenCalledWith(prisma, expect.objectContaining({ id: APPT }));
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'appointment.reassign', outcome: 'SUCCESS' }), prisma);
  });

  it("refuses when the doctor isn't away that day, and a slot of another department", async () => {
    const { prisma, service } = setup();
    prisma.doctorAbsence.findFirst.mockResolvedValueOnce(null);
    expect((await apiError(service.reassign(receptionist, APPT, { slotId: SLOT }, NOW))).code).toBe('INVALID_TRANSITION');

    prisma.slot.findUnique.mockResolvedValueOnce({
      clinicId: CLINIC, doctorId: OTHER, status: 'OPEN', startsAt: new Date('2026-12-03T09:00:00Z'),
      clinic: { active: true, departmentId: 'other-dep', department: { active: true } }, doctor: { active: true }, appointments: [],
    });
    expect((await apiError(service.reassign(receptionist, APPT, { slotId: SLOT }, NOW))).code).toBe('VALIDATION_FAILED');
    expect(prisma.appointment.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a taken slot and a visit already checked in', async () => {
    const { prisma, service } = setup();
    prisma.slot.findUnique.mockResolvedValueOnce({
      clinicId: CLINIC, doctorId: OTHER, status: 'OPEN', startsAt: new Date('2026-12-03T09:00:00Z'),
      clinic: { active: true, departmentId: 'dep', department: { active: true } }, doctor: { active: true }, appointments: [{ id: 'x' }],
    });
    expect((await apiError(service.reassign(receptionist, APPT, { slotId: SLOT }, NOW))).code).toBe('SLOT_TAKEN');
    prisma.appointment.findUnique.mockResolvedValueOnce({
      status: 'CHECKED_IN', slotId: 'old-slot',
      slot: { clinicId: CLINIC, doctorId: DOCTOR, startsAt: new Date('2026-12-03T08:30:00Z'), clinic: { departmentId: 'dep' } },
    });
    expect((await apiError(service.reassign(receptionist, APPT, { slotId: SLOT }, NOW))).code).toBe('INVALID_TRANSITION');
  });
});
