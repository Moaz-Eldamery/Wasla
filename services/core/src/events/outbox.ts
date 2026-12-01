import type { Prisma } from '../generated/prisma/client.js';

/**
 * Something changed that open screens should reload (KAN-27). Only IDs: a
 * screen that hears about it asks the API again, which checks who may see
 * what, so nothing private ever travels on the live connection.
 */
export type LiveEvent =
  | { type: 'notifications.changed'; patientId: string }
  /** An appointment was booked, checked in, called, completed, cancelled, moved up or marked a no-show. */
  | { type: 'appointment.changed'; appointmentId: string }
  /** A test was ordered, started, given a result or released. */
  | { type: 'test.changed'; testId: string }
  /** A clinic's slots were added, blocked, opened again or cancelled. */
  | { type: 'slots.changed'; clinicId: string }
  /** A patient's inbox item was created or marked read. */
  | { type: 'notification.changed'; patientId: string; notificationId: string };

/**
 * Saves the event in the caller's transaction, so it exists exactly when the
 * change it describes was committed. The poller delivers it.
 */
export async function publishEvent(
  tx: Prisma.TransactionClient,
  event: LiveEvent,
): Promise<void> {
  const { type, ...payload } = event;
  await tx.outboxEvent.create({ data: { type, payload } });
}
