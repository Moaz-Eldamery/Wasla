import type { AiClientService } from '../../shared/ai-client.service.js';
import { ApiError } from '../../shared/api-error.js';
import type { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import type { PrismaService } from '../../shared/prisma.service.js';
import type { AppointmentsService } from '../appointments/appointments.service.js';
import { QueueService } from './queue.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';

// 12:00 in Cairo on 5 November 2026.
const NOW = new Date('2026-11-05T10:00:00Z');
const TODAY_9AM = new Date('2026-11-05T07:00:00Z');
const TOMORROW = new Date('2026-11-06T07:00:00Z');
const APPT = 'a0000000-0000-4000-8000-000000000001';
const SLOT = 'a0000000-0000-4000-8000-000000000002';
const CLINIC = 'c0000000-0000-4000-8000-000000000001';

const alice: Caller = { id: 'b0000000-0000-4000-8000-000000000001', type: 'PATIENT', roles: [] };
const bob: Caller = { id: 'b0000000-0000-4000-8000-000000000002', type: 'PATIENT', roles: [] };
const receptionist: Caller = {
  id: 'b0000000-0000-4000-8000-000000000003',
  type: 'STAFF',
  roles: ['RECEPTIONIST'],
};
const doctor: Caller = {
  id: 'b0000000-0000-4000-8000-000000000004',
  type: 'STAFF',
  roles: ['DOCTOR'],
};
const otherDoctor: Caller = {
  id: 'b0000000-0000-4000-8000-000000000005',
  type: 'STAFF',
  roles: ['DOCTOR'],
};

const VIEW = { id: APPT, status: 'CHECKED_IN' };

function setup() {
  const prisma = {
    appointment: {
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ slot: { clinicId: CLINIC, doctorId: doctor.id } }),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    staffClinic: { findUnique: vi.fn().mockResolvedValue({ clinicId: CLINIC }) },
    followUpRequest: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    referral: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    $executeRaw: vi.fn().mockResolvedValue(1),
    outboxEvent: { create: vi.fn().mockResolvedValue({}) },
    $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const appointments = { view: vi.fn().mockResolvedValue(VIEW) };
  // No model has passed its gate unless a test says otherwise.
  const ai = { post: vi.fn().mockResolvedValue({ status: 'NO_MODEL' }) };
  const service = new QueueService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
    appointments as unknown as AppointmentsService,
    ai as unknown as AiClientService,
    { queueChanged: vi.fn() } as unknown as NotificationsService,
  );
  return { prisma, audit, appointments, ai, service };
}

async function apiError(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

describe('QueueService.checkIn', () => {
  const booked = (startsAt = TODAY_9AM) => ({
    status: 'BOOKED',
    slotId: SLOT,
    slot: { clinicId: CLINIC, startsAt },
  });

  it('checks a booked patient in on the day, and audits it in the same transaction', async () => {
    const { prisma, audit, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(booked());

    expect(await service.checkIn(receptionist, APPT, NOW)).toBe(VIEW);
    expect(prisma.appointment.updateMany).toHaveBeenCalledWith({
      where: { id: APPT, status: 'BOOKED', slotId: SLOT },
      data: { checkedInAt: NOW, status: 'CHECKED_IN' },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'appointment.check_in', outcome: 'SUCCESS' }),
      prisma,
    );
    // Open screens hear about it (KAN-27), from the same transaction.
    expect(prisma.outboxEvent.create).toHaveBeenCalledWith({
      data: { type: 'appointment.changed', payload: { appointmentId: APPT } },
    });
  });

  it('still checks in a patient who arrives after their slot ended that day', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(booked(new Date('2026-11-05T06:00:00Z')));
    await expect(service.checkIn(receptionist, APPT, NOW)).resolves.toBe(VIEW);
  });

  it('refuses another day', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(booked(TOMORROW));
    expect((await apiError(service.checkIn(receptionist, APPT, NOW))).code).toBe(
      'INVALID_TRANSITION',
    );
    expect(prisma.appointment.updateMany).not.toHaveBeenCalled();
  });

  it('refuses an appointment that is not booked', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue({ ...booked(), status: 'CHECKED_IN' });
    expect((await apiError(service.checkIn(receptionist, APPT, NOW))).code).toBe(
      'INVALID_TRANSITION',
    );
  });

  it('lets only one of two simultaneous check-ins through', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(booked());
    prisma.appointment.updateMany.mockResolvedValue({ count: 0 });
    expect((await apiError(service.checkIn(receptionist, APPT, NOW))).code).toBe(
      'INVALID_TRANSITION',
    );
  });

  it("answers 'not found' to a receptionist of another clinic, and audits it", async () => {
    const { prisma, audit, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(booked());
    prisma.staffClinic.findUnique.mockResolvedValue(null);

    expect((await apiError(service.checkIn(receptionist, APPT, NOW))).code).toBe('NOT_FOUND');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'appointment.check_in', outcome: 'DENIED' }),
    );
    expect(prisma.appointment.updateMany).not.toHaveBeenCalled();
  });
});

describe('QueueService.callNext', () => {
  it("calls the earliest patient in the doctor's own line in this clinic", async () => {
    const { prisma, audit, service } = setup();
    prisma.appointment.findFirst
      .mockResolvedValueOnce(null) // nobody in consultation
      .mockResolvedValueOnce({ id: APPT });

    expect(await service.callNext(doctor, CLINIC, NOW)).toBe(VIEW);
    expect(prisma.$executeRaw).toHaveBeenCalled();
    expect(prisma.appointment.findFirst).toHaveBeenLastCalledWith({
      where: { status: 'CHECKED_IN', slot: { clinicId: CLINIC, doctorId: doctor.id } },
      orderBy: [
        { movedUpAt: { sort: 'desc', nulls: 'last' } },
        { checkedInAt: 'asc' },
        { id: 'asc' },
      ],
      select: { id: true },
    });
    expect(prisma.appointment.updateMany).toHaveBeenCalledWith({
      where: { id: APPT, status: 'CHECKED_IN' },
      data: { startedAt: NOW, status: 'IN_CONSULTATION' },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'appointment.call_in', outcome: 'SUCCESS' }),
      prisma,
    );
  });

  it('refuses while the doctor is still with a patient', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findFirst.mockResolvedValueOnce({ id: APPT });
    expect((await apiError(service.callNext(doctor, CLINIC, NOW))).code).toBe(
      'ALREADY_IN_CONSULTATION',
    );
    expect(prisma.appointment.updateMany).not.toHaveBeenCalled();
  });

  it('says QUEUE_EMPTY when nobody is waiting', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findFirst.mockResolvedValue(null);
    expect((await apiError(service.callNext(doctor, CLINIC, NOW))).code).toBe('QUEUE_EMPTY');
  });

  it("answers 'not found' for a clinic the doctor isn't assigned to", async () => {
    const { prisma, audit, service } = setup();
    prisma.staffClinic.findUnique.mockResolvedValue(null);
    expect((await apiError(service.callNext(doctor, CLINIC, NOW))).code).toBe('NOT_FOUND');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'queue.call_next', outcome: 'DENIED' }),
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('QueueService.complete', () => {
  const visit = (status: string) => ({ status, slot: { doctorId: doctor.id } });

  it("completes the doctor's own visit in consultation", async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(visit('IN_CONSULTATION'));

    expect(await service.complete(doctor, APPT, NOW)).toBe(VIEW);
    expect(prisma.appointment.updateMany).toHaveBeenCalledWith({
      where: { id: APPT, status: 'IN_CONSULTATION' },
      data: { completedAt: NOW, status: 'COMPLETED' },
    });
  });

  it("can't complete a visit that hasn't started", async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(visit('CHECKED_IN'));
    expect((await apiError(service.complete(doctor, APPT, NOW))).code).toBe('INVALID_TRANSITION');
    expect(prisma.appointment.updateMany).not.toHaveBeenCalled();
  });

  it("answers 'not found' to another doctor, and audits it", async () => {
    const { prisma, audit, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(visit('IN_CONSULTATION'));
    expect((await apiError(service.complete(otherDoctor, APPT, NOW))).code).toBe('NOT_FOUND');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'appointment.complete', outcome: 'DENIED' }),
    );
  });
});

describe('QueueService.getPosition', () => {
  const mine = (status: string) => ({
    id: APPT,
    status,
    patientId: alice.id,
    checkedInAt: status === 'BOOKED' ? null : TODAY_9AM,
    movedUpAt: null as Date | null,
    slot: { clinicId: CLINIC, doctorId: doctor.id },
  });

  it("counts who checked in earlier in the same doctor's line", async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(mine('CHECKED_IN'));
    prisma.appointment.count.mockResolvedValue(2);
    prisma.appointment.findMany.mockResolvedValue([]);

    expect(await service.getPosition(alice, APPT, NOW)).toEqual({
      appointmentId: APPT,
      status: 'CHECKED_IN',
      peopleAhead: 2,
      // Too little history: 15 minutes a visit.
      estimatedWaitMinutes: 30,
      estimateSource: 'SIMPLE',
    });
    expect(prisma.appointment.count).toHaveBeenCalledWith({
      where: {
        status: 'CHECKED_IN',
        slot: { clinicId: CLINIC, doctorId: doctor.id },
        OR: [
          // Anyone moved to the front, then whoever checked in earlier.
          { movedUpAt: { not: null } },
          { movedUpAt: null, checkedInAt: { lt: TODAY_9AM } },
          { movedUpAt: null, checkedInAt: TODAY_9AM, id: { lt: APPT } },
        ],
      },
    });
  });

  it('puts a patient who was moved up behind only those moved up after them', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue({ ...mine('CHECKED_IN'), movedUpAt: NOW });
    prisma.appointment.count.mockResolvedValue(0);
    prisma.appointment.findMany.mockResolvedValue([]);

    expect((await service.getPosition(alice, APPT, NOW)).peopleAhead).toBe(0);
    expect(prisma.appointment.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        OR: [
          { movedUpAt: { gt: NOW } },
          { movedUpAt: NOW, checkedInAt: { lt: TODAY_9AM } },
          { movedUpAt: NOW, checkedInAt: TODAY_9AM, id: { lt: APPT } },
        ],
      }),
    });
  });

  it('gives no count unless the patient is checked in', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(mine('BOOKED'));
    const position = await service.getPosition(alice, APPT);
    expect(position.peopleAhead).toBeNull();
    expect(position.estimatedWaitMinutes).toBeNull();
    expect(prisma.appointment.count).not.toHaveBeenCalled();
  });

  it("answers 'not found' for someone else's appointment", async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(mine('CHECKED_IN'));
    expect((await apiError(service.getPosition(bob, APPT))).code).toBe('NOT_FOUND');
  });

  describe('learned estimate (KAN-47)', () => {
    const checkedIn = (ahead: number) => {
      const ctx = setup();
      ctx.prisma.appointment.findUnique.mockResolvedValue(mine('CHECKED_IN'));
      ctx.prisma.appointment.count.mockResolvedValue(ahead);
      ctx.prisma.appointment.findMany.mockResolvedValue([]);
      // The doctor called someone in 6 minutes ago.
      ctx.prisma.appointment.findFirst.mockResolvedValue({
        startedAt: new Date(NOW.getTime() - 6 * 60_000),
      });
      return ctx;
    };

    it('uses the model when one passed its gate, sending queue facts only', async () => {
      const { ai, service } = checkedIn(2);
      ai.post.mockResolvedValue({ status: 'ESTIMATED', estimatedWaitMinutes: 37, modelVersion: 3 });

      const position = await service.getPosition(alice, APPT, NOW);

      expect(position).toMatchObject({ estimatedWaitMinutes: 37, estimateSource: 'LEARNED' });
      const [path, body, , timeout] = ai.post.mock.calls[0];
      expect(path).toBe('/internal/queue/wait-estimate');
      expect(body).toEqual({
        peopleAhead: 2,
        doctorAverageVisitMinutes: 15,
        doctorInConsultation: true,
        minutesIntoCurrentVisit: 6,
        cairoHour: 12,
      });
      expect(timeout).toBe(800);
    });

    it('keeps the simple estimate when no model passed, or the AI is down or slow', async () => {
      const noModel = checkedIn(2);
      expect(await noModel.service.getPosition(alice, APPT, NOW)).toMatchObject({
        estimatedWaitMinutes: 30,
        estimateSource: 'SIMPLE',
      });

      const down = checkedIn(2);
      down.ai.post.mockRejectedValue(new ApiError(503, 'AI_UNAVAILABLE', 'timeout'));
      expect(await down.service.getPosition(alice, APPT, NOW)).toMatchObject({
        estimatedWaitMinutes: 30,
        estimateSource: 'SIMPLE',
      });
    });

    it('does not ask the model when the patient is next', async () => {
      const { ai, service } = checkedIn(0);

      expect((await service.getPosition(alice, APPT, NOW)).estimatedWaitMinutes).toBe(0);
      expect(ai.post).not.toHaveBeenCalled();
    });
  });
});

describe('QueueService.averageVisitMinutes', () => {
  const visit = (minutes: number) => ({
    startedAt: new Date(NOW.getTime() - 60 * 60_000),
    completedAt: new Date(NOW.getTime() - 60 * 60_000 + minutes * 60_000),
  });

  it("averages the doctor's visits of the last 30 days, rounded up", async () => {
    const { prisma, service } = setup();
    prisma.appointment.findMany.mockResolvedValue([visit(10), visit(12), visit(11), visit(9), visit(12)]);

    expect(await service.averageVisitMinutes(doctor.id, NOW)).toBe(11);
    expect(prisma.appointment.findMany).toHaveBeenCalledWith({
      where: {
        status: 'COMPLETED',
        slot: { doctorId: doctor.id },
        startedAt: { not: null },
        completedAt: { gte: new Date('2026-10-06T10:00:00Z'), lte: NOW },
      },
      select: { startedAt: true, completedAt: true },
    });
  });

  it('uses 15 minutes while the doctor has fewer than 5 visits', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findMany.mockResolvedValue([visit(40), visit(40), visit(40), visit(40)]);
    expect(await service.averageVisitMinutes(doctor.id, NOW)).toBe(15);
  });
});

describe('QueueService.markNoShow', () => {
  const waiting = (status = 'CHECKED_IN') => ({ status, slot: { clinicId: CLINIC } });

  it('marks a checked-in patient as a no-show with the reason, and frees their follow-up', async () => {
    const { prisma, audit, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(waiting());

    expect(await service.markNoShow(receptionist, APPT, 'Did not answer when called')).toBe(VIEW);
    expect(prisma.appointment.updateMany).toHaveBeenCalledWith({
      where: { id: APPT, status: 'CHECKED_IN' },
      data: { noShowReason: 'Did not answer when called', status: 'NO_SHOW' },
    });
    expect(prisma.followUpRequest.updateMany).toHaveBeenCalledWith({
      where: { bookedAppointmentId: APPT },
      data: { bookedAppointmentId: null },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'appointment.no_show', outcome: 'SUCCESS' }),
      prisma,
    );
  });

  it('refuses a patient who is not waiting', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(waiting('IN_CONSULTATION'));
    expect((await apiError(service.markNoShow(receptionist, APPT, 'x'))).code).toBe(
      'INVALID_TRANSITION',
    );
    expect(prisma.appointment.updateMany).not.toHaveBeenCalled();
  });

  it("answers 'not found' to a receptionist of another clinic, and audits it", async () => {
    const { prisma, audit, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(waiting());
    prisma.staffClinic.findUnique.mockResolvedValue(null);
    expect((await apiError(service.markNoShow(receptionist, APPT, 'x'))).code).toBe('NOT_FOUND');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'appointment.no_show', outcome: 'DENIED' }),
    );
  });
});

describe('QueueService.moveToFront', () => {
  const waiting = (status = 'CHECKED_IN') => ({ status, slot: { clinicId: CLINIC } });

  it('moves a waiting patient to the front with the reason, and audits it', async () => {
    const { prisma, audit, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(waiting());

    expect(await service.moveToFront(receptionist, APPT, 'Elderly, feeling faint', NOW)).toBe(VIEW);
    expect(prisma.appointment.updateMany).toHaveBeenCalledWith({
      where: { id: APPT, status: 'CHECKED_IN' },
      data: { movedUpAt: NOW, moveUpReason: 'Elderly, feeling faint' },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'queue.move_up',
        outcome: 'SUCCESS',
        details: { reason: 'Elderly, feeling faint' },
      }),
      prisma,
    );
  });

  it('refuses a patient who is not waiting', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(waiting('IN_CONSULTATION'));
    expect((await apiError(service.moveToFront(receptionist, APPT, 'x', NOW))).code).toBe(
      'INVALID_TRANSITION',
    );
    expect(prisma.appointment.updateMany).not.toHaveBeenCalled();
  });

  it('refuses when the doctor called the patient in meanwhile', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(waiting());
    prisma.appointment.updateMany.mockResolvedValue({ count: 0 });
    expect((await apiError(service.moveToFront(receptionist, APPT, 'x', NOW))).code).toBe(
      'INVALID_TRANSITION',
    );
  });

  it("answers 'not found' to a receptionist of another clinic, and audits it", async () => {
    const { prisma, audit, service } = setup();
    prisma.appointment.findUnique.mockResolvedValue(waiting());
    prisma.staffClinic.findUnique.mockResolvedValue(null);
    expect((await apiError(service.moveToFront(receptionist, APPT, 'x', NOW))).code).toBe(
      'NOT_FOUND',
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'queue.move_up', outcome: 'DENIED' }),
    );
  });
});

describe('QueueService.getClinicQueue', () => {
  const item = (id: string, startedAt: Date | null) => ({
    id,
    checkedInAt: TODAY_9AM,
    startedAt,
    movedUpAt: null,
    moveUpReason: null,
    patient: { name: 'Test Patient' },
    slot: { doctor: { id: doctor.id, name: 'Dr. Test' } },
  });

  it('splits the clinic into waiting and in consultation, labelled by doctor', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findMany
      .mockResolvedValueOnce([item('w1', null)])
      .mockResolvedValueOnce([item('c1', NOW)]);

    const board = await service.getClinicQueue(receptionist, CLINIC);

    expect(board.clinicId).toBe(CLINIC);
    expect(board.waiting).toEqual([
      expect.objectContaining({ appointmentId: 'w1', doctorId: doctor.id, doctorName: 'Dr. Test' }),
    ]);
    expect(board.inConsultation).toEqual([
      expect.objectContaining({ appointmentId: 'c1', startedAt: NOW }),
    ]);
  });

  it("answers 'not found' to staff of another clinic", async () => {
    const { prisma, service } = setup();
    prisma.staffClinic.findUnique.mockResolvedValue(null);
    expect((await apiError(service.getClinicQueue(receptionist, CLINIC))).code).toBe('NOT_FOUND');
  });
});
