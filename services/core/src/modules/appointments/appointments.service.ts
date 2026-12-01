import { Injectable, Logger } from '@nestjs/common';
import { publishEvent } from '../../events/outbox.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { DepartmentKind } from '../../generated/prisma/enums.js';
import { ApiError, notFound } from '../../shared/api-error.js';
import { AuditService } from '../../shared/audit.service.js';
import {
  addDays,
  cairoDayRange,
  cairoToday,
  daysBetween,
  startOfCairoDay,
} from '../../shared/cairo-time.js';
import { hasRole, type Caller } from '../../shared/caller.js';
import {
  clinicSelect,
  toClinicView,
  type ClinicView,
} from '../../shared/clinic.views.js';
import { PrismaService } from '../../shared/prisma.service.js';
import {
  appointmentSelect,
  slotSelect,
  toAppointmentView,
  toSlotView,
  type AppointmentRow,
  type AppointmentView,
  type DepartmentView,
  type DoctorView,
  type SlotView,
} from './appointment.views.js';
import { linkFollowUp } from './follow-ups.service.js';
import { lockSlots } from './slot-locks.js';
import { ownedDependent } from './dependent-access.js';
import { NotificationsService } from '../notifications/notifications.service.js';

export type { AppointmentView } from './appointment.views.js';

/** Default and longest window for browsing free slots, in Cairo days. */
const DEFAULT_SLOT_DAYS = 14;
const MAX_SLOT_DAYS = 31;

/** An appointment holds its slot unless it was cancelled. */
export const HOLDS_SLOT = { status: { not: 'CANCELLED' } } satisfies Prisma.AppointmentWhereInput;

/** Upcoming = still booked and not over yet, or the patient is at the hospital now. */
function upcoming(now: Date): Prisma.AppointmentWhereInput {
  return {
    OR: [
      { status: { in: ['CHECKED_IN', 'IN_CONSULTATION'] } },
      { status: 'BOOKED', slot: { endsAt: { gt: now } } },
    ],
  };
}

export interface BookingResult {
  appointment: AppointmentView;
  /** False when the caller already held this slot (a retried request). */
  created: boolean;
}

/**
 * IAppointments: slots and bookings. Other modules use this service, never
 * the module's internals.
 */
@Injectable()
export class AppointmentsService {
  private readonly logger = new Logger(AppointmentsService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  // ---------------------------------------------------------------- browsing

  async listDepartments(kind?: DepartmentKind): Promise<DepartmentView[]> {
    const rows = await this.prisma.department.findMany({
      where: { active: true, kind },
      select: {
        id: true,
        kind: true,
        nameAr: true,
        nameEn: true,
        clinics: {
          where: { active: true },
          select: clinicSelect,
          orderBy: { nameEn: 'asc' },
        },
      },
      orderBy: { nameEn: 'asc' },
    });
    return rows.map((d) => ({
      id: d.id,
      kind: d.kind,
      name: { ar: d.nameAr, en: d.nameEn },
      clinics: d.clinics.map(toClinicView),
    }));
  }

  /** Active doctors assigned to the department's active clinics. */
  async listDepartmentDoctors(departmentId: string): Promise<DoctorView[]> {
    const department = await this.prisma.department.findFirst({
      where: { id: departmentId, active: true },
      select: { id: true },
    });
    if (!department) throw notFound();

    const assignments = await this.prisma.staffClinic.findMany({
      where: {
        clinic: { departmentId, active: true },
        staff: { active: true, roles: { has: 'DOCTOR' } },
      },
      select: {
        staff: { select: { id: true, name: true } },
        clinic: { select: clinicSelect },
      },
    });

    const doctors = new Map<string, DoctorView>();
    for (const { staff, clinic } of assignments) {
      const doctor = doctors.get(staff.id) ?? { ...staff, clinics: [] };
      doctor.clinics.push(toClinicView(clinic));
      doctors.set(staff.id, doctor);
    }
    return [...doctors.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Free slots: open, in the future, in an active clinic, and not held by
   * an appointment. `from` and `to` are Cairo days, both included.
   */
  async listFreeSlots(
    doctorId: string,
    from?: string,
    to?: string,
    now: Date = new Date(),
  ): Promise<SlotView[]> {
    const firstDay = from ?? cairoToday(now);
    const lastDay = to ?? addDays(firstDay, DEFAULT_SLOT_DAYS - 1);
    const span = daysBetween(firstDay, lastDay);
    if (span < 0 || span >= MAX_SLOT_DAYS) {
      throw new ApiError(
        400,
        'VALIDATION_FAILED',
        `\`to\` must be on or after \`from\`, and at most ${MAX_SLOT_DAYS - 1} days later.`,
        [{ field: 'to', problem: 'out of range' }],
      );
    }

    const doctor = await this.prisma.account.findFirst({
      where: { id: doctorId, active: true, roles: { has: 'DOCTOR' } },
      select: { id: true },
    });
    if (!doctor) throw notFound();

    const start = startOfCairoDay(firstDay);
    const slots = await this.prisma.slot.findMany({
      where: {
        doctorId,
        status: 'OPEN',
        startsAt: {
          gte: start > now ? start : now,
          lt: startOfCairoDay(addDays(lastDay, 1)),
        },
        // Bookable only while the clinic and its department are both active.
        clinic: { active: true, department: { active: true } },
        appointments: { none: HOLDS_SLOT },
      },
      select: slotSelect,
      orderBy: { startsAt: 'asc' },
    });
    return slots.map(toSlotView);
  }

  // ---------------------------------------------------------------- booking

  /**
   * Books a slot for the calling patient. The database allows one active
   * appointment per slot, so of two simultaneous bookings exactly one wins
   * and the other gets SLOT_TAKEN. Retrying a booking the caller already
   * holds returns it again.
   */
  async book(
    caller: Caller,
    slotId: string,
    now: Date = new Date(),
  ): Promise<BookingResult> {
    return this.bookPatient(caller, caller.id, slotId, now);
  }

  async bookForDependent(caller: Caller, dependentId: string, slotId: string, now = new Date()) {
    const patientId = await ownedDependent(this.prisma, this.audit, caller, dependentId);
    return this.bookPatient(caller, patientId, slotId, now);
  }

  async listForDependent(caller: Caller, dependentId: string) {
    const patientId = await ownedDependent(this.prisma, this.audit, caller, dependentId);
    return this.prisma.$transaction(async (db) => {
      const rows = await db.appointment.findMany({ where: { patientId }, select: appointmentSelect, orderBy: [{ slot: { startsAt: 'desc' } }, { id: 'desc' }] });
      await this.audit.record({ caller, action: 'appointment.read', entityType: 'account', entityId: patientId, outcome: 'SUCCESS' }, db);
      return rows.map(toAppointmentView);
    });
  }

  private async bookPatient(caller: Caller, patientId: string, slotId: string, now: Date): Promise<BookingResult> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockSlots(tx, [slotId]);
        const slot = await tx.slot.findUnique({
          where: { id: slotId },
          select: {
            status: true,
            startsAt: true,
            doctorId: true,
            clinic: {
              select: {
                active: true,
                department: { select: { active: true } },
              },
            },
            doctor: { select: { active: true } },
            appointments: {
              where: HOLDS_SLOT,
              select: { id: true, patientId: true },
            },
          },
        });
        if (!slot) throw notFound();

        const holder = slot.appointments[0];
        if (holder) {
          if (holder.patientId !== patientId)
            throw new ApiError(
              409,
              'SLOT_TAKEN',
              'This slot was just booked by someone else.',
            );
          const held = await tx.appointment.findUniqueOrThrow({
            where: { id: holder.id },
            select: appointmentSelect,
          });
          return { appointment: toAppointmentView(held), created: false };
        }

        if (
          slot.status !== 'OPEN' ||
          slot.startsAt <= now ||
          !slot.clinic.active ||
          !slot.clinic.department.active ||
          !slot.doctor.active
        ) {
          throw new ApiError(
            409,
            'SLOT_UNAVAILABLE',
            'This slot can no longer be booked.',
          );
        }

        const created = await tx.appointment.create({
          data: { patientId, slotId },
          select: appointmentSelect,
        });
        await linkFollowUp(tx, patientId, slot.doctorId, created.id);
        await this.notifications.confirmed(tx, created);
        await publishEvent(tx, {
          type: 'appointment.changed',
          appointmentId: created.id,
        });
        await this.audit.record(
          {
            caller,
            action: 'appointment.book',
            entityType: 'appointment',
            entityId: created.id,
            outcome: 'SUCCESS',
            details: { slotId, ...(patientId !== caller.id ? { dependentId: patientId } : {}) },
          },
          tx,
        );
        return { appointment: toAppointmentView(created), created: true };
      });
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === 'SLOT_TAKEN' || error.code === 'SLOT_UNAVAILABLE')
      ) {
        await this.recordFailedBooking(caller, slotId, error.code);
      }
      // Lost the race: someone's booking committed between our read and insert.
      if (isUniqueViolation(error)) {
        const winner = await this.prisma.appointment.findFirst({
          where: { slotId, ...HOLDS_SLOT },
          select: { id: true, patientId: true },
        });
        if (winner) return this.alreadyHeld(caller, slotId, winner, patientId);
      }
      throw error;
    }
  }

  /**
   * A walk-in (KAN-37): a receptionist of the clinic books one of today's
   * slots there for a patient at the desk and checks them in at once. The
   * slot must be open, free and not over yet (it may have started). One
   * transaction, audited as a booking and a check-in.
   */
  async bookWalkIn(
    caller: Caller,
    clinicId: string,
    input: { patientId: string; slotId: string },
    now: Date = new Date(),
  ): Promise<AppointmentView> {
    if (!(await this.isAssigned(caller.id, clinicId))) {
      await this.audit.record({
        caller,
        action: 'appointment.walk_in',
        entityType: 'clinic',
        entityId: clinicId,
        outcome: 'DENIED',
      });
      throw notFound();
    }
    const patient = await this.prisma.account.findFirst({
      where: { id: input.patientId, type: 'PATIENT', active: true },
      select: { id: true },
    });
    if (!patient) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'No such patient.', [
        { field: 'patientId', problem: 'not found' },
      ]);
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockSlots(tx, [input.slotId]);
        const slot = await tx.slot.findFirst({
          where: { id: input.slotId, clinicId },
          select: {
            status: true,
            startsAt: true,
            endsAt: true,
            doctorId: true,
            clinic: {
              select: {
                active: true,
                department: { select: { active: true, kind: true } },
              },
            },
            doctor: { select: { active: true, type: true, roles: true } },
            appointments: { where: HOLDS_SLOT, select: { id: true } },
          },
        });
        if (!slot) {
          throw new ApiError(
            400,
            'VALIDATION_FAILED',
            'No such slot in this clinic.',
            [{ field: 'slotId', problem: 'not found' }],
          );
        }
        if (slot.appointments.length > 0) {
          throw new ApiError(
            409,
            'SLOT_TAKEN',
            'This slot was just booked by someone else.',
          );
        }
        if (
          slot.status !== 'OPEN' ||
          slot.endsAt <= now ||
          cairoToday(slot.startsAt) !== cairoToday(now) ||
          !slot.clinic.active ||
          !slot.clinic.department.active ||
          slot.clinic.department.kind !== 'CLINICAL' ||
          !slot.doctor.active ||
          slot.doctor.type !== 'STAFF' ||
          !slot.doctor.roles.includes('DOCTOR') ||
          !(await tx.staffClinic.findUnique({
            where: { staffId_clinicId: { staffId: slot.doctorId, clinicId } },
            select: { staffId: true },
          }))
        ) {
          throw new ApiError(
            409,
            'SLOT_UNAVAILABLE',
            'A walk-in needs an open slot today that is not over yet.',
          );
        }

        const created = await tx.appointment.create({
          data: {
            patientId: patient.id,
            slotId: input.slotId,
            status: 'CHECKED_IN',
            bookedAt: now,
            checkedInAt: now,
          },
          select: appointmentSelect,
        });
        await linkFollowUp(tx, patient.id, slot.doctorId, created.id);
        await this.notifications.confirmed(tx, created);
        await this.notifications.queueChanged(tx, clinicId, slot.doctorId);
        await publishEvent(tx, {
          type: 'appointment.changed',
          appointmentId: created.id,
        });
        for (const action of ['appointment.book', 'appointment.check_in']) {
          await this.audit.record(
            {
              caller,
              action,
              entityType: 'appointment',
              entityId: created.id,
              outcome: 'SUCCESS',
              details: { slotId: input.slotId, walkIn: true },
            },
            tx,
          );
        }
        return toAppointmentView(created);
      });
    } catch (error) {
      const response = isUniqueViolation(error)
        ? new ApiError(409, 'SLOT_TAKEN', 'This slot was just booked by someone else.')
        : error instanceof ApiError ? error : null;
      if (response) {
        if (response.code === 'SLOT_TAKEN' || response.code === 'SLOT_UNAVAILABLE') {
          try {
            await this.recordFailedBooking(caller, input.slotId, response.code);
          } catch {
            this.logger.error('Walk-in booking audit failed.');
            throw new ApiError(500, 'INTERNAL', 'Something went wrong.');
          }
        }
        throw response;
      }
      this.logger.error('Walk-in booking failed.');
      throw new ApiError(500, 'INTERNAL', 'Something went wrong.');
    }
  }

  private async alreadyHeld(
    caller: Caller,
    slotId: string,
    holder: { id: string; patientId: string },
    patientId = caller.id,
  ): Promise<BookingResult> {
    if (holder.patientId === patientId) {
      const row = await this.prisma.appointment.findUniqueOrThrow({
        where: { id: holder.id },
        select: appointmentSelect,
      });
      return { appointment: toAppointmentView(row), created: false };
    }
    await this.recordFailedBooking(caller, slotId, 'SLOT_TAKEN');
    throw new ApiError(409, 'SLOT_TAKEN', 'This slot was just booked by someone else.');
  }

  private recordFailedBooking(
    caller: Caller,
    slotId: string,
    reason: 'SLOT_TAKEN' | 'SLOT_UNAVAILABLE',
  ): Promise<void> {
    return this.audit.record({
      caller,
      action: 'appointment.book',
      entityType: 'slot',
      entityId: slotId,
      outcome: 'FAILED',
      details: { reason },
    });
  }

  // ---------------------------------------------------------------- viewing

  /** The calling patient's own appointments. */
  async listMine(
    caller: Caller,
    when: 'upcoming' | 'past' = 'upcoming',
    now: Date = new Date(),
  ): Promise<AppointmentView[]> {
    const rows = await this.prisma.appointment.findMany({
      where:
        when === 'upcoming'
          ? { patientId: caller.id, ...upcoming(now) }
          : { patientId: caller.id, NOT: upcoming(now) },
      select: appointmentSelect,
      orderBy: { slot: { startsAt: when === 'upcoming' ? 'asc' : 'desc' } },
    });
    return rows.map(toAppointmentView);
  }

  /**
   * One appointment, for its patient, its doctor, or a receptionist of its
   * clinic. Anyone else gets "not found", and the attempt is audited.
   */
  async getOne(caller: Caller, appointmentId: string): Promise<AppointmentView> {
    const row = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: appointmentSelect,
    });
    if (!row) throw notFound();

    if (!(await this.canSee(caller, row))) {
      await this.audit.record({
        caller,
        action: 'appointment.read',
        entityType: 'appointment',
        entityId: appointmentId,
        outcome: 'DENIED',
      });
      throw notFound();
    }
    return toAppointmentView(row);
  }

  /**
   * One appointment as the contract shows it, with no access check: for
   * other modules that have already checked the caller (IQueue).
   */
  async view(appointmentId: string): Promise<AppointmentView> {
    const row = await this.prisma.appointment.findUniqueOrThrow({
      where: { id: appointmentId },
      select: appointmentSelect,
    });
    return toAppointmentView(row);
  }

  private async canSee(caller: Caller, row: AppointmentRow): Promise<boolean> {
    if (hasRole(caller, 'PATIENT')) return row.patientId === caller.id;
    if (hasRole(caller, 'DOCTOR') && row.slot.doctorId === caller.id) return true;
    return (
      hasRole(caller, 'RECEPTIONIST') &&
      (await this.isAssigned(caller.id, row.slot.clinicId))
    );
  }

  /** The clinics a staff member is assigned to. */
  async listMyClinics(caller: Caller): Promise<ClinicView[]> {
    const rows = await this.prisma.staffClinic.findMany({
      where: { staffId: caller.id, clinic: { active: true } },
      select: { clinic: { select: clinicSelect } },
      orderBy: { clinic: { nameEn: 'asc' } },
    });
    return rows.map((r) => toClinicView(r.clinic));
  }

  /**
   * A clinic's appointments for one Cairo day (default today), for a
   * receptionist assigned to it. Cancelled ones are left out.
   */
  async listClinicDay(
    caller: Caller,
    clinicId: string,
    day?: string,
    now: Date = new Date(),
  ): Promise<AppointmentView[]> {
    if (!(await this.isAssigned(caller.id, clinicId))) {
      await this.audit.record({
        caller,
        action: 'clinic.appointments.read',
        entityType: 'clinic',
        entityId: clinicId,
        outcome: 'DENIED',
      });
      throw notFound();
    }

    const { start, end } = cairoDayRange(day ?? cairoToday(now));
    const rows = await this.prisma.appointment.findMany({
      where: { ...HOLDS_SLOT, slot: { clinicId, startsAt: { gte: start, lt: end } } },
      select: appointmentSelect,
      orderBy: { slot: { startsAt: 'asc' } },
    });
    return rows.map(toAppointmentView);
  }

  /**
   * The calling doctor's own appointments for one Cairo day (default today),
   * in every clinic they work in. Cancelled ones are left out.
   */
  async listDoctorDay(
    caller: Caller,
    day?: string,
    now: Date = new Date(),
  ): Promise<AppointmentView[]> {
    const { start, end } = cairoDayRange(day ?? cairoToday(now));
    const rows = await this.prisma.appointment.findMany({
      where: {
        ...HOLDS_SLOT,
        slot: { doctorId: caller.id, startsAt: { gte: start, lt: end } },
      },
      select: appointmentSelect,
      orderBy: [{ slot: { startsAt: 'asc' } }, { id: 'asc' }],
    });
    return rows.map(toAppointmentView);
  }

  private async isAssigned(staffId: string, clinicId: string): Promise<boolean> {
    const assignment = await this.prisma.staffClinic.findUnique({
      where: { staffId_clinicId: { staffId, clinicId } },
      select: { clinicId: true },
    });
    return assignment !== null;
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
  );
}
