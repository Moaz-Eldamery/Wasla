import { ApiError } from '../../shared/api-error.js';
import type { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import type { PrismaService } from '../../shared/prisma.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import { closestSlot, SeriesService } from './series.service.js';

// Monday 30 November 2026, 12:00 in Cairo.
const NOW = new Date('2026-11-30T10:00:00Z');
const receptionist: Caller = { id: 'r0000000-0000-4000-8000-000000000001', type: 'STAFF', roles: ['RECEPTIONIST'] };
const VISIT = 'v0000000-0000-4000-8000-000000000001';
const SERIES = 's0000000-0000-4000-8000-000000000001';
// The first visit was at 10:30 Cairo on 30 November.
const SOURCE_START = new Date('2026-11-30T08:30:00Z');

const at = (iso: string, id = iso) => ({ id, startsAt: new Date(iso) });

function setup() {
  const prisma = {
    appointment: {
      findUnique: vi.fn().mockResolvedValue({
        status: 'COMPLETED',
        patientId: 'p1',
        slot: { startsAt: SOURCE_START, doctorId: 'd1', clinicId: 'c1' },
      }),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn(({ data }: { data: { slotId: string } }) => Promise.resolve({ id: `appt-${data.slotId}` })),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    appointmentSeries: {
      create: vi.fn().mockResolvedValue({ id: SERIES }),
      findUnique: vi.fn().mockResolvedValue({ clinicId: 'c1', cancelledAt: null }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({
        id: SERIES, sourceAppointmentId: VISIT, everyWeeks: 2, visits: 3, clinicId: 'c1', createdAt: NOW, cancelledAt: null, cancelReason: null,
        doctor: { id: 'd1', name: 'Dr. Rania' }, appointments: [],
      }),
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue({}),
    },
    slot: { findMany: vi.fn() },
    staffClinic: { findUnique: vi.fn().mockResolvedValue({ clinicId: 'c1' }) },
    followUpRequest: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    referral: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    outboxEvent: { create: vi.fn().mockResolvedValue({}) },
    $executeRaw: vi.fn().mockResolvedValue(1),
    $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const notifications = { confirmed: vi.fn().mockResolvedValue(undefined), cancelled: vi.fn().mockResolvedValue(undefined) };
  const service = new SeriesService(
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

describe('closestSlot (KAN-60)', () => {
  it('takes the slot closest to the wanted time, the earlier one on a tie', () => {
    const target = new Date('2026-12-14T08:30:00Z');
    expect(closestSlot([at('2026-12-14T06:00:00Z'), at('2026-12-14T09:00:00Z'), at('2026-12-14T08:15:00Z')], target)?.startsAt)
      .toEqual(new Date('2026-12-14T08:15:00Z'));
    expect(closestSlot([at('2026-12-14T08:45:00Z', 'later'), at('2026-12-14T08:15:00Z', 'earlier')], target)?.id).toBe('earlier');
    expect(closestSlot([], target)).toBeUndefined();
  });
});

describe('SeriesService.book (KAN-60)', () => {
  it('books every N weeks at the free slot closest to the first visit\'s time, and skips days with none', async () => {
    const { prisma, audit, notifications, service } = setup();
    // 14 Dec: two free slots; 28 Dec: none; 11 Jan: one.
    prisma.slot.findMany
      .mockResolvedValueOnce([at('2026-12-14T06:00:00Z', 's-early'), at('2026-12-14T08:45:00Z', 's-close')])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([at('2027-01-11T12:00:00Z', 's-jan')]);

    const result = await service.book(receptionist, VISIT, { everyWeeks: 2, visits: 3 }, NOW);

    expect(prisma.appointmentSeries.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { sourceAppointmentId: VISIT, patientId: 'p1', doctorId: 'd1', clinicId: 'c1', everyWeeks: 2, visits: 3, createdById: receptionist.id } }),
    );
    const booked = prisma.appointment.create.mock.calls.map(([arg]) => (arg as { data: { slotId: string } }).data.slotId);
    expect(booked).toEqual(['s-close', 's-jan']);
    expect(prisma.appointment.create).toHaveBeenCalledWith(expect.objectContaining({ data: { patientId: 'p1', slotId: 's-close', seriesId: SERIES } }));
    expect(result.skipped).toEqual(['2026-12-28']);
    // One inbox item per visit booked (KAN-38).
    expect(notifications.confirmed).toHaveBeenCalledTimes(2);
    expect(notifications.confirmed).toHaveBeenCalledWith(prisma, expect.objectContaining({ patient: { id: 'p1' } }));
    // Only the doctor's free slots in the same clinic, on that Cairo day.
    expect(prisma.slot.findMany.mock.calls[0][0]).toMatchObject({
      where: { doctorId: 'd1', clinicId: 'c1', status: 'OPEN', startsAt: { gte: new Date('2026-12-13T22:00:00Z'), lt: new Date('2026-12-14T22:00:00Z') } },
    });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'series.book', details: { seriesId: SERIES, booked: 2, skipped: 1 } }), prisma);
  });

  it('books nothing when no day has a free slot', async () => {
    const { prisma, service } = setup();
    prisma.slot.findMany.mockResolvedValue([]);
    expect((await apiError(service.book(receptionist, VISIT, { everyWeeks: 1, visits: 2 }, NOW))).code).toBe('SLOT_UNAVAILABLE');
  });

  it('refuses a cancelled or missed visit, and hides another clinic\'s visit', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValueOnce({ status: 'NO_SHOW', patientId: 'p1', slot: { startsAt: SOURCE_START, doctorId: 'd1', clinicId: 'c1' } });
    expect((await apiError(service.book(receptionist, VISIT, { everyWeeks: 1, visits: 2 }, NOW))).code).toBe('INVALID_TRANSITION');
    prisma.staffClinic.findUnique.mockResolvedValue(null);
    expect((await apiError(service.book(receptionist, VISIT, { everyWeeks: 1, visits: 2 }, NOW))).code).toBe('NOT_FOUND');
    expect(prisma.appointmentSeries.create).not.toHaveBeenCalled();
  });
});

describe('SeriesService.cancel (KAN-60)', () => {
  it('cancels the upcoming booked visits with the reason, and frees what was linked to them', async () => {
    const { prisma, notifications, service } = setup();
    prisma.appointment.findMany.mockResolvedValue([
      { id: 'a2', patientId: 'p1' },
      { id: 'a3', patientId: 'p1' },
    ]);

    await service.cancel(receptionist, SERIES, { reason: 'Treatment finished early' }, NOW);

    expect(prisma.appointment.findMany).toHaveBeenCalledWith({
      where: { seriesId: SERIES, status: 'BOOKED', slot: { startsAt: { gt: NOW } } },
      select: { id: true, patientId: true },
    });
    expect(prisma.appointment.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['a2', 'a3'] }, status: 'BOOKED' },
      data: { status: 'CANCELLED', cancelledAt: NOW, cancelReason: 'Treatment finished early' },
    });
    expect(prisma.followUpRequest.updateMany).toHaveBeenCalledWith({ where: { bookedAppointmentId: { in: ['a2', 'a3'] } }, data: { bookedAppointmentId: null } });
    expect(prisma.outboxEvent.create).toHaveBeenCalledTimes(2);
    expect(notifications.cancelled.mock.calls.map(([, id]) => id)).toEqual(['a2', 'a3']);
    expect(prisma.appointmentSeries.update).toHaveBeenCalledWith({ where: { id: SERIES }, data: { cancelledAt: NOW, cancelReason: 'Treatment finished early' } });
  });

  it('refuses a series that is already cancelled', async () => {
    const { prisma, service } = setup();
    prisma.appointmentSeries.findUnique.mockResolvedValue({ clinicId: 'c1', cancelledAt: NOW });
    expect((await apiError(service.cancel(receptionist, SERIES, { reason: 'x' }, NOW))).code).toBe('INVALID_TRANSITION');
  });
});
