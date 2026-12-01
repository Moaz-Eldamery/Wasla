import { Injectable } from '@nestjs/common';
import { publishEvent } from '../../events/outbox.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { ApiError, notFound } from '../../shared/api-error.js';
import { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import { PrismaService } from '../../shared/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { appointmentSelect, toAppointmentView, type AppointmentView } from './appointment.views.js';
import { HOLDS_SLOT, isUniqueViolation } from './appointments.service.js';
import type { BookReferralDto, ReferralDto } from './dto/referral.dto.js';
import { linkFollowUp } from './follow-ups.service.js';

export type ReferralStatus = 'PENDING' | 'BOOKED' | 'COMPLETED' | 'CANCELLED' | 'PATIENT_CANCELLED';

/**
 * Waiting for reception: nothing booked yet, or the patient cancelled the visit booked for it
 * (KAN-25). Staff cancelling the slot or a no-show unlink the visit instead, so a linked
 * cancelled visit always means the patient cancelled it.
 */
const TO_BOOK = {
  cancelledAt: null,
  OR: [{ bookedAppointmentId: null }, { bookedAppointment: { status: 'CANCELLED' } }],
} satisfies Prisma.ReferralWhereInput;

/** `Referral` in the contract. `reason` is null for receptionists, who see no medical details. */
export interface ReferralView {
  id: string;
  appointmentId: string;
  patient: { id: string; name: string };
  fromDoctor: { id: string; name: string };
  fromDepartment: { en: string; ar: string };
  toDepartment: { id: string; name: { en: string; ar: string } };
  reason: string | null;
  status: ReferralStatus;
  createdAt: Date;
  bookedAppointment: { id: string; startsAt: Date; doctorName: string } | null;
}

/** What the referring and receiving doctors see on a visit. */
export interface VisitReferralsView {
  /** Referrals made in this visit. */
  made: ReferralView[];
  /** The referral this visit was booked for, if any, with its reason. */
  bookedFor: ReferralView | null;
}

const referralSelect = {
  id: true,
  appointmentId: true,
  reason: true,
  cancelledAt: true,
  createdAt: true,
  patient: { select: { id: true, name: true } },
  doctor: { select: { id: true, name: true } },
  appointment: { select: { slot: { select: { clinic: { select: { department: { select: { nameEn: true, nameAr: true } } } } } } } },
  department: { select: { id: true, nameEn: true, nameAr: true } },
  bookedAppointment: { select: { id: true, status: true, slot: { select: { startsAt: true, doctor: { select: { name: true } } } } } },
} satisfies Prisma.ReferralSelect;

type ReferralRow = Prisma.ReferralGetPayload<{ select: typeof referralSelect }>;

/** The status, worked out from the referral and the visit booked for it. */
export function referralStatus(r: { cancelledAt: Date | null; bookedAppointment: { status: string } | null }): ReferralStatus {
  if (r.cancelledAt) return 'CANCELLED';
  if (!r.bookedAppointment) return 'PENDING';
  if (r.bookedAppointment.status === 'CANCELLED') return 'PATIENT_CANCELLED';
  return r.bookedAppointment.status === 'COMPLETED' ? 'COMPLETED' : 'BOOKED';
}

function toReferralView(r: ReferralRow, withReason: boolean): ReferralView {
  const from = r.appointment.slot.clinic.department;
  return {
    id: r.id,
    appointmentId: r.appointmentId,
    patient: r.patient,
    fromDoctor: r.doctor,
    fromDepartment: { en: from.nameEn, ar: from.nameAr },
    toDepartment: { id: r.department.id, name: { en: r.department.nameEn, ar: r.department.nameAr } },
    reason: withReason ? r.reason : null,
    status: referralStatus(r),
    createdAt: r.createdAt,
    bookedAppointment: r.bookedAppointment && {
      id: r.bookedAppointment.id,
      startsAt: r.bookedAppointment.slot.startsAt,
      doctorName: r.bookedAppointment.slot.doctor.name,
    },
  };
}

/**
 * Internal referrals (KAN-58). A doctor refers the patient from their visit
 * to another clinical department; receptionists of that department book the
 * patient a visit there; the receiving doctor sees the reason.
 */
@Injectable()
export class ReferralsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  /** By the visit's own doctor, while the visit is in consultation or completed. */
  async create(caller: Caller, appointmentId: string, input: ReferralDto): Promise<ReferralView> {
    const visit = await this.ownVisit(caller, appointmentId, 'referral.create');
    if (visit.status !== 'IN_CONSULTATION' && visit.status !== 'COMPLETED') {
      throw new ApiError(409, 'INVALID_TRANSITION', 'A referral can be made once the patient is with you.');
    }
    const department = await this.prisma.department.findFirst({
      where: { id: input.departmentId, kind: 'CLINICAL', active: true },
      select: { id: true },
    });
    if (!department || department.id === visit.slot.clinic.departmentId) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'Choose another active clinical department.', [
        { field: 'departmentId', problem: 'must be another active clinical department' },
      ]);
    }
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.referral.create({
        data: { appointmentId, patientId: visit.patientId, doctorId: caller.id, departmentId: input.departmentId, reason: input.reason },
        select: referralSelect,
      });
      await this.record(caller, 'referral.create', row.id, tx, { departmentId: input.departmentId });
      return toReferralView(row, true);
    });
  }

  /**
   * The visit's referrals for its own doctor: those made in it, and the one
   * it was booked for (with the referring doctor's reason).
   */
  async forVisit(caller: Caller, appointmentId: string): Promise<VisitReferralsView> {
    await this.ownVisit(caller, appointmentId, 'referral.read');
    const [made, bookedFor] = await Promise.all([
      this.prisma.referral.findMany({ where: { appointmentId }, orderBy: { createdAt: 'desc' }, select: referralSelect }),
      this.prisma.referral.findUnique({ where: { bookedAppointmentId: appointmentId }, select: referralSelect }),
    ]);
    await this.audit.record({ caller, action: 'referral.read', entityType: 'appointment', entityId: appointmentId, outcome: 'SUCCESS' });
    return { made: made.map((r) => toReferralView(r, true)), bookedFor: bookedFor && toReferralView(bookedFor, true) };
  }

  /** By the referring doctor, while nothing is booked for it (or the patient cancelled that visit). */
  async cancel(caller: Caller, referralId: string, now: Date = new Date()): Promise<ReferralView> {
    const referral = await this.prisma.referral.findUnique({ where: { id: referralId }, select: { doctorId: true } });
    if (!referral || referral.doctorId !== caller.id) throw await this.denied(caller, 'referral.cancel', referralId);
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.referral.updateMany({
        where: { id: referralId, ...TO_BOOK },
        data: { cancelledAt: now },
      });
      if (count === 0) throw new ApiError(409, 'INVALID_TRANSITION', 'Only a referral that is not booked yet can be cancelled.');
      await this.record(caller, 'referral.cancel', referralId, tx);
      return toReferralView(await tx.referral.findUniqueOrThrow({ where: { id: referralId }, select: referralSelect }), true);
    });
  }

  /**
   * Referrals to book (pending, or the patient cancelled the visit booked for
   * them) in the departments of the receptionist's clinics, oldest first. Without the reason: receptionists see no medical details.
   */
  async pendingForReceptionist(caller: Caller): Promise<ReferralView[]> {
    const departments = await this.receptionDepartments(caller.id);
    const rows = await this.prisma.referral.findMany({
      where: { departmentId: { in: departments }, ...TO_BOOK },
      orderBy: { createdAt: 'asc' },
      select: referralSelect,
    });
    await this.audit.record({ caller, action: 'referral.list', outcome: 'SUCCESS' });
    return rows.map((r) => toReferralView(r, false));
  }

  /**
   * Books one of the department's free future slots for the referred patient,
   * by a receptionist of the slot's clinic. Of two simultaneous bookings of the
   * slot exactly one wins; a referral is booked at most once.
   */
  async book(caller: Caller, referralId: string, input: BookReferralDto, now: Date = new Date()): Promise<AppointmentView> {
    const referral = await this.prisma.referral.findUnique({
      where: { id: referralId },
      select: { patientId: true, departmentId: true, cancelledAt: true, bookedAppointmentId: true, bookedAppointment: { select: { status: true } } },
    });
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
    if (!referral || !(await this.receptionDepartments(caller.id)).includes(referral.departmentId)) {
      throw await this.denied(caller, 'referral.book', referralId);
    }
    if (referral.cancelledAt || (referral.bookedAppointmentId && referral.bookedAppointment?.status !== 'CANCELLED')) {
      throw new ApiError(409, 'INVALID_TRANSITION', 'This referral is already booked or cancelled.');
    }
    if (!slot || slot.clinic.departmentId !== referral.departmentId || !(await this.isAssigned(caller.id, slot.clinicId))) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'Choose a free slot in one of your clinics in this department.', [
        { field: 'slotId', problem: 'not a slot of your clinics in the referred department' },
      ]);
    }
    if (slot.appointments.length > 0) throw new ApiError(409, 'SLOT_TAKEN', 'This slot was just booked by someone else.');
    if (slot.status !== 'OPEN' || slot.startsAt <= now || !slot.clinic.active || !slot.clinic.department.active || !slot.doctor.active) {
      throw new ApiError(409, 'SLOT_UNAVAILABLE', 'This slot can no longer be booked.');
    }

    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const created = await tx.appointment.create({
          data: { patientId: referral.patientId, slotId: input.slotId },
          select: appointmentSelect,
        });
        // Only if nobody booked it in between: still unlinked, or still linked to the visit the patient cancelled.
        const { count } = await tx.referral.updateMany({
          where: { id: referralId, cancelledAt: null, bookedAppointmentId: referral.bookedAppointmentId },
          data: { bookedAppointmentId: created.id },
        });
        if (count === 0) throw new ApiError(409, 'INVALID_TRANSITION', 'This referral was just booked or cancelled.');
        await linkFollowUp(tx, referral.patientId, slot.doctorId, created.id);
        await publishEvent(tx, { type: 'appointment.changed', appointmentId: created.id });
        await this.notifications.confirmed(tx, created);
        await this.audit.record(
          { caller, action: 'appointment.book', entityType: 'appointment', entityId: created.id, outcome: 'SUCCESS', details: { slotId: input.slotId, referralId } },
          tx,
        );
        await this.record(caller, 'referral.book', referralId, tx, { appointmentId: created.id });
        return created;
      });
      return toAppointmentView(row);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ApiError(409, 'SLOT_TAKEN', 'This slot was just booked by someone else.');
      throw error;
    }
  }

  // ---------------------------------------------------------------- helpers

  /** The visit, if the caller is its doctor and works in its clinic; otherwise "not found", audited. */
  private async ownVisit(caller: Caller, appointmentId: string, action: string) {
    const visit = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: { status: true, patientId: true, slot: { select: { doctorId: true, clinicId: true, clinic: { select: { departmentId: true } } } } },
    });
    if (!visit || visit.slot.doctorId !== caller.id || !(await this.isAssigned(caller.id, visit.slot.clinicId))) {
      await this.audit.record({ caller, action, entityType: 'appointment', entityId: appointmentId, outcome: 'DENIED' });
      throw notFound();
    }
    return visit;
  }

  /** The departments of the clinics this staff member is assigned to. */
  private async receptionDepartments(staffId: string): Promise<string[]> {
    const rows = await this.prisma.staffClinic.findMany({
      where: { staffId },
      select: { clinic: { select: { departmentId: true } } },
    });
    return [...new Set(rows.map((r) => r.clinic.departmentId))];
  }

  private async isAssigned(staffId: string, clinicId: string): Promise<boolean> {
    const row = await this.prisma.staffClinic.findUnique({
      where: { staffId_clinicId: { staffId, clinicId } },
      select: { clinicId: true },
    });
    return row !== null;
  }

  private async denied(caller: Caller, action: string, referralId: string): Promise<ApiError> {
    await this.audit.record({ caller, action, entityType: 'referral', entityId: referralId, outcome: 'DENIED' });
    return notFound();
  }

  private record(caller: Caller, action: string, referralId: string, tx: Prisma.TransactionClient, details?: Record<string, string>) {
    return this.audit.record(
      { caller, action, entityType: 'referral', entityId: referralId, outcome: 'SUCCESS', ...(details && { details }) },
      tx,
    );
  }
}
