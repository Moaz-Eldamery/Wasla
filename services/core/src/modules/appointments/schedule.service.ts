import { Injectable } from '@nestjs/common';
import { NotificationsService } from '../notifications/notifications.service.js';
import { publishEvent } from '../../events/outbox.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { ApiError, notFound } from '../../shared/api-error.js';
import { AuditService } from '../../shared/audit.service.js';
import {
  addDays,
  cairoInstant,
  cairoToday,
  daysBetween,
  startOfCairoDay,
} from '../../shared/cairo-time.js';
import type { Caller } from '../../shared/caller.js';
import { PrismaService } from '../../shared/prisma.service.js';
import {
  scheduleSlotSelect,
  toScheduleSlotView,
  type CreateSlotsResultView,
  type ScheduleSlotView,
} from './schedule.views.js';
import { lockSlots } from './slot-locks.js';

/** Default and longest window of the schedule view, in Cairo days. */
const DEFAULT_DAYS = 7;
const MAX_DAYS = 31;
/** The most slots one request may create. */
const MAX_NEW_SLOTS = 200;

export interface NewSlots {
  doctorId: string;
  days: string[];
  startTime: string;
  endTime: string;
  slotMinutes: number;
}

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function invalid(field: string, message: string): ApiError {
  return new ApiError(400, 'VALIDATION_FAILED', message, [{ field, problem: message }]);
}

/**
 * Staff manage a doctor's slots (KAN-25, KAN-28): see a clinic's schedule,
 * create a run of slots, block, unblock and cancel. Only receptionists
 * assigned to the slot's clinic. Every change is audited.
 */
@Injectable()
export class ScheduleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Every slot of the clinic between two Cairo days (both included), with its booking. */
  async list(
    caller: Caller,
    clinicId: string,
    filter: { from?: string; to?: string; doctorId?: string },
    now: Date = new Date(),
  ): Promise<ScheduleSlotView[]> {
    await this.requireAssigned(caller, clinicId, 'schedule.read');
    const from = filter.from ?? cairoToday(now);
    const to = filter.to ?? addDays(from, DEFAULT_DAYS - 1);
    const span = daysBetween(from, to);
    if (span < 0 || span >= MAX_DAYS) {
      throw invalid('to', `\`to\` must be on or after \`from\`, and at most ${MAX_DAYS - 1} days later.`);
    }

    const rows = await this.prisma.slot.findMany({
      where: {
        clinicId,
        doctorId: filter.doctorId,
        startsAt: { gte: startOfCairoDay(from), lt: startOfCairoDay(addDays(to, 1)) },
      },
      select: scheduleSlotSelect,
      orderBy: [{ startsAt: 'asc' }, { doctorId: 'asc' }],
    });
    return rows.map(toScheduleSlotView);
  }

  /**
   * Creates the same run of slots on each listed day: back to back from
   * `startTime`, each `slotMinutes` long, the last one ending by `endTime`.
   * Times in the past, and times overlapping any of the doctor's other slots
   * (in any clinic, unless cancelled), are skipped and counted.
   */
  async create(
    caller: Caller,
    clinicId: string,
    input: NewSlots,
    now: Date = new Date(),
  ): Promise<CreateSlotsResultView> {
    await this.requireAssigned(caller, clinicId, 'slot.create');

    const start = minutesOf(input.startTime);
    const end = minutesOf(input.endTime);
    if (end <= start) throw invalid('endTime', '`endTime` must be after `startTime`.');
    const perDay = Math.floor((end - start) / input.slotMinutes);
    if (perDay < 1) throw invalid('slotMinutes', 'Not even one slot fits between the start and end time.');
    if (perDay * input.days.length > MAX_NEW_SLOTS) {
      throw invalid('days', `At most ${MAX_NEW_SLOTS} slots can be created at once.`);
    }

    const clinic = await this.prisma.clinic.findUnique({
      where: { id: clinicId },
      select: { active: true, department: { select: { active: true, kind: true } } },
    });
    if (!clinic?.active || !clinic.department.active || clinic.department.kind !== 'CLINICAL') {
      throw new ApiError(409, 'SLOT_UNAVAILABLE', 'Slots can only be added to an active clinic of a clinical department.');
    }
    const doctor = await this.prisma.staffClinic.findFirst({
      where: { clinicId, staffId: input.doctorId, staff: { active: true, roles: { has: 'DOCTOR' } } },
      select: { staffId: true },
    });
    if (!doctor) throw invalid('doctorId', 'This doctor is not an active doctor of this clinic.');

    const wanted: { startsAt: Date; endsAt: Date }[] = [];
    for (const day of [...input.days].sort()) {
      for (let i = 0; i < perDay; i++) {
        const from = start + i * input.slotMinutes;
        wanted.push({
          startsAt: cairoInstant(day, from),
          endsAt: cairoInstant(day, from + input.slotMinutes),
        });
      }
    }

    return this.prisma.$transaction(async (tx) => {
      // One schedule change per doctor at a time, so two requests can't overlap each other.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`slots:${input.doctorId}`}))`;

      const first = wanted[0].startsAt;
      const last = wanted[wanted.length - 1].endsAt;
      const existing = await tx.slot.findMany({
        where: { doctorId: input.doctorId, startsAt: { lt: last }, endsAt: { gt: first } },
        select: { startsAt: true, endsAt: true, status: true },
      });
      const fresh = wanted.filter(
        (w) =>
          w.startsAt > now &&
          !existing.some(
            (e) =>
              // The doctor can't have two slots starting at once, even a cancelled one.
              e.startsAt.getTime() === w.startsAt.getTime() ||
              (e.status !== 'CANCELLED' && e.startsAt < w.endsAt && e.endsAt > w.startsAt),
          ),
      );

      const created = await tx.slot.createManyAndReturn({
        data: fresh.map((w) => ({ ...w, doctorId: input.doctorId, clinicId })),
        select: { id: true },
      });
      if (created.length > 0) await publishEvent(tx, { type: 'slots.changed', clinicId });
      await this.audit.record(
        {
          caller,
          action: 'slot.create',
          entityType: 'clinic',
          entityId: clinicId,
          outcome: 'SUCCESS',
          details: { doctorId: input.doctorId, created: created.length, skipped: wanted.length - created.length },
        },
        tx,
      );
      const rows = await tx.slot.findMany({
        where: { id: { in: created.map((c) => c.id) } },
        select: scheduleSlotSelect,
        orderBy: { startsAt: 'asc' },
      });
      return { created: rows.map(toScheduleSlotView), skipped: wanted.length - created.length };
    });
  }

  /** OPEN → BLOCKED: taken off booking, with a reason. Only while nobody holds it. */
  async block(caller: Caller, slotId: string, reason: string, now: Date = new Date()): Promise<ScheduleSlotView> {
    const slot = await this.loadForChange(caller, slotId, 'slot.block', now);
    if (slot.status !== 'OPEN') throw transition(`Only an open slot can be blocked, not a ${slot.status} one.`);
    if (slot.appointments.length > 0) {
      throw transition('This slot is booked. Cancel it instead, so the patient is told why.');
    }
    return this.change(caller, slotId, slot.clinicId, 'slot.block', { status: 'OPEN', appointments: { none: HOLDS } }, { status: 'BLOCKED', statusReason: reason });
  }

  /** BLOCKED → OPEN: bookable again. */
  async unblock(caller: Caller, slotId: string, now: Date = new Date()): Promise<ScheduleSlotView> {
    const slot = await this.loadForChange(caller, slotId, 'slot.unblock', now);
    if (slot.status !== 'BLOCKED') throw transition(`Only a blocked slot can be opened again, not a ${slot.status} one.`);
    return this.change(caller, slotId, slot.clinicId, 'slot.unblock', { status: 'BLOCKED' }, { status: 'OPEN', statusReason: null });
  }

  /**
   * OPEN or BLOCKED → CANCELLED, with a reason. A booked appointment on it is
   * cancelled too, with the same reason, so the patient sees why. A patient
   * who has already checked in can't have their slot cancelled.
   */
  async cancel(
    caller: Caller,
    slotId: string,
    reason: string,
    now: Date = new Date(),
  ): Promise<ScheduleSlotView> {
    await this.prisma.$transaction(async (tx) => {
      await lockSlots(tx, [slotId]);
      const slot = await this.loadForChange(
        caller,
        slotId,
        'slot.cancel',
        now,
        tx,
      );
      if (slot.status === 'CANCELLED')
        throw transition('This slot is already cancelled.');
      const holder = slot.appointments[0];
      if (holder && holder.status !== 'BOOKED') {
        throw transition(
          'The patient has already checked in, so this slot can no longer be cancelled.',
        );
      }

      if (holder) {
        const { count } = await tx.appointment.updateMany({
          where: { id: holder.id, status: 'BOOKED' },
          data: { status: 'CANCELLED', cancelledAt: now, cancelReason: reason },
        });
        if (count === 0)
          throw transition(
            'This appointment was changed by someone else. Reload and try again.',
          );
        // A follow-up booked into this slot is waiting to be booked again.
        await tx.followUpRequest.updateMany({
          where: { bookedAppointmentId: holder.id },
          data: { bookedAppointmentId: null },
        });
        // So is a referral booked into it (KAN-58).
        await tx.referral.updateMany({
          where: { bookedAppointmentId: holder.id },
          data: { bookedAppointmentId: null },
        });
        await publishEvent(tx, {
          type: 'appointment.changed',
          appointmentId: holder.id,
        });
        await this.notifications.cancelled(tx, holder.id);
        await this.audit.record(
          {
            caller,
            action: 'appointment.cancel',
            entityType: 'appointment',
            entityId: holder.id,
            outcome: 'SUCCESS',
            details: { by: 'staff', slotId },
          },
          tx,
        );
      }
      const { count } = await tx.slot.updateMany({
        where: { id: slotId, status: slot.status },
        data: { status: 'CANCELLED', statusReason: reason },
      });
      if (count === 0)
        throw transition(
          'This slot was changed by someone else. Reload and try again.',
        );
      await publishEvent(tx, {
        type: 'slots.changed',
        clinicId: slot.clinicId,
      });
      await this.audit.record(
        {
          caller,
          action: 'slot.cancel',
          entityType: 'slot',
          entityId: slotId,
          outcome: 'SUCCESS',
          details: { booked: Boolean(holder) },
        },
        tx,
      );
    });
    return this.view(slotId);
  }

  // ---------------------------------------------------------------- helpers

  /** The slot, if the caller works in its clinic and it hasn't ended yet. */
  private async loadForChange(
    caller: Caller,
    slotId: string,
    action: string,
    now: Date,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const slot = await db.slot.findUnique({
      where: { id: slotId },
      select: {
        clinicId: true,
        endsAt: true,
        status: true,
        appointments: { where: HOLDS, select: { id: true, status: true } },
      },
    });
    if (!slot) throw notFound();
    if (!(await this.isAssigned(caller.id, slot.clinicId, db))) {
      await this.audit.record({
        caller,
        action,
        entityType: 'slot',
        entityId: slotId,
        outcome: 'DENIED',
      });
      throw notFound();
    }
    if (slot.endsAt <= now)
      throw transition('This slot is over and can no longer be changed.');
    return slot;
  }

  /** Changes the slot only if it still matches `where`, so of two changes exactly one goes through. */
  private async change(
    caller: Caller,
    slotId: string,
    clinicId: string,
    action: string,
    where: Prisma.SlotWhereInput,
    data: Prisma.SlotUpdateManyMutationInput,
  ): Promise<ScheduleSlotView> {
    await this.prisma.$transaction(async (tx) => {
      await lockSlots(tx, [slotId]);
      const { count } = await tx.slot.updateMany({
        where: { id: slotId, ...where },
        data,
      });
      if (count === 0)
        throw transition(
          'This slot was changed by someone else. Reload and try again.',
        );
      await publishEvent(tx, { type: 'slots.changed', clinicId });
      await this.audit.record(
        {
          caller,
          action,
          entityType: 'slot',
          entityId: slotId,
          outcome: 'SUCCESS',
        },
        tx,
      );
    });
    return this.view(slotId);
  }

  private async view(slotId: string): Promise<ScheduleSlotView> {
    const row = await this.prisma.slot.findUniqueOrThrow({ where: { id: slotId }, select: scheduleSlotSelect });
    return toScheduleSlotView(row);
  }

  private async requireAssigned(caller: Caller, clinicId: string, action: string): Promise<void> {
    if (await this.isAssigned(caller.id, clinicId)) return;
    await this.audit.record({ caller, action, entityType: 'clinic', entityId: clinicId, outcome: 'DENIED' });
    throw notFound();
  }

  private async isAssigned(
    staffId: string,
    clinicId: string,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<boolean> {
    const assignment = await db.staffClinic.findUnique({
      where: { staffId_clinicId: { staffId, clinicId } },
      select: { clinicId: true },
    });
    return assignment !== null;
  }
}

/** An appointment holds its slot unless it was cancelled. */
const HOLDS = { status: { not: 'CANCELLED' } } satisfies Prisma.AppointmentWhereInput;

function transition(message: string): ApiError {
  return new ApiError(409, 'INVALID_TRANSITION', message);
}
