import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { publishEvent } from '../../events/outbox.js';
import { ApiError, notFound } from '../../shared/api-error.js';
import { AuditService } from '../../shared/audit.service.js';
import { hasRole, type Caller } from '../../shared/caller.js';
import { PrismaService } from '../../shared/prisma.service.js';
import {
  appointmentSelect,
  toAppointmentView,
  type AppointmentView,
} from './appointment.views.js';
import { linkFollowUp } from './follow-ups.service.js';
import { lockSlots } from './slot-locks.js';
import { ownedDependent } from './dependent-access.js';
import { NotificationsService } from '../notifications/notifications.service.js';

const changed = () =>
  new ApiError(
    409,
    'INVALID_TRANSITION',
    'This appointment has changed or has already checked in. Reload and try again.',
  );

/** Patient-owned cancellation and rescheduling; the appointment ID stays stable. */
@Injectable()
export class AppointmentChangesService {
  private readonly logger = new Logger(AppointmentChangesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  cancel(
    caller: Caller,
    appointmentId: string,
    now = new Date(),
  ): Promise<AppointmentView> {
    return this.change(caller, appointmentId, undefined, now);
  }

  reschedule(
    caller: Caller,
    appointmentId: string,
    slotId: string,
    now = new Date(),
  ): Promise<AppointmentView> {
    return this.change(caller, appointmentId, slotId.toLowerCase(), now);
  }

  async cancelForDependent(caller: Caller, dependentId: string, appointmentId: string) {
    const patientId = await ownedDependent(this.prisma, this.audit, caller, dependentId);
    return this.change(caller, appointmentId, undefined, new Date(), patientId);
  }
  async rescheduleForDependent(caller: Caller, dependentId: string, appointmentId: string, slotId: string) {
    const patientId = await ownedDependent(this.prisma, this.audit, caller, dependentId);
    return this.change(caller, appointmentId, slotId.toLowerCase(), new Date(), patientId);
  }

  private async change(
    caller: Caller,
    appointmentId: string,
    targetSlotId: string | undefined,
    now: Date,
    patientId = caller.id,
  ): Promise<AppointmentView> {
    const action = targetSlotId
      ? 'appointment.reschedule'
      : 'appointment.cancel';
    try {
      if (!hasRole(caller, 'PATIENT')) throw notFound();
      // Find the source without selecting another patient's data. We must lock
      // slots before the appointment, the same order as booking/staff changes.
      const initial = await this.prisma.appointment.findFirst({
        where: { id: appointmentId, patientId },
        select: { slotId: true },
      });
      if (!initial) throw notFound();

      return await this.prisma.$transaction(async (db) => {
        await lockSlots(
          db,
          targetSlotId ? [initial.slotId, targetSlotId] : [initial.slotId],
        );
        await db.$queryRaw`SELECT id FROM core.appointments WHERE id = ${appointmentId}::uuid FOR UPDATE`;
        const visit = await db.appointment.findFirst({
          where: { id: appointmentId, patientId },
          select: { ...appointmentSelect, slotId: true },
        });
        if (!visit) throw notFound();
        if (!targetSlotId && visit.status === 'CANCELLED')
          return toAppointmentView(visit);
        if (visit.status !== 'BOOKED') throw changed();
        if (targetSlotId === visit.slotId) return toAppointmentView(visit);
        // A different reschedule won while these locks were being acquired.
        // Its new source slot has not been locked here, so leave it intact.
        if (visit.slotId !== initial.slotId) throw changed();

        let result;
        let newClinicId = visit.slot.clinicId;
        if (targetSlotId) {
          const target = await db.slot.findUnique({
            where: { id: targetSlotId },
            select: {
              doctorId: true,
              clinicId: true,
              status: true,
              startsAt: true,
              clinic: {
                select: {
                  active: true,
                  department: { select: { active: true, kind: true } },
                },
              },
              doctor: { select: { active: true, type: true, roles: true } },
              appointments: {
                where: { status: { not: 'CANCELLED' } },
                select: { id: true },
                take: 1,
              },
            },
          });
          if (target?.appointments.length)
            throw new ApiError(
              409,
              'SLOT_TAKEN',
              'This slot was just booked by someone else.',
            );
          if (
            !target ||
            target.status !== 'OPEN' ||
            target.startsAt <= now ||
            !target.clinic.active ||
            !target.clinic.department.active ||
            target.clinic.department.kind !== 'CLINICAL' ||
            !target.doctor.active ||
            target.doctor.type !== 'STAFF' ||
            !target.doctor.roles.includes('DOCTOR') ||
            !(await db.staffClinic.findUnique({
              where: {
                staffId_clinicId: {
                  staffId: target.doctorId,
                  clinicId: target.clinicId,
                },
              },
              select: { staffId: true },
            }))
          ) {
            throw new ApiError(
              409,
              'SLOT_UNAVAILABLE',
              'This slot can no longer be booked.',
            );
          }
          result = await db.appointment.update({
            where: { id: appointmentId },
            data: { slotId: targetSlotId },
            select: appointmentSelect,
          });
          if (target.doctorId !== visit.slot.doctorId) {
            await db.followUpRequest.updateMany({
              where: { bookedAppointmentId: appointmentId },
              data: { bookedAppointmentId: null },
            });
          }
          const linked = await db.followUpRequest.findUnique({
            where: { bookedAppointmentId: appointmentId },
            select: { id: true },
          });
          if (!linked)
            await linkFollowUp(db, patientId, target.doctorId, appointmentId);
          newClinicId = target.clinicId;
          await this.notifications.confirmed(db, result);
        } else {
          result = await db.appointment.update({
            where: { id: appointmentId },
            data: { status: 'CANCELLED', cancelledAt: now, cancelReason: null },
            select: appointmentSelect,
          });
          await db.followUpRequest.updateMany({
            where: { bookedAppointmentId: appointmentId },
            data: { bookedAppointmentId: null },
          });
          await this.notifications.cancelled(db, appointmentId);
        }
        await publishEvent(db, { type: 'appointment.changed', appointmentId });
        for (const clinicId of new Set([visit.slot.clinicId, newClinicId])) {
          await publishEvent(db, { type: 'slots.changed', clinicId });
        }
        await this.audit.record(
          {
            caller,
            action,
            entityType: 'appointment',
            entityId: appointmentId,
            outcome: 'SUCCESS',
            details: {
              by: patientId === caller.id ? 'patient' : 'caregiver',
              fromSlotId: visit.slotId,
              ...(targetSlotId ? { toSlotId: targetSlotId } : {}),
            },
          },
          db,
        );
        return toAppointmentView(result);
      });
    } catch (error) {
      const response =
        error instanceof ApiError
          ? error
          : error instanceof Prisma.PrismaClientKnownRequestError &&
              error.code === 'P2002'
            ? new ApiError(
                409,
                'SLOT_TAKEN',
                'This slot was just booked by someone else.',
              )
            : null;
      if (response) {
        // Record denials/failures after rollback so the transaction cannot erase
        // them or require a second pool connection while holding its locks.
        try {
          await this.audit.record({
            caller,
            action,
            entityType: 'appointment',
            entityId: appointmentId,
            outcome: response.getStatus() === 404 ? 'DENIED' : 'FAILED',
            details: { code: response.code },
          });
        } catch {
          this.logger.error('Appointment change audit failed.');
          throw new ApiError(500, 'INTERNAL', 'Something went wrong.');
        }
        throw response;
      }
      this.logger.error('Appointment change failed.');
      throw new ApiError(500, 'INTERNAL', 'Something went wrong.');
    }
  }
}
