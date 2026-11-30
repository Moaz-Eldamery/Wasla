import { Injectable } from '@nestjs/common';
import type { AppointmentStatus } from '../../generated/prisma/enums.js';
import { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import { PrismaService } from '../../shared/prisma.service.js';
import { FollowUpsService, type FollowUpView } from '../appointments/follow-ups.service.js';

/** How far back the to-do list looks for visits with unfinished notes. */
export const NOTES_LOOKBACK_DAYS = 30;

export interface ResultToReviewView {
  testId: string;
  testName: string;
  appointmentId: string;
  patientName: string;
  visitStartsAt: Date;
  uploadedAt: Date | null;
  /** The lab flagged it as critical (KAN-56): listed first. */
  urgent: boolean;
  urgentReason: string | null;
}

export interface NotesToFinishView {
  appointmentId: string;
  patientName: string;
  startsAt: Date;
  status: AppointmentStatus;
  /** `NOTES`: nothing saved yet. `SUMMARY`: notes saved, but no summary for the patient. */
  missing: 'NOTES' | 'SUMMARY';
}

export interface DoctorToDoView {
  resultsToReview: ResultToReviewView[];
  notesToFinish: NotesToFinishView[];
  followUps: FollowUpView[];
}

/**
 * The doctor's to-do list (KAN-40, KAN-43): results waiting for their
 * review, visits whose notes aren't finished, and follow-ups the patient
 * hasn't booked yet. Only the calling doctor's own visits.
 */
@Injectable()
export class DoctorToDoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly followUps: FollowUpsService,
  ) {}

  async get(caller: Caller, now: Date = new Date()): Promise<DoctorToDoView> {
    const since = new Date(now.getTime() - NOTES_LOOKBACK_DAYS * 86_400_000);
    const [tests, visits, followUps] = await Promise.all([
      this.prisma.testOrder.findMany({
        where: { status: 'AWAITING_REVIEW', appointment: { slot: { doctorId: caller.id } } },
        select: {
          id: true,
          testName: true,
          appointmentId: true,
          urgent: true,
          urgentReason: true,
          resultFile: { select: { uploadedAt: true } },
          appointment: { select: { patient: { select: { name: true } }, slot: { select: { startsAt: true } } } },
        },
        // Urgent results first (KAN-56), then the oldest order first.
        orderBy: [{ urgent: 'desc' }, { orderedAt: 'asc' }],
      }),
      this.prisma.appointment.findMany({
        where: {
          status: { in: ['IN_CONSULTATION', 'COMPLETED'] },
          slot: { doctorId: caller.id, startsAt: { gte: since } },
        },
        select: {
          id: true,
          status: true,
          patient: { select: { name: true } },
          slot: { select: { startsAt: true } },
          noteVersions: { select: { patientSummary: true }, orderBy: { version: 'desc' }, take: 1 },
        },
        orderBy: { slot: { startsAt: 'asc' } },
      }),
      this.followUps.listPending(caller.id),
    ]);

    await this.audit.record({ caller, action: 'todo.read', entityType: 'account', entityId: caller.id, outcome: 'SUCCESS' });

    const notesToFinish: NotesToFinishView[] = [];
    for (const v of visits) {
      const latest = v.noteVersions[0];
      const missing = !latest ? 'NOTES' : latest.patientSummary?.trim() ? null : 'SUMMARY';
      if (!missing) continue;
      notesToFinish.push({
        appointmentId: v.id,
        patientName: v.patient.name,
        startsAt: v.slot.startsAt,
        status: v.status,
        missing,
      });
    }

    return {
      resultsToReview: tests.map((t) => ({
        testId: t.id,
        testName: t.testName,
        appointmentId: t.appointmentId,
        patientName: t.appointment.patient.name,
        visitStartsAt: t.appointment.slot.startsAt,
        uploadedAt: t.resultFile?.uploadedAt ?? null,
        urgent: t.urgent,
        urgentReason: t.urgentReason,
      })),
      notesToFinish,
      followUps,
    };
  }
}
