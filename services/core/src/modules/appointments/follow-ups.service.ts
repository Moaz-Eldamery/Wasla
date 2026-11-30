import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { ApiError, notFound } from '../../shared/api-error.js';
import { AuditService } from '../../shared/audit.service.js';
import { addDays, cairoToday } from '../../shared/cairo-time.js';
import type { Caller } from '../../shared/caller.js';
import { PrismaService } from '../../shared/prisma.service.js';

/** A follow-up request as the contract shows it (`FollowUp`). */
export interface FollowUpView {
  id: string;
  appointmentId: string;
  patient: { id: string; name: string };
  doctor: { id: string; name: string };
  /** Cairo day the patient should come back by, `YYYY-MM-DD`. */
  dueOn: string;
  note: string | null;
  createdAt: Date;
  /** The visit the patient booked for it, or null while it is still pending. */
  bookedAppointment: { id: string; startsAt: Date } | null;
}

export const followUpSelect = {
  id: true,
  appointmentId: true,
  dueOn: true,
  note: true,
  createdAt: true,
  patient: { select: { id: true, name: true } },
  doctor: { select: { id: true, name: true } },
  bookedAppointment: { select: { id: true, slot: { select: { startsAt: true } } } },
} satisfies Prisma.FollowUpRequestSelect;

type FollowUpRow = Prisma.FollowUpRequestGetPayload<{ select: typeof followUpSelect }>;

export function toFollowUpView(f: FollowUpRow): FollowUpView {
  return {
    id: f.id,
    appointmentId: f.appointmentId,
    patient: f.patient,
    doctor: f.doctor,
    dueOn: f.dueOn.toISOString().slice(0, 10),
    note: f.note,
    createdAt: f.createdAt,
    bookedAppointment: f.bookedAppointment
      ? { id: f.bookedAppointment.id, startsAt: f.bookedAppointment.slot.startsAt }
      : null,
  };
}

/**
 * Marks the patient's oldest pending follow-up with this doctor as booked by
 * `appointmentId`. Called inside the booking transaction.
 */
export async function linkFollowUp(
  tx: Prisma.TransactionClient,
  patientId: string,
  doctorId: string,
  appointmentId: string,
): Promise<void> {
  const pending = await tx.followUpRequest.findFirst({
    where: { patientId, doctorId, bookedAppointmentId: null, appointmentId: { not: appointmentId } },
    orderBy: [{ dueOn: 'asc' }, { createdAt: 'asc' }],
    select: { id: true },
  });
  if (!pending) return;
  await tx.followUpRequest.updateMany({
    where: { id: pending.id, bookedAppointmentId: null },
    data: { bookedAppointmentId: appointmentId },
  });
}

/**
 * Follow-ups (KAN-40, KAN-43): the doctor asks the patient to come back in
 * about N weeks. The request stays pending until the patient books with the
 * same doctor; booking links it (see `linkFollowUp`).
 */
@Injectable()
export class FollowUpsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Creates the visit's follow-up request, or changes it while it is still
   * pending. Only the visit's own doctor, once the visit has started.
   */
  async request(
    caller: Caller,
    appointmentId: string,
    input: { weeks: number; note?: string },
  ): Promise<FollowUpView> {
    const visit = await this.ownVisit(caller, appointmentId, 'follow_up.request');
    if (visit.status !== 'IN_CONSULTATION' && visit.status !== 'COMPLETED') {
      throw new ApiError(409, 'INVALID_TRANSITION', 'A follow-up can only be requested once the visit has started.');
    }

    const dueOn = new Date(`${addDays(cairoToday(visit.slot.startsAt), input.weeks * 7)}T00:00:00Z`);
    const note = input.note?.trim() || null;

    const row = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.followUpRequest.findUnique({
        where: { appointmentId },
        select: { id: true, bookedAppointmentId: true },
      });
      if (existing?.bookedAppointmentId) {
        throw new ApiError(409, 'INVALID_TRANSITION', 'The patient has already booked this follow-up.');
      }
      const saved = existing
        ? await tx.followUpRequest.update({ where: { id: existing.id }, data: { dueOn, note }, select: followUpSelect })
        : await tx.followUpRequest.create({
            data: { appointmentId, patientId: visit.patientId, doctorId: caller.id, dueOn, note },
            select: followUpSelect,
          });
      await this.audit.record(
        {
          caller,
          action: 'follow_up.request',
          entityType: 'appointment',
          entityId: appointmentId,
          outcome: 'SUCCESS',
          details: { weeks: input.weeks, changed: Boolean(existing) },
        },
        tx,
      );
      return saved;
    });
    return toFollowUpView(row);
  }

  /** The visit's follow-up request, for its doctor; 404 when there is none. */
  async get(caller: Caller, appointmentId: string): Promise<FollowUpView> {
    await this.ownVisit(caller, appointmentId, 'follow_up.read');
    const row = await this.prisma.followUpRequest.findUnique({ where: { appointmentId }, select: followUpSelect });
    if (!row) throw notFound();
    return toFollowUpView(row);
  }

  /** The doctor's follow-ups the patient hasn't booked yet, soonest due first. For IClinical's to-do list. */
  async listPending(doctorId: string): Promise<FollowUpView[]> {
    const rows = await this.prisma.followUpRequest.findMany({
      where: { doctorId, bookedAppointmentId: null },
      select: followUpSelect,
      orderBy: [{ dueOn: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map(toFollowUpView);
  }

  private async ownVisit(caller: Caller, appointmentId: string, action: string) {
    const visit = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: { status: true, patientId: true, slot: { select: { doctorId: true, startsAt: true } } },
    });
    if (!visit) throw notFound();
    if (visit.slot.doctorId !== caller.id) {
      await this.audit.record({ caller, action, entityType: 'appointment', entityId: appointmentId, outcome: 'DENIED' });
      throw notFound();
    }
    return visit;
  }
}
