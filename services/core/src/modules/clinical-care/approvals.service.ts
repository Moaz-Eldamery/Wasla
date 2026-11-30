import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import type { ApprovalStatus } from '../../generated/prisma/enums.js';
import { ApiError, notFound } from '../../shared/api-error.js';
import { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import { PrismaService } from '../../shared/prisma.service.js';
import { RecordAccessService } from '../../shared/record-access.service.js';
import type { ApprovalRequestDto } from './approvals.dto.js';

/** An admin's decision on a pending request (`ApprovalDecision` in the contract). */
export interface ApprovalDecision {
  decision: 'APPROVED' | 'REJECTED';
  comment?: string;
}

/**
 * `ServiceApproval` in the contract. On purpose there is no patient here:
 * admins see it, and admins never see who the patient is.
 */
export interface ServiceApprovalView {
  id: string;
  appointmentId: string;
  service: string;
  reason: string;
  status: ApprovalStatus;
  doctor: { id: string; name: string };
  department: { en: string; ar: string };
  createdAt: Date;
  decidedBy: { id: string; name: string } | null;
  decidedAt: Date | null;
  decisionComment: string | null;
}

const approvalSelect = {
  id: true,
  appointmentId: true,
  service: true,
  reason: true,
  status: true,
  createdAt: true,
  decidedAt: true,
  decisionComment: true,
  doctor: { select: { id: true, name: true } },
  decidedBy: { select: { id: true, name: true } },
  appointment: { select: { slot: { select: { clinic: { select: { department: { select: { nameEn: true, nameAr: true } } } } } } } },
} satisfies Prisma.ServiceApprovalSelect;

function toView(a: Prisma.ServiceApprovalGetPayload<{ select: typeof approvalSelect }>): ServiceApprovalView {
  const dep = a.appointment.slot.clinic.department;
  return {
    id: a.id,
    appointmentId: a.appointmentId,
    service: a.service,
    reason: a.reason,
    status: a.status,
    doctor: a.doctor,
    department: { en: dep.nameEn, ar: dep.nameAr },
    createdAt: a.createdAt,
    decidedBy: a.decidedBy,
    decidedAt: a.decidedAt,
    decisionComment: a.decisionComment,
  };
}

/**
 * Service approvals (KAN-59), part of IClinical. A doctor asks for one on
 * their own visit; an admin approves or rejects it with a comment.
 */
@Injectable()
export class ApprovalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: RecordAccessService,
  ) {}

  /** The visit's own doctor, while the visit is in consultation or completed. */
  async request(caller: Caller, appointmentId: string, input: ApprovalRequestDto): Promise<ServiceApprovalView> {
    return this.prisma.$transaction(async (tx) => {
      const visit = await this.access.doctorVisit(caller, appointmentId, 'approval.request', tx);
      if (visit.status !== 'IN_CONSULTATION' && visit.status !== 'COMPLETED') {
        throw new ApiError(409, 'INVALID_TRANSITION', 'An approval can be asked for once the patient is with you.');
      }
      const row = await tx.serviceApproval.create({
        data: { appointmentId, doctorId: caller.id, service: input.service, reason: input.reason },
        select: approvalSelect,
      });
      await this.audit.record(
        { caller, action: 'approval.request', entityType: 'service_approval', entityId: row.id, outcome: 'SUCCESS', details: { appointmentId } },
        tx,
      );
      return toView(row);
    });
  }

  /** The visit's requests, newest first, for its own doctor. */
  async forVisit(caller: Caller, appointmentId: string): Promise<ServiceApprovalView[]> {
    return this.prisma.$transaction(async (tx) => {
      await this.access.doctorVisit(caller, appointmentId, 'approval.read', tx);
      const rows = await tx.serviceApproval.findMany({ where: { appointmentId }, orderBy: { createdAt: 'desc' }, select: approvalSelect });
      await this.audit.record({ caller, action: 'approval.read', entityType: 'appointment', entityId: appointmentId, outcome: 'SUCCESS' }, tx);
      return rows.map(toView);
    });
  }

  /** For admins: pending ones oldest first; decided ones newest decision first. At most 200. */
  async list(status: ApprovalStatus = 'PENDING'): Promise<ServiceApprovalView[]> {
    const rows = await this.prisma.serviceApproval.findMany({
      where: { status },
      orderBy: status === 'PENDING' ? { createdAt: 'asc' } : { decidedAt: 'desc' },
      take: 200,
      select: approvalSelect,
    });
    return rows.map(toView);
  }

  /** An admin approves or rejects a pending request; a rejection needs a comment. */
  async decide(caller: Caller, approvalId: string, input: ApprovalDecision, now: Date = new Date()): Promise<ServiceApprovalView> {
    const comment = input.comment?.trim() || null;
    if (input.decision === 'REJECTED' && !comment) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'Say why the request is rejected.', [{ field: 'comment', problem: 'required when rejecting' }]);
    }
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.serviceApproval.updateMany({
        where: { id: approvalId, status: 'PENDING' },
        data: { status: input.decision, decidedById: caller.id, decidedAt: now, decisionComment: comment },
      });
      if (count === 0) {
        const exists = await tx.serviceApproval.findUnique({ where: { id: approvalId }, select: { id: true } });
        if (!exists) throw notFound();
        throw new ApiError(409, 'INVALID_TRANSITION', 'This request was already decided.');
      }
      await this.audit.record(
        { caller, action: 'approval.decide', entityType: 'service_approval', entityId: approvalId, outcome: 'SUCCESS', details: { decision: input.decision } },
        tx,
      );
      return toView(await tx.serviceApproval.findUniqueOrThrow({ where: { id: approvalId }, select: approvalSelect }));
    });
  }
}
