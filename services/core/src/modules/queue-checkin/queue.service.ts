import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AppointmentStatus } from '../../generated/prisma/enums.js';
import { AiClientService } from '../../shared/ai-client.service.js';
import { publishEvent } from '../../events/outbox.js';
import { ApiError, notFound } from '../../shared/api-error.js';
import { AuditService } from '../../shared/audit.service.js';
import { cairoToday } from '../../shared/cairo-time.js';
import type { Caller } from '../../shared/caller.js';
import { PrismaService } from '../../shared/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  AppointmentsService,
  type AppointmentView,
} from '../appointments/appointments.service.js';
import {
  queueItemSelect,
  toQueueItemView,
  type QueueBoardView,
  type QueueItemView,
  type QueuePositionView,
  type WalkInTicketView,
} from './queue.views.js';

/** A doctor's line in a clinic: their checked-in patients there (business.md). */
function line(
  clinicId: string,
  doctorId: string,
): Prisma.AppointmentWhereInput {
  return { status: 'CHECKED_IN', slot: { clinicId, doctorId } };
}

/**
 * The order of a doctor's line: whoever a receptionist moved to the front
 * (KAN-55), the latest move first, then everyone else in check-in order. The
 * ID breaks ties, so everyone agrees on who is first.
 */
const QUEUE_ORDER = [
  { movedUpAt: { sort: 'desc', nulls: 'last' } },
  { checkedInAt: 'asc' },
  { id: 'asc' },
] satisfies Prisma.AppointmentOrderByWithRelationInput[];

/** Who is ahead of this patient in their doctor's line, in `QUEUE_ORDER`. */
function aheadOf(me: {
  id: string;
  checkedInAt: Date;
  movedUpAt: Date | null;
}): Prisma.AppointmentWhereInput[] {
  const sameMove = { movedUpAt: me.movedUpAt };
  return [
    me.movedUpAt ? { movedUpAt: { gt: me.movedUpAt } } : { movedUpAt: { not: null } },
    { ...sameMove, checkedInAt: { lt: me.checkedInAt } },
    { ...sameMove, checkedInAt: me.checkedInAt, id: { lt: me.id } },
  ];
}

function invalidTransition(message: string): ApiError {
  return new ApiError(409, 'INVALID_TRANSITION', message);
}

/** The wait estimate (KAN-26): the doctor's visits over this many days... */
export const WAIT_HISTORY_DAYS = 30;
/** ...count only once there are at least this many of them... */
export const WAIT_MIN_VISITS = 5;
/** ...otherwise a visit is assumed to take this long. */
export const DEFAULT_VISIT_MINUTES = 15;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The learned estimate (KAN-47) must answer within this, or the simple one is used. */
export const WAIT_MODEL_TIMEOUT_MS = 800;
const WAIT_MODEL_PATH = '/internal/queue/wait-estimate';

interface LearnedWait {
  status: 'ESTIMATED' | 'NO_MODEL';
  estimatedWaitMinutes?: number;
}

const isLearnedWait = (value: unknown): value is LearnedWait => {
  if (typeof value !== 'object' || value === null) return false;
  const wait = value as Partial<LearnedWait>;
  return (
    wait.status === 'NO_MODEL' ||
    (wait.status === 'ESTIMATED' &&
      Number.isInteger(wait.estimatedWaitMinutes) &&
      wait.estimatedWaitMinutes! >= 0)
  );
};

const cairoHour = (now: Date) =>
  Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hourCycle: 'h23' }).format(now),
  );

/**
 * IQueue: check-in, calling the next patient, finishing the visit, and
 * where everyone is in line. Other modules use this service, never the
 * module's internals.
 */
@Injectable()
export class QueueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly appointments: AppointmentsService,
    private readonly ai: AiClientService,
    private readonly notifications: NotificationsService,
  ) {}

  // ---------------------------------------------------------------- moving through the visit

  /**
   * BOOKED → CHECKED_IN, by a receptionist of the appointment's clinic, on
   * the appointment's Cairo day only (late arrivals that day still count).
   */
  async checkIn(
    caller: Caller,
    appointmentId: string,
    now: Date = new Date(),
  ): Promise<AppointmentView> {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: {
        status: true,
        slotId: true,
        slot: { select: { clinicId: true, startsAt: true } },
      },
    });
    if (!appointment) throw notFound();
    if (!(await this.isAssigned(caller.id, appointment.slot.clinicId))) {
      throw await this.denied(
        caller,
        'appointment.check_in',
        'appointment',
        appointmentId,
      );
    }

    if (appointment.status !== 'BOOKED') {
      throw invalidTransition(
        `Only a booked appointment can be checked in, not a ${appointment.status} one.`,
      );
    }
    if (cairoToday(appointment.slot.startsAt) !== cairoToday(now)) {
      throw invalidTransition(
        'Patients can only be checked in on the day of their appointment.',
      );
    }

    await this.prisma.$transaction((tx) =>
      this.move(
        tx,
        caller,
        appointmentId,
        'BOOKED',
        'CHECKED_IN',
        { checkedInAt: now },
        'appointment.check_in',
        appointment.slotId,
      ),
    );
    return this.appointments.view(appointmentId);
  }

  /**
   * CHECKED_IN → IN_CONSULTATION for the earliest patient in the calling
   * doctor's line in this clinic. A doctor sees one patient at a time.
   */
  async callNext(
    caller: Caller,
    clinicId: string,
    now: Date = new Date(),
  ): Promise<AppointmentView> {
    if (!(await this.isAssigned(caller.id, clinicId))) {
      throw await this.denied(caller, 'queue.call_next', 'clinic', clinicId);
    }

    const appointmentId = await this.prisma.$transaction(async (tx) => {
      // One call at a time per doctor, until this transaction ends: a double
      // press (or two tabs) can't call in two patients.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`queue.call_next:${caller.id}`}))`;

      const current = await tx.appointment.findFirst({
        where: { status: 'IN_CONSULTATION', slot: { doctorId: caller.id } },
        select: { id: true },
      });
      if (current) {
        throw new ApiError(
          409,
          'ALREADY_IN_CONSULTATION',
          'Finish the current visit before calling the next patient.',
        );
      }

      const next = await tx.appointment.findFirst({
        where: line(clinicId, caller.id),
        orderBy: QUEUE_ORDER,
        select: { id: true },
      });
      if (!next) throw new ApiError(409, 'QUEUE_EMPTY', 'No one is waiting.');

      await this.move(
        tx,
        caller,
        next.id,
        'CHECKED_IN',
        'IN_CONSULTATION',
        { startedAt: now },
        'appointment.call_in',
      );
      return next.id;
    });
    return this.appointments.view(appointmentId);
  }

  /** IN_CONSULTATION → COMPLETED, by the appointment's own doctor. */
  async complete(
    caller: Caller,
    appointmentId: string,
    now: Date = new Date(),
  ): Promise<AppointmentView> {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: { status: true, slot: { select: { doctorId: true } } },
    });
    if (!appointment) throw notFound();
    if (appointment.slot.doctorId !== caller.id) {
      throw await this.denied(
        caller,
        'appointment.complete',
        'appointment',
        appointmentId,
      );
    }

    if (appointment.status !== 'IN_CONSULTATION') {
      throw invalidTransition(
        `Only a visit in consultation can be completed, not a ${appointment.status} one.`,
      );
    }

    await this.prisma.$transaction((tx) =>
      this.move(
        tx,
        caller,
        appointmentId,
        'IN_CONSULTATION',
        'COMPLETED',
        { completedAt: now },
        'appointment.complete',
      ),
    );
    return this.appointments.view(appointmentId);
  }

  /**
   * CHECKED_IN → NO_SHOW (KAN-26), by a receptionist of the appointment's
   * clinic, with a reason. The patient leaves their doctor's line, and a
   * follow-up booked into this visit is waiting to be booked again.
   */
  async markNoShow(
    caller: Caller,
    appointmentId: string,
    reason: string,
  ): Promise<AppointmentView> {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: { status: true, slot: { select: { clinicId: true } } },
    });
    if (!appointment) throw notFound();
    if (!(await this.isAssigned(caller.id, appointment.slot.clinicId))) {
      throw await this.denied(
        caller,
        'appointment.no_show',
        'appointment',
        appointmentId,
      );
    }

    if (appointment.status !== 'CHECKED_IN') {
      throw invalidTransition(
        `Only a checked-in patient can be marked as a no-show, not a ${appointment.status} one.`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await this.move(
        tx,
        caller,
        appointmentId,
        'CHECKED_IN',
        'NO_SHOW',
        { noShowReason: reason },
        'appointment.no_show',
      );
      await tx.followUpRequest.updateMany({
        where: { bookedAppointmentId: appointmentId },
        data: { bookedAppointmentId: null },
      });
      // A referral booked into it is waiting to be booked again too (KAN-58).
      await tx.referral.updateMany({
        where: { bookedAppointmentId: appointmentId },
        data: { bookedAppointmentId: null },
      });
    });
    return this.appointments.view(appointmentId);
  }

  /**
   * Moves a waiting patient to the front of their doctor's line (KAN-55), by
   * a receptionist of the appointment's clinic, with a reason. Audited; the
   * reason shows on the queue board.
   */
  async moveToFront(
    caller: Caller,
    appointmentId: string,
    reason: string,
    now: Date = new Date(),
  ): Promise<AppointmentView> {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: { status: true, slot: { select: { clinicId: true } } },
    });
    if (!appointment) throw notFound();
    if (!(await this.isAssigned(caller.id, appointment.slot.clinicId))) {
      throw await this.denied(caller, 'queue.move_up', 'appointment', appointmentId);
    }
    if (appointment.status !== 'CHECKED_IN') {
      throw invalidTransition(
        `Only a waiting patient can be moved up, not a ${appointment.status} one.`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.appointment.updateMany({
        where: { id: appointmentId, status: 'CHECKED_IN' },
        data: { movedUpAt: now, moveUpReason: reason },
      });
      if (count === 0) {
        throw invalidTransition(
          'This patient is no longer waiting. Reload and try again.',
        );
      }
      await publishEvent(tx, { type: 'appointment.changed', appointmentId });
      await this.audit.record(
        {
          caller,
          action: 'queue.move_up',
          entityType: 'appointment',
          entityId: appointmentId,
          outcome: 'SUCCESS',
          details: { reason },
        },
        tx,
      );
      const current = await tx.appointment.findUniqueOrThrow({ where: { id: appointmentId }, select: { slot: { select: { clinicId: true, doctorId: true } } } });
      await this.notifications.queueChanged(tx, current.slot.clinicId, current.slot.doctorId);
    });
    return this.appointments.view(appointmentId);
  }

  /**
   * Changes the status only if it is still `from`, so of two simultaneous
   * changes exactly one goes through. Audited in the same transaction.
   */
  private async move(
    tx: Prisma.TransactionClient,
    caller: Caller,
    appointmentId: string,
    from: AppointmentStatus,
    to: AppointmentStatus,
    times: Prisma.AppointmentUpdateManyMutationInput,
    action: string,
    expectedSlotId?: string,
  ): Promise<void> {
    const { count } = await tx.appointment.updateMany({
      where: { id: appointmentId, status: from, ...(expectedSlotId ? { slotId: expectedSlotId } : {}) },
      data: { ...times, status: to },
    });
    if (count === 0) {
      throw invalidTransition(
        'This appointment was changed by someone else. Reload and try again.',
      );
    }
    await publishEvent(tx, { type: 'appointment.changed', appointmentId });
    const current = await tx.appointment.findUniqueOrThrow({ where: { id: appointmentId }, select: { slot: { select: { clinicId: true, doctorId: true } } } });
    await this.notifications.queueChanged(tx, current.slot.clinicId, current.slot.doctorId);
    await this.audit.record(
      {
        caller,
        action,
        entityType: 'appointment',
        entityId: appointmentId,
        outcome: 'SUCCESS',
        details: { from, to },
      },
      tx,
    );
  }

  /**
   * A walk-in (KAN-37): books today's slot for the patient at the desk and
   * checks them in at once (IAppointments), then gives their ticket: where
   * they are in their doctor's line.
   */
  async walkIn(
    caller: Caller,
    clinicId: string,
    input: { patientId: string; slotId: string },
    now: Date = new Date(),
  ): Promise<WalkInTicketView> {
    const appointment = await this.appointments.bookWalkIn(caller, clinicId, input, now);
    const peopleAhead = await this.prisma.appointment.count({
      where: {
        ...line(clinicId, appointment.doctor.id),
        OR: aheadOf({
          id: appointment.id,
          checkedInAt: appointment.checkedInAt!,
          movedUpAt: null,
        }),
      },
    });
    return { appointment, queueNumber: peopleAhead + 1, peopleAhead };
  }

  // ---------------------------------------------------------------- seeing the queue

  /**
   * Who is waiting and who is with a doctor in a clinic, for staff assigned
   * to it. Every doctor's patients, each labelled with their doctor.
   */
  async getClinicQueue(
    caller: Caller,
    clinicId: string,
  ): Promise<QueueBoardView> {
    if (!(await this.isAssigned(caller.id, clinicId))) {
      throw await this.denied(caller, 'queue.read', 'clinic', clinicId);
    }

    const [waiting, inConsultation] = await Promise.all([
      this.items({ status: 'CHECKED_IN', slot: { clinicId } }, QUEUE_ORDER),
      this.items({ status: 'IN_CONSULTATION', slot: { clinicId } }, [
        { startedAt: 'asc' },
      ]),
    ]);
    return { clinicId, waiting, inConsultation };
  }

  /**
   * How many people are ahead of the calling patient: those in the same
   * doctor's line who checked in earlier. Only while checked in.
   */
  async getPosition(
    caller: Caller,
    appointmentId: string,
    now: Date = new Date(),
  ): Promise<QueuePositionView> {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: {
        id: true,
        status: true,
        patientId: true,
        checkedInAt: true,
        movedUpAt: true,
        slot: { select: { clinicId: true, doctorId: true } },
      },
    });
    if (!appointment) throw notFound();
    if (appointment.patientId !== caller.id) {
      throw await this.denied(
        caller,
        'queue.position.read',
        'appointment',
        appointmentId,
      );
    }

    const { id, status, checkedInAt, movedUpAt, slot } = appointment;
    if (status !== 'CHECKED_IN' || !checkedInAt) {
      return {
        appointmentId: id,
        status,
        peopleAhead: null,
        estimatedWaitMinutes: null,
        estimateSource: null,
      };
    }

    const [peopleAhead, visitMinutes] = await Promise.all([
      this.prisma.appointment.count({
        where: {
          ...line(slot.clinicId, slot.doctorId),
          OR: aheadOf({ id, checkedInAt, movedUpAt }),
        },
      }),
      this.averageVisitMinutes(slot.doctorId, now),
    ]);
    // "You are next" shows no estimate, so only a line ahead asks the model.
    const learned =
      peopleAhead > 0 ? await this.learnedWait(slot.doctorId, peopleAhead, visitMinutes, now) : null;
    return {
      appointmentId: id,
      status,
      peopleAhead,
      estimatedWaitMinutes: learned ?? peopleAhead * visitMinutes,
      estimateSource: learned === null ? 'SIMPLE' : 'LEARNED',
    };
  }

  /**
   * The learned estimate (KAN-47), or null to keep the simple one: when no
   * model passed its gate (KAN-48), or the AI service is down or slower than
   * WAIT_MODEL_TIMEOUT_MS. Sends queue facts only, nothing about a patient.
   */
  private async learnedWait(
    doctorId: string,
    peopleAhead: number,
    visitMinutes: number,
    now: Date,
  ): Promise<number | null> {
    try {
      const current = await this.prisma.appointment.findFirst({
        where: { status: 'IN_CONSULTATION', slot: { doctorId } },
        select: { startedAt: true },
      });
      const wait = await this.ai.post(
        WAIT_MODEL_PATH,
        {
          peopleAhead,
          doctorAverageVisitMinutes: visitMinutes,
          doctorInConsultation: Boolean(current),
          minutesIntoCurrentVisit: current?.startedAt
            ? Math.max(0, (now.getTime() - current.startedAt.getTime()) / 60_000)
            : 0,
          cairoHour: cairoHour(now),
        },
        isLearnedWait,
        WAIT_MODEL_TIMEOUT_MS,
      );
      return wait.status === 'ESTIMATED' ? wait.estimatedWaitMinutes! : null;
    } catch {
      return null;
    }
  }

  /**
   * How long one of this doctor's visits takes, in whole minutes (rounded
   * up): from calling the patient in to completing the visit, over their
   * visits completed in the last 30 days. Too few of them, and it is 15.
   */
  async averageVisitMinutes(doctorId: string, now: Date = new Date()): Promise<number> {
    const visits = await this.prisma.appointment.findMany({
      where: {
        status: 'COMPLETED',
        slot: { doctorId },
        startedAt: { not: null },
        completedAt: { gte: new Date(now.getTime() - WAIT_HISTORY_DAYS * DAY_MS), lte: now },
      },
      select: { startedAt: true, completedAt: true },
    });
    if (visits.length < WAIT_MIN_VISITS) return DEFAULT_VISIT_MINUTES;
    const totalMs = visits.reduce(
      (sum, v) => sum + Math.max(0, v.completedAt!.getTime() - v.startedAt!.getTime()),
      0,
    );
    return Math.max(1, Math.ceil(totalMs / visits.length / 60_000));
  }

  private async items(
    where: Prisma.AppointmentWhereInput,
    orderBy: Prisma.AppointmentOrderByWithRelationInput[],
  ): Promise<QueueItemView[]> {
    const rows = await this.prisma.appointment.findMany({
      where,
      orderBy,
      select: queueItemSelect,
    });
    return rows.map(toQueueItemView);
  }

  // ---------------------------------------------------------------- access

  private async isAssigned(
    staffId: string,
    clinicId: string,
  ): Promise<boolean> {
    const assignment = await this.prisma.staffClinic.findUnique({
      where: { staffId_clinicId: { staffId, clinicId } },
      select: { clinicId: true },
    });
    return assignment !== null;
  }

  /** Audits a refused attempt and returns the "not found" that hides the record. */
  private async denied(
    caller: Caller,
    action: string,
    entityType: 'appointment' | 'clinic',
    entityId: string,
  ): Promise<ApiError> {
    await this.audit.record({
      caller,
      action,
      entityType,
      entityId,
      outcome: 'DENIED',
    });
    return notFound();
  }
}
