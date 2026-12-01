// What the queue endpoints return (QueueBoard, QueueItem and QueuePosition in
// contracts/openapi.yaml), and the Prisma select that loads a queue item.
import type { Prisma } from '../../generated/prisma/client.js';
import type { AppointmentStatus } from '../../generated/prisma/enums.js';
import type { AppointmentView } from '../appointments/appointments.service.js';

/** No medical details: receptionists see the board too. */
export interface QueueItemView {
  appointmentId: string;
  patientName: string;
  doctorId: string;
  doctorName: string;
  checkedInAt: Date;
  startedAt: Date | null;
  /** When a receptionist moved them to the front of the line (KAN-55), and why. */
  movedUpAt: Date | null;
  moveUpReason: string | null;
}

export interface QueueBoardView {
  clinicId: string;
  waiting: QueueItemView[];
  inConsultation: QueueItemView[];
}

export interface QueuePositionView {
  appointmentId: string;
  status: AppointmentStatus;
  peopleAhead: number | null;
  /** Always shown as an estimate: the learned model's, or peopleAhead × the doctor's average visit length. */
  estimatedWaitMinutes: number | null;
  /** Which estimate it is (KAN-47); null when there is none. */
  estimateSource: 'SIMPLE' | 'LEARNED' | null;
}

/** What the desk prints for a walk-in (`WalkInTicket`). */
export interface WalkInTicketView {
  appointment: AppointmentView;
  /** Place in the doctor's line in this clinic: 1 is next. */
  queueNumber: number;
  peopleAhead: number;
}

export const queueItemSelect = {
  id: true,
  checkedInAt: true,
  startedAt: true,
  movedUpAt: true,
  moveUpReason: true,
  patient: { select: { name: true } },
  slot: { select: { doctor: { select: { id: true, name: true } } } },
} satisfies Prisma.AppointmentSelect;

type QueueItemRow = Prisma.AppointmentGetPayload<{
  select: typeof queueItemSelect;
}>;

export function toQueueItemView(a: QueueItemRow): QueueItemView {
  return {
    appointmentId: a.id,
    patientName: a.patient.name,
    doctorId: a.slot.doctor.id,
    doctorName: a.slot.doctor.name,
    // Only checked-in and in-consultation appointments are on the board, and both have it.
    checkedInAt: a.checkedInAt!,
    startedAt: a.startedAt,
    movedUpAt: a.movedUpAt,
    moveUpReason: a.moveUpReason,
  };
}
