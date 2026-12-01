import { ApiError } from '../../shared/api-error.js';
import type { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import type { PrismaService } from '../../shared/prisma.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { ScheduleService } from './schedule.service.js';

// 06:00 UTC on 24 Nov 2026 is 08:00 in Cairo (UTC+2 in winter).
const NOW = new Date('2026-11-24T06:00:00Z');
const CLINIC = 'c0000000-0000-4000-8000-000000000001';
const DOCTOR = 'e0000000-0000-4000-8000-000000000001';
const SLOT = 'a0000000-0000-4000-8000-000000000001';
const APPT = 'a0000000-0000-4000-8000-000000000002';

const receptionist: Caller = { id: 'b0000000-0000-4000-8000-000000000003', type: 'STAFF', roles: ['RECEPTIONIST'] };

function scheduleRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SLOT,
    clinicId: CLINIC,
    startsAt: new Date('2026-11-25T07:00:00Z'),
    endsAt: new Date('2026-11-25T07:15:00Z'),
    status: 'OPEN',
    statusReason: null,
    doctor: { id: DOCTOR, name: 'Dr. Test' },
    appointments: [],
    ...overrides,
  };
}

function setup() {
  const prisma = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    staffClinic: { findUnique: vi.fn().mockResolvedValue({ clinicId: CLINIC }), findFirst: vi.fn().mockResolvedValue({ staffId: DOCTOR }) },
    clinic: { findUnique: vi.fn().mockResolvedValue({ active: true, department: { active: true, kind: 'CLINICAL' } }) },
    slot: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn().mockResolvedValue(scheduleRow()),
      createManyAndReturn: vi.fn(({ data }: { data: unknown[] }) => Promise.resolve(data.map((_, i) => ({ id: `slot-${i}` })))),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    appointment: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ patientId: 'p1' }),
    },
    followUpRequest: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    referral: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    $executeRaw: vi.fn().mockResolvedValue(1),
    outboxEvent: { create: vi.fn().mockResolvedValue({}) },
    $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const notifications = { cancelled: vi.fn().mockResolvedValue(undefined) };
  const service = new ScheduleService(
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

const run = { doctorId: DOCTOR, days: ['2026-11-25', '2026-11-26'], startTime: '09:00', endTime: '10:00', slotMinutes: 15 };

describe('ScheduleService.create', () => {
  it('makes back-to-back slots on each day, in Cairo time', async () => {
    const { prisma, audit, service } = setup();

    await service.create(receptionist, CLINIC, run, NOW);

    const { data } = prisma.slot.createManyAndReturn.mock.calls[0][0] as { data: { startsAt: Date; endsAt: Date }[] };
    expect(data).toHaveLength(8);
    expect(data[0].startsAt.toISOString()).toBe('2026-11-25T07:00:00.000Z');
    expect(data[0].endsAt.toISOString()).toBe('2026-11-25T07:15:00.000Z');
    expect(data[4].startsAt.toISOString()).toBe('2026-11-26T07:00:00.000Z');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'slot.create', details: { doctorId: DOCTOR, created: 8, skipped: 0 } }),
      prisma,
    );
  });

  it("skips times that overlap the doctor's other slots, but not cancelled ones", async () => {
    const { prisma, service } = setup();
    prisma.slot.findMany.mockResolvedValueOnce([
      // Overlaps 09:00–09:15 and 09:15–09:30 on the 25th.
      { startsAt: new Date('2026-11-25T07:10:00Z'), endsAt: new Date('2026-11-25T07:20:00Z'), status: 'OPEN' },
      // A cancelled slot at 09:45 on the 26th doesn't block an overlap, but its exact start can't be reused.
      { startsAt: new Date('2026-11-26T07:45:00Z'), endsAt: new Date('2026-11-26T08:00:00Z'), status: 'CANCELLED' },
      { startsAt: new Date('2026-11-26T07:20:00Z'), endsAt: new Date('2026-11-26T07:25:00Z'), status: 'CANCELLED' },
    ]);

    const result = await service.create(receptionist, CLINIC, run, NOW);

    const { data } = prisma.slot.createManyAndReturn.mock.calls[0][0] as { data: unknown[] };
    expect(data).toHaveLength(5);
    expect(result.skipped).toBe(3);
  });

  it('skips times already in the past', async () => {
    const { prisma, service } = setup();
    // 07:20 UTC is 09:20 Cairo: 09:00 is past, 09:15 started already, 09:30 and 09:45 are still to come.
    await service.create(receptionist, CLINIC, { ...run, days: ['2026-11-24'] }, new Date('2026-11-24T07:20:00Z'));
    const { data } = prisma.slot.createManyAndReturn.mock.calls[0][0] as { data: unknown[] };
    expect(data).toHaveLength(2);
  });

  it('refuses an end time before the start, and more than 200 slots', async () => {
    const { service } = setup();
    expect((await apiError(service.create(receptionist, CLINIC, { ...run, endTime: '08:00' }, NOW))).code).toBe('VALIDATION_FAILED');
    const days = Array.from({ length: 14 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);
    const tooMany = { ...run, days, startTime: '00:00', endTime: '23:55', slotMinutes: 5 };
    expect((await apiError(service.create(receptionist, CLINIC, tooMany, NOW))).code).toBe('VALIDATION_FAILED');
  });

  it("refuses a doctor who isn't an active doctor of the clinic", async () => {
    const { prisma, service } = setup();
    prisma.staffClinic.findFirst.mockResolvedValue(null);
    const error = await apiError(service.create(receptionist, CLINIC, run, NOW));
    expect(error.code).toBe('VALIDATION_FAILED');
  });

  it("hides a clinic the receptionist doesn't work in, and audits it", async () => {
    const { prisma, audit, service } = setup();
    prisma.staffClinic.findUnique.mockResolvedValue(null);
    expect((await apiError(service.create(receptionist, CLINIC, run, NOW))).code).toBe('NOT_FOUND');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'slot.create', outcome: 'DENIED' }));
  });
});

describe('ScheduleService.block, unblock and cancel', () => {
  const live = { clinicId: CLINIC, endsAt: new Date('2026-11-25T07:15:00Z'), status: 'OPEN', appointments: [] };

  it('blocks a free slot with its reason', async () => {
    const { prisma, service } = setup();
    prisma.slot.findUnique.mockResolvedValue(live);

    await service.block(receptionist, SLOT, 'Doctor in surgery', NOW);

    expect(prisma.slot.updateMany).toHaveBeenCalledWith({
      where: { id: SLOT, status: 'OPEN', appointments: { none: { status: { not: 'CANCELLED' } } } },
      data: { status: 'BLOCKED', statusReason: 'Doctor in surgery' },
    });
  });

  it('refuses to block a booked slot: it must be cancelled so the patient is told', async () => {
    const { prisma, service } = setup();
    prisma.slot.findUnique.mockResolvedValue({ ...live, appointments: [{ id: APPT, status: 'BOOKED' }] });
    expect((await apiError(service.block(receptionist, SLOT, 'x', NOW))).code).toBe('INVALID_TRANSITION');
  });

  it('refuses to change a slot that is over', async () => {
    const { prisma, service } = setup();
    prisma.slot.findUnique.mockResolvedValue({ ...live, endsAt: new Date('2026-11-24T05:00:00Z') });
    expect((await apiError(service.block(receptionist, SLOT, 'x', NOW))).code).toBe('INVALID_TRANSITION');
  });

  it('opens a blocked slot again and clears the reason', async () => {
    const { prisma, service } = setup();
    prisma.slot.findUnique.mockResolvedValue({ ...live, status: 'BLOCKED' });
    await service.unblock(receptionist, SLOT, NOW);
    expect(prisma.slot.updateMany).toHaveBeenCalledWith({
      where: { id: SLOT, status: 'BLOCKED' },
      data: { status: 'OPEN', statusReason: null },
    });
  });

  it('cancels a booked slot and its appointment with the same reason, and frees a linked follow-up', async () => {
    const { prisma, audit, notifications, service } = setup();
    prisma.slot.findUnique.mockResolvedValue({ ...live, appointments: [{ id: APPT, status: 'BOOKED' }] });

    await service.cancel(receptionist, SLOT, 'Doctor is away', NOW);

    expect(notifications.cancelled).toHaveBeenCalledWith(prisma, APPT);
    expect(prisma.appointment.updateMany).toHaveBeenCalledWith({
      where: { id: APPT, status: 'BOOKED' },
      data: { status: 'CANCELLED', cancelledAt: NOW, cancelReason: 'Doctor is away' },
    });
    expect(prisma.followUpRequest.updateMany).toHaveBeenCalledWith({
      where: { bookedAppointmentId: APPT },
      data: { bookedAppointmentId: null },
    });
    expect(prisma.slot.updateMany).toHaveBeenCalledWith({
      where: { id: SLOT, status: 'OPEN' },
      data: { status: 'CANCELLED', statusReason: 'Doctor is away' },
    });
    const actions = audit.record.mock.calls.map(([entry]) => (entry as { action: string }).action);
    expect(actions).toEqual(['appointment.cancel', 'slot.cancel']);
  });

  it('refuses to cancel once the patient has checked in', async () => {
    const { prisma, service } = setup();
    prisma.slot.findUnique.mockResolvedValue({ ...live, appointments: [{ id: APPT, status: 'CHECKED_IN' }] });
    expect((await apiError(service.cancel(receptionist, SLOT, 'x', NOW))).code).toBe('INVALID_TRANSITION');
    expect(prisma.appointment.updateMany).not.toHaveBeenCalled();
  });
});

describe('ScheduleService.list', () => {
  it('shows a slot with the booking that holds it, and its reason', async () => {
    const { prisma, service } = setup();
    prisma.slot.findMany.mockResolvedValue([
      scheduleRow({ status: 'BLOCKED', statusReason: 'Meeting' }),
      scheduleRow({ id: 'other', appointments: [{ id: APPT, status: 'BOOKED', patient: { id: 'p', name: 'Patient' } }] }),
    ]);

    const [blocked, booked] = await service.list(receptionist, CLINIC, {}, NOW);

    expect(blocked).toMatchObject({ status: 'BLOCKED', reason: 'Meeting', appointment: null });
    expect(booked.appointment).toEqual({ id: APPT, status: 'BOOKED', patient: { id: 'p', name: 'Patient' } });
  });

  it('refuses a window longer than 31 days', async () => {
    const { service } = setup();
    expect((await apiError(service.list(receptionist, CLINIC, { from: '2026-11-01', to: '2026-12-15' }, NOW))).code).toBe('VALIDATION_FAILED');
  });
});
