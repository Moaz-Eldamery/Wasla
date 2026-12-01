import { Injectable } from '@nestjs/common';
import { publishEvent } from '../../events/outbox.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AppointmentStatus } from '../../generated/prisma/enums.js';
import { ApiError, notFound } from '../../shared/api-error.js';
import { AuditService } from '../../shared/audit.service.js';
import { addDays, cairoInstant, cairoToday, startOfCairoDay } from '../../shared/cairo-time.js';
import type { Caller } from '../../shared/caller.js';
import { PrismaService } from '../../shared/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { HOLDS_SLOT, isUniqueViolation } from './appointments.service.js';
import type { CancelSeriesDto, SeriesDto } from './dto/series.dto.js';

/** `AppointmentSeries` in the contract. */
export interface SeriesView {
  id: string;
  sourceAppointmentId: string;
  everyWeeks: number;
  visits: number;
  doctor: { id: string; name: string };
  clinicId: string;
  createdAt: Date;
  cancelledAt: Date | null;
  cancelReason: string | null;
  appointments: { id: string; startsAt: Date; status: AppointmentStatus }[];
}

/** What booking a series returns: the series, and the Cairo days nothing free was found. */
export interface SeriesBookingView {
  series: SeriesView;
  skipped: string[];
}

const seriesSelect = {
  id: true,
  sourceAppointmentId: true,
  everyWeeks: true,
  visits: true,
  clinicId: true,
  createdAt: true,
  cancelledAt: true,
  cancelReason: true,
  doctor: { select: { id: true, name: true } },
  appointments: { select: { id: true, status: true, slot: { select: { startsAt: true } } }, orderBy: { slot: { startsAt: 'asc' } } },
} satisfies Prisma.AppointmentSeriesSelect;

function toSeriesView(s: Prisma.AppointmentSeriesGetPayload<{ select: typeof seriesSelect }>): SeriesView {
  return {
    id: s.id,
    sourceAppointmentId: s.sourceAppointmentId,
    everyWeeks: s.everyWeeks,
    visits: s.visits,
    doctor: s.doctor,
    clinicId: s.clinicId,
    createdAt: s.createdAt,
    cancelledAt: s.cancelledAt,
    cancelReason: s.cancelReason,
    appointments: s.appointments.map((a) => ({ id: a.id, startsAt: a.slot.startsAt, status: a.status })),
  };
}

/** The slot starting closest to `target`; the earlier one wins a tie. */
export function closestSlot<T extends { startsAt: Date }>(slots: T[], target: Date): T | undefined {
  let best: T | undefined;
  for (const slot of slots) {
    if (!best) {
      best = slot;
      continue;
    }
    const gap = Math.abs(slot.startsAt.getTime() - target.getTime());
    const bestGap = Math.abs(best.startsAt.getTime() - target.getTime());
    if (gap < bestGap || (gap === bestGap && slot.startsAt < best.startsAt)) best = slot;
  }
  return best;
}

/**
 * Repeating follow-up visits (KAN-60). A receptionist of the visit's clinic
 * books, from a visit, a visit every N weeks, K times, with the same doctor
 * in the same clinic, each at the free slot closest to the first visit's time
 * of day. Dates with nothing free are skipped and reported.
 */
@Injectable()
export class SeriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async book(caller: Caller, appointmentId: string, input: SeriesDto, now: Date = new Date()): Promise<SeriesBookingView> {
    const source = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: {
        status: true,
        patientId: true,
        slot: { select: { startsAt: true, doctorId: true, clinicId: true } },
      },
    });
    if (!source || !(await this.isAssigned(caller.id, source.slot.clinicId))) {
      throw await this.denied(caller, 'series.book', 'appointment', appointmentId);
    }
    if (source.status === 'CANCELLED' || source.status === 'NO_SHOW') {
      throw new ApiError(409, 'INVALID_TRANSITION', 'A series starts from a visit that took place or is still to come.');
    }

    const { doctorId, clinicId, startsAt } = source.slot;
    const firstDay = cairoToday(startsAt);
    const minuteOfDay = Math.round((startsAt.getTime() - startOfCairoDay(firstDay).getTime()) / 60_000);
    const days = Array.from({ length: input.visits }, (_, i) => addDays(firstDay, 7 * input.everyWeeks * (i + 1)));

    try {
      return await this.prisma.$transaction(async (tx) => {
        // One schedule change per doctor at a time (the same lock as adding slots).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`slots:${doctorId}`}))`;
        const series = await tx.appointmentSeries.create({
          data: { sourceAppointmentId: appointmentId, patientId: source.patientId, doctorId, clinicId, everyWeeks: input.everyWeeks, visits: input.visits, createdById: caller.id },
          select: { id: true },
        });

        const skipped: string[] = [];
        for (const day of days) {
          const free = await tx.slot.findMany({
            where: {
              doctorId,
              clinicId,
              status: 'OPEN',
              startsAt: { gte: startOfCairoDay(day) > now ? startOfCairoDay(day) : now, lt: startOfCairoDay(addDays(day, 1)) },
              clinic: { active: true, department: { active: true } },
              doctor: { active: true },
              appointments: { none: HOLDS_SLOT },
            },
            select: { id: true, startsAt: true },
          });
          const slot = closestSlot(free, cairoInstant(day, minuteOfDay));
          if (!slot) {
            skipped.push(day);
            continue;
          }
          const created = await tx.appointment.create({
            data: { patientId: source.patientId, slotId: slot.id, seriesId: series.id },
            select: { id: true },
          });
          await publishEvent(tx, { type: 'appointment.changed', appointmentId: created.id });
          // The patient's inbox (KAN-38), in the same transaction as the booking.
          await this.notifications.confirmed(tx, { id: created.id, patient: { id: source.patientId } });
          await this.audit.record(
            { caller, action: 'appointment.book', entityType: 'appointment', entityId: created.id, outcome: 'SUCCESS', details: { slotId: slot.id, seriesId: series.id } },
            tx,
          );
        }

        if (skipped.length === days.length) {
          throw new ApiError(409, 'SLOT_UNAVAILABLE', 'The doctor has no free slot on any of those days. Add slots first.');
        }
        await this.audit.record(
          { caller, action: 'series.book', entityType: 'appointment', entityId: appointmentId, outcome: 'SUCCESS', details: { seriesId: series.id, booked: days.length - skipped.length, skipped: skipped.length } },
          tx,
        );
        const view = await tx.appointmentSeries.findUniqueOrThrow({ where: { id: series.id }, select: seriesSelect });
        return { series: toSeriesView(view), skipped };
      });
    } catch (error) {
      // A patient booked one of the slots at the same moment: nothing was saved.
      if (isUniqueViolation(error)) throw new ApiError(409, 'SLOT_TAKEN', 'A slot was just booked by someone else. Try again.');
      throw error;
    }
  }

  /** The series booked from this visit, newest first, for a receptionist of its clinic. */
  async fromVisit(caller: Caller, appointmentId: string): Promise<SeriesView[]> {
    const source = await this.prisma.appointment.findUnique({ where: { id: appointmentId }, select: { slot: { select: { clinicId: true } } } });
    if (!source || !(await this.isAssigned(caller.id, source.slot.clinicId))) {
      throw await this.denied(caller, 'series.read', 'appointment', appointmentId);
    }
    const rows = await this.prisma.appointmentSeries.findMany({
      where: { sourceAppointmentId: appointmentId },
      orderBy: { createdAt: 'desc' },
      select: seriesSelect,
    });
    await this.audit.record({ caller, action: 'series.read', entityType: 'appointment', entityId: appointmentId, outcome: 'SUCCESS' });
    return rows.map(toSeriesView);
  }

  /**
   * Cancels the whole series: each of its visits still `BOOKED` and not yet
   * started is cancelled with the reason, which the patient sees. Visits that
   * already happened, or are under way, stay as they are.
   */
  async cancel(caller: Caller, seriesId: string, input: CancelSeriesDto, now: Date = new Date()): Promise<SeriesView> {
    const series = await this.prisma.appointmentSeries.findUnique({ where: { id: seriesId }, select: { clinicId: true, cancelledAt: true } });
    if (!series || !(await this.isAssigned(caller.id, series.clinicId))) {
      throw await this.denied(caller, 'series.cancel', 'appointment_series', seriesId);
    }
    if (series.cancelledAt) throw new ApiError(409, 'INVALID_TRANSITION', 'This series is already cancelled.');

    return this.prisma.$transaction(async (tx) => {
      const upcoming = await tx.appointment.findMany({
        where: { seriesId, status: 'BOOKED', slot: { startsAt: { gt: now } } },
        select: { id: true, patientId: true },
      });
      const ids = upcoming.map((a) => a.id);
      await tx.appointment.updateMany({
        where: { id: { in: ids }, status: 'BOOKED' },
        data: { status: 'CANCELLED', cancelledAt: now, cancelReason: input.reason },
      });
      // Follow-ups and referrals booked into them are waiting to be booked again.
      await tx.followUpRequest.updateMany({ where: { bookedAppointmentId: { in: ids } }, data: { bookedAppointmentId: null } });
      await tx.referral.updateMany({ where: { bookedAppointmentId: { in: ids } }, data: { bookedAppointmentId: null } });
      for (const id of ids) {
        await publishEvent(tx, { type: 'appointment.changed', appointmentId: id });
        await this.notifications.cancelled(tx, id);
        await this.audit.record({ caller, action: 'appointment.cancel', entityType: 'appointment', entityId: id, outcome: 'SUCCESS', details: { by: 'staff', seriesId } }, tx);
      }
      await tx.appointmentSeries.update({ where: { id: seriesId }, data: { cancelledAt: now, cancelReason: input.reason } });
      await this.audit.record({ caller, action: 'series.cancel', entityType: 'appointment_series', entityId: seriesId, outcome: 'SUCCESS', details: { cancelled: ids.length } }, tx);
      return toSeriesView(await tx.appointmentSeries.findUniqueOrThrow({ where: { id: seriesId }, select: seriesSelect }));
    });
  }

  private async isAssigned(staffId: string, clinicId: string): Promise<boolean> {
    const row = await this.prisma.staffClinic.findUnique({ where: { staffId_clinicId: { staffId, clinicId } }, select: { clinicId: true } });
    return row !== null;
  }

  private async denied(caller: Caller, action: string, entityType: string, entityId: string): Promise<ApiError> {
    await this.audit.record({ caller, action, entityType, entityId, outcome: 'DENIED' });
    return notFound();
  }
}
