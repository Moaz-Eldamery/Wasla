// What the schedule endpoints return (ScheduleSlot and CreateSlotsResult in
// contracts/openapi.yaml), and the Prisma select that loads a schedule slot.
// No medical details: receptionists see exactly this.
import type { Prisma } from '../../generated/prisma/client.js';
import type { AppointmentStatus, SlotStatus } from '../../generated/prisma/enums.js';

export interface ScheduleSlotView {
  id: string;
  clinicId: string;
  doctor: { id: string; name: string };
  startsAt: Date;
  endsAt: Date;
  status: SlotStatus;
  /** Why staff blocked or cancelled it; null while open. */
  reason: string | null;
  /** The booking holding the slot (any status but cancelled), or null when free. */
  appointment: {
    id: string;
    status: AppointmentStatus;
    patient: { id: string; name: string };
  } | null;
}

export interface CreateSlotsResultView {
  created: ScheduleSlotView[];
  /** Times left out because they were in the past or overlapped one of the doctor's slots. */
  skipped: number;
}

export const scheduleSlotSelect = {
  id: true,
  clinicId: true,
  startsAt: true,
  endsAt: true,
  status: true,
  statusReason: true,
  doctor: { select: { id: true, name: true } },
  appointments: {
    where: { status: { not: 'CANCELLED' } },
    select: { id: true, status: true, patient: { select: { id: true, name: true } } },
    take: 1,
  },
} satisfies Prisma.SlotSelect;

export type ScheduleSlotRow = Prisma.SlotGetPayload<{ select: typeof scheduleSlotSelect }>;

export function toScheduleSlotView(s: ScheduleSlotRow): ScheduleSlotView {
  return {
    id: s.id,
    clinicId: s.clinicId,
    doctor: s.doctor,
    startsAt: s.startsAt,
    endsAt: s.endsAt,
    status: s.status,
    reason: s.statusReason,
    appointment: s.appointments[0] ?? null,
  };
}
