import { Injectable } from '@nestjs/common';
import { publishEvent } from '../../events/outbox.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { ApiError, notFound } from '../../shared/api-error.js';
import { AuditService } from '../../shared/audit.service.js';
import { addDays, cairoToday, daysBetween, startOfCairoDay } from '../../shared/cairo-time.js';
import type { Caller } from '../../shared/caller.js';
import { clinicSelect, toClinicView, type ClinicView } from '../../shared/clinic.views.js';
import { PrismaService } from '../../shared/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { appointmentSelect, toAppointmentView, type AppointmentView } from './appointment.views.js';
import { HOLDS_SLOT, isUniqueViolation } from './appointments.service.js';
import type { AbsenceDto, ReassignDto } from './dto/absence.dto.js';

/** At most this many days in one absence. */
export const MAX_ABSENCE_DAYS = 60;
/** Other doctors' slots are suggested from the visit's day to this many days later. */
const SUGGEST_DAYS = 7;
/** The doctor's own slots after they're back are looked for this far ahead. */
const RETURN_DAYS = 30;

export interface AbsenceView {
  id: string;
  doctor: { id: string; name: string };
  from: string;
  to: string;
  reason: string;
  createdAt: Date;
}

/** A free slot a booking could be moved to. */
export interface SuggestionView {
  slotId: string;
  startsAt: Date;
  doctor: { id: string; name: string };
  clinic: ClinicView;
  /** Another doctor of the department, or the same doctor once they're back. */
  kind: 'OTHER_DOCTOR' | 'SAME_DOCTOR_LATER';
}

export interface BookingToMoveView {
  appointment: AppointmentView;
  absenceId: string;
  reason: string;
  suggestions: SuggestionView[];
}

/** `ClinicAbsences` in the contract. */
export interface ClinicAbsencesView {
  absences: AbsenceView[];
  toMove: BookingToMoveView[];
}

const absenceSelect = {
  id: true,
  fromDay: true,
  toDay: true,
  reason: true,
  createdAt: true,
  doctor: { select: { id: true, name: true } },
} satisfies Prisma.DoctorAbsenceSelect;

const day = (d: Date) => d.toISOString().slice(0, 10);
const dateOf = (cairoDay: string) => new Date(`${cairoDay}T00:00:00Z`);

function toAbsenceView(a: Prisma.DoctorAbsenceGetPayload<{ select: typeof absenceSelect }>): AbsenceView {
  return { id: a.id, doctor: a.doctor, from: day(a.fromDay), to: day(a.toDay), reason: a.reason, createdAt: a.createdAt };
}

const suggestionSlotSelect = {
  id: true,
  startsAt: true,
  doctor: { select: { id: true, name: true } },
  clinic: { select: clinicSelect },
} satisfies Prisma.SlotSelect;

/**
 * A doctor away (KAN-54). A receptionist marks one of their clinic's doctors
 * away for some days, with a reason: the doctor's free slots in those days
 * are blocked. Bookings in those days are listed with suggested slots (other
 * doctors of the department first, then the same doctor once they're back),
 * and the receptionist moves each patient with one click.
 */
@Injectable()
export class AbsencesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async markAway(caller: Caller, clinicId: string, input: AbsenceDto, now: Date = new Date()): Promise<{ absence: AbsenceView; blocked: number }> {
    if (!(await this.isAssigned(caller.id, clinicId))) throw await this.denied(caller, 'absence.create', 'clinic', clinicId);
    const doctor = await this.prisma.staffClinic.findFirst({
      where: { staffId: input.doctorId, clinicId, staff: { active: true, roles: { has: 'DOCTOR' } } },
      select: { staffId: true },
    });
    if (!doctor) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'Choose an active doctor of this clinic.', [{ field: 'doctorId', problem: 'not a doctor of this clinic' }]);
    }
    const span = daysBetween(input.from, input.to);
    if (input.from < cairoToday(now) || span < 0 || span >= MAX_ABSENCE_DAYS) {
      throw new ApiError(400, 'VALIDATION_FAILED', `The days must start today or later, and cover at most ${MAX_ABSENCE_DAYS} days.`, [
        { field: 'to', problem: 'out of range' },
      ]);
    }

    return this.prisma.$transaction(async (tx) => {
      // The same lock as other changes to this doctor's slots.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`slots:${input.doctorId}`}))`;
      const absence = await tx.doctorAbsence.create({
        data: { doctorId: input.doctorId, fromDay: dateOf(input.from), toDay: dateOf(input.to), reason: input.reason, recordedById: caller.id },
        select: absenceSelect,
      });
      // The doctor is away everywhere: block their free future slots in every clinic.
      const free = {
        doctorId: input.doctorId,
        status: 'OPEN',
        startsAt: { gte: startOfCairoDay(input.from) > now ? startOfCairoDay(input.from) : now, lt: startOfCairoDay(addDays(input.to, 1)) },
        appointments: { none: HOLDS_SLOT },
      } satisfies Prisma.SlotWhereInput;
      const clinics = await tx.slot.findMany({ where: free, select: { clinicId: true }, distinct: ['clinicId'] });
      const { count } = await tx.slot.updateMany({ where: free, data: { status: 'BLOCKED', statusReason: input.reason } });
      for (const c of clinics) await publishEvent(tx, { type: 'slots.changed', clinicId: c.clinicId });
      await this.audit.record(
        { caller, action: 'absence.create', entityType: 'doctor_absence', entityId: absence.id, outcome: 'SUCCESS', details: { doctorId: input.doctorId, from: input.from, to: input.to, blocked: count } },
        tx,
      );
      return { absence: toAbsenceView(absence), blocked: count };
    });
  }

  /**
   * The clinic's doctors' absences that aren't over, and the clinic's future
   * bookings in them still waiting to be moved, each with suggested slots in
   * the receptionist's clinics of the same department.
   */
  async forClinic(caller: Caller, clinicId: string, now: Date = new Date()): Promise<ClinicAbsencesView> {
    if (!(await this.isAssigned(caller.id, clinicId))) throw await this.denied(caller, 'absence.read', 'clinic', clinicId);
    const clinic = await this.prisma.clinic.findUnique({ where: { id: clinicId }, select: { departmentId: true } });
    if (!clinic) throw notFound();
    const doctors = await this.prisma.staffClinic.findMany({ where: { clinicId }, select: { staffId: true } });
    const absences = await this.prisma.doctorAbsence.findMany({
      where: { doctorId: { in: doctors.map((d) => d.staffId) }, toDay: { gte: dateOf(cairoToday(now)) } },
      orderBy: [{ fromDay: 'asc' }, { createdAt: 'asc' }],
      select: absenceSelect,
    });
    const myClinics = await this.myClinicsInDepartment(caller.id, clinic.departmentId);

    const toMove: BookingToMoveView[] = [];
    const seen = new Set<string>();
    for (const absence of absences) {
      const from = day(absence.fromDay);
      const to = day(absence.toDay);
      const bookings = await this.prisma.appointment.findMany({
        where: {
          status: 'BOOKED',
          slot: { clinicId, doctorId: absence.doctor.id, startsAt: { gt: now, gte: startOfCairoDay(from), lt: startOfCairoDay(addDays(to, 1)) } },
        },
        orderBy: { slot: { startsAt: 'asc' } },
        select: appointmentSelect,
      });
      for (const booking of bookings) {
        if (seen.has(booking.id)) continue;
        seen.add(booking.id);
        toMove.push({
          appointment: toAppointmentView(booking),
          absenceId: absence.id,
          reason: absence.reason,
          suggestions: await this.suggest(booking.slot.startsAt, absence.doctor.id, to, clinic.departmentId, myClinics, now),
        });
      }
    }
    await this.audit.record({ caller, action: 'absence.read', entityType: 'clinic', entityId: clinicId, outcome: 'SUCCESS' });
    return { absences: absences.map(toAbsenceView), toMove };
  }

  /**
   * Moves a booking whose doctor is away to a free future slot of the same
   * department, in a clinic the receptionist works in. The patient sees the
   * new time with the absence's reason. A follow-up linked to it is unlinked
   * if the doctor changes, since a follow-up is with one doctor.
   */
  async reassign(caller: Caller, appointmentId: string, input: ReassignDto, now: Date = new Date()): Promise<AppointmentView> {
    const booking = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: { patientId: true, status: true, slotId: true, slot: { select: { clinicId: true, doctorId: true, startsAt: true, clinic: { select: { departmentId: true } } } } },
    });
    if (!booking || !(await this.isAssigned(caller.id, booking.slot.clinicId))) {
      throw await this.denied(caller, 'appointment.reassign', 'appointment', appointmentId);
    }
    if (booking.status !== 'BOOKED' || booking.slot.startsAt <= now) {
      throw new ApiError(409, 'INVALID_TRANSITION', 'Only a booking that is still to come can be moved.');
    }
    const visitDay = dateOf(cairoToday(booking.slot.startsAt));
    const absence = await this.prisma.doctorAbsence.findFirst({
      where: { doctorId: booking.slot.doctorId, fromDay: { lte: visitDay }, toDay: { gte: visitDay } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, reason: true },
    });
    if (!absence) throw new ApiError(409, 'INVALID_TRANSITION', "This booking's doctor isn't marked away that day.");

    const slot = await this.prisma.slot.findUnique({
      where: { id: input.slotId },
      select: {
        clinicId: true,
        doctorId: true,
        status: true,
        startsAt: true,
        clinic: { select: { active: true, departmentId: true, department: { select: { active: true } } } },
        doctor: { select: { active: true } },
        appointments: { where: HOLDS_SLOT, select: { id: true } },
      },
    });
    if (!slot || slot.clinic.departmentId !== booking.slot.clinic.departmentId || !(await this.isAssigned(caller.id, slot.clinicId))) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'Choose a free slot of this department in one of your clinics.', [{ field: 'slotId', problem: 'not allowed' }]);
    }
    if (slot.appointments.length > 0) throw new ApiError(409, 'SLOT_TAKEN', 'This slot was just booked by someone else.');
    if (slot.status !== 'OPEN' || slot.startsAt <= now || !slot.clinic.active || !slot.clinic.department.active || !slot.doctor.active) {
      throw new ApiError(409, 'SLOT_UNAVAILABLE', 'This slot can no longer be booked.');
    }

    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.appointment.updateMany({
          where: { id: appointmentId, status: 'BOOKED', slotId: booking.slotId },
          data: { slotId: input.slotId, rescheduledAt: now, rescheduleReason: absence.reason },
        });
        if (count === 0) throw new ApiError(409, 'INVALID_TRANSITION', 'This booking was changed by someone else. Reload and try again.');
        if (slot.doctorId !== booking.slot.doctorId) {
          await tx.followUpRequest.updateMany({ where: { bookedAppointmentId: appointmentId }, data: { bookedAppointmentId: null } });
        }
        await publishEvent(tx, { type: 'appointment.changed', appointmentId });
        await publishEvent(tx, { type: 'slots.changed', clinicId: booking.slot.clinicId });
        await this.audit.record(
          { caller, action: 'appointment.reassign', entityType: 'appointment', entityId: appointmentId, outcome: 'SUCCESS', details: { fromSlotId: booking.slotId, toSlotId: input.slotId, absenceId: absence.id } },
          tx,
        );
        const moved = await tx.appointment.findUniqueOrThrow({ where: { id: appointmentId }, select: appointmentSelect });
        // The patient's inbox (KAN-38): the visit was moved, as when they reschedule it themselves.
        await this.notifications.confirmed(tx, moved);
        return moved;
      });
      return toAppointmentView(row);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ApiError(409, 'SLOT_TAKEN', 'This slot was just booked by someone else.');
      throw error;
    }
  }

  // ---------------------------------------------------------------- helpers

  /** Other doctors' slots closest to the visit's time first (up to 3), then the doctor's own once back (up to 2). */
  private async suggest(
    startsAt: Date,
    doctorId: string,
    absentUntil: string,
    departmentId: string,
    clinicIds: string[],
    now: Date,
  ): Promise<SuggestionView[]> {
    const visitDay = cairoToday(startsAt);
    const bookable = {
      clinicId: { in: clinicIds },
      status: 'OPEN',
      clinic: { active: true, departmentId, department: { active: true } },
      doctor: { active: true },
      appointments: { none: HOLDS_SLOT },
    } satisfies Prisma.SlotWhereInput;
    const [others, later] = await Promise.all([
      this.prisma.slot.findMany({
        where: { ...bookable, doctorId: { not: doctorId }, startsAt: { gt: now, gte: startOfCairoDay(visitDay), lt: startOfCairoDay(addDays(visitDay, SUGGEST_DAYS)) } },
        select: suggestionSlotSelect,
      }),
      this.prisma.slot.findMany({
        where: { ...bookable, doctorId, startsAt: { gt: now, gte: startOfCairoDay(addDays(absentUntil, 1)), lt: startOfCairoDay(addDays(absentUntil, 1 + RETURN_DAYS)) } },
        orderBy: { startsAt: 'asc' },
        take: 2,
        select: suggestionSlotSelect,
      }),
    ]);
    const gap = (s: { startsAt: Date }) => Math.abs(s.startsAt.getTime() - startsAt.getTime());
    const view = (s: (typeof others)[number], kind: SuggestionView['kind']): SuggestionView => ({
      slotId: s.id,
      startsAt: s.startsAt,
      doctor: s.doctor,
      clinic: toClinicView(s.clinic),
      kind,
    });
    return [
      ...others.sort((a, b) => gap(a) - gap(b) || a.startsAt.getTime() - b.startsAt.getTime()).slice(0, 3).map((s) => view(s, 'OTHER_DOCTOR')),
      ...later.map((s) => view(s, 'SAME_DOCTOR_LATER')),
    ];
  }

  private async myClinicsInDepartment(staffId: string, departmentId: string): Promise<string[]> {
    const rows = await this.prisma.staffClinic.findMany({ where: { staffId, clinic: { departmentId } }, select: { clinicId: true } });
    return rows.map((r) => r.clinicId);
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
