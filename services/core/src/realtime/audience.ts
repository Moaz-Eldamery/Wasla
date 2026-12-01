import type { LiveEvent } from '../events/outbox.js';
import type { PrismaService } from '../shared/prisma.service.js';

/** The room every staff member assigned to a clinic joins. */
export const clinicRoom = (clinicId: string) => `clinic:${clinicId}`;
/** The room a patient's own screens join. */
export const patientRoom = (patientId: string) => `patient:${patientId}`;

/** What a screen is told: only that something changed, and which of its own records. */
export interface LiveMessage {
  room: string;
  payload: {
    type: LiveEvent['type'] | 'queue.changed';
    appointmentId?: string;
    testId?: string;
    clinicId?: string;
    notificationId?: string;
  };
}

/**
 * Who hears about an event:
 * - staff of the clinics involved (the appointment's clinic; for a test, its lab clinic too),
 * - the patient whose record it is,
 * - for an appointment, the other patients waiting in the same doctor's line in
 *   that clinic, whose place may have moved. They're told only "queue.changed",
 *   with no one else's ID.
 */
export async function audienceOf(prisma: PrismaService, event: LiveEvent): Promise<LiveMessage[]> {
  switch (event.type) {
    case 'notifications.changed':
      return [{ room: patientRoom(event.patientId), payload: { type: event.type } }];
    case 'slots.changed':
      return [{ room: clinicRoom(event.clinicId), payload: { type: event.type, clinicId: event.clinicId } }];

    case 'notification.changed':
      return [{
        room: patientRoom(event.patientId),
        payload: { type: event.type, notificationId: event.notificationId },
      }];

    case 'test.changed': {
      const test = await prisma.testOrder.findUnique({
        where: { id: event.testId },
        select: { clinicId: true, appointment: { select: { id: true, patientId: true, slot: { select: { clinicId: true } } } } },
      });
      if (!test) return [];
      const payload = { type: event.type, testId: event.testId, appointmentId: test.appointment.id };
      const rooms = new Set([clinicRoom(test.clinicId), clinicRoom(test.appointment.slot.clinicId), patientRoom(test.appointment.patientId)]);
      return [...rooms].map((room) => ({ room, payload }));
    }

    case 'appointment.changed': {
      const appointment = await prisma.appointment.findUnique({
        where: { id: event.appointmentId },
        select: { patientId: true, slot: { select: { clinicId: true, doctorId: true } } },
      });
      if (!appointment) return [];
      const { clinicId, doctorId } = appointment.slot;
      const payload = { type: event.type, appointmentId: event.appointmentId };
      const waiting = await prisma.appointment.findMany({
        where: { status: 'CHECKED_IN', slot: { clinicId, doctorId }, patientId: { not: appointment.patientId } },
        select: { patientId: true },
      });
      return [
        { room: clinicRoom(clinicId), payload },
        { room: patientRoom(appointment.patientId), payload },
        ...[...new Set(waiting.map((w) => w.patientId))].map((id) => ({
          room: patientRoom(id),
          payload: { type: 'queue.changed' as const },
        })),
      ];
    }
  }
}
