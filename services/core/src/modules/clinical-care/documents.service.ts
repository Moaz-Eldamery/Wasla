import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { ApiError, notFound } from '../../shared/api-error.js';
import { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import { PrismaService } from '../../shared/prisma.service.js';
import { RecordAccessService } from '../../shared/record-access.service.js';
import type { DocumentTemplateDto, IssueDocumentDto } from './documents.dto.js';
import {
  issuedDocumentSelect,
  templateSelect,
  toIssuedDocumentView,
  toTemplateView,
} from './documents.views.js';

/**
 * Prescriptions, medical reports and sick notes (KAN-57), part of IClinical.
 * Each doctor keeps their own templates. Issuing copies the finished text onto
 * the visit; an issued document is never changed.
 */
@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: RecordAccessService,
  ) {}

  // ---------------------------------------------------------------- templates

  async listTemplates(caller: Caller) {
    const rows = await this.prisma.documentTemplate.findMany({
      where: { doctorId: caller.id },
      orderBy: [{ kind: 'asc' }, { title: 'asc' }],
      select: templateSelect,
    });
    return rows.map(toTemplateView);
  }

  async createTemplate(caller: Caller, input: DocumentTemplateDto) {
    return this.protect(() =>
      this.prisma.$transaction(async (tx) => {
        const row = await tx.documentTemplate.create({
          data: { doctorId: caller.id, kind: input.kind, title: input.title, body: input.body },
          select: templateSelect,
        });
        await this.recordTemplate(caller, 'document.template.create', row.id, tx);
        return toTemplateView(row);
      }),
    );
  }

  async updateTemplate(caller: Caller, templateId: string, input: DocumentTemplateDto) {
    return this.protect(() =>
      this.prisma.$transaction(async (tx) => {
        await this.ownTemplate(caller, templateId, 'document.template.update', tx);
        const row = await tx.documentTemplate.update({
          where: { id: templateId },
          data: { kind: input.kind, title: input.title, body: input.body },
          select: templateSelect,
        });
        await this.recordTemplate(caller, 'document.template.update', templateId, tx);
        return toTemplateView(row);
      }),
    );
  }

  /** Documents already issued from it keep their text. */
  async deleteTemplate(caller: Caller, templateId: string): Promise<void> {
    await this.protect(() =>
      this.prisma.$transaction(async (tx) => {
        await this.ownTemplate(caller, templateId, 'document.template.delete', tx);
        await tx.documentTemplate.delete({ where: { id: templateId } });
        await this.recordTemplate(caller, 'document.template.delete', templateId, tx);
      }),
    );
  }

  // ---------------------------------------------------------------- issued documents

  async listDocuments(caller: Caller, appointmentId: string) {
    return this.protect(() =>
      this.prisma.$transaction(async (tx) => {
        await this.access.doctorVisit(caller, appointmentId, 'document.read', tx);
        const rows = await tx.issuedDocument.findMany({
          where: { appointmentId },
          orderBy: { issuedAt: 'desc' },
          select: issuedDocumentSelect,
        });
        await this.recordVisit(caller, 'document.read', appointmentId, tx);
        return rows.map(toIssuedDocumentView);
      }),
    );
  }

  /** Only the visit's own doctor, while the visit is in consultation or completed. */
  async issue(caller: Caller, appointmentId: string, input: IssueDocumentDto) {
    return this.protect(() =>
      this.prisma.$transaction(async (tx) => {
        const visit = await this.access.doctorVisit(caller, appointmentId, 'document.issue', tx);
        if (visit.status !== 'IN_CONSULTATION' && visit.status !== 'COMPLETED') {
          throw new ApiError(409, 'INVALID_TRANSITION', 'Documents can be issued once the patient is with the doctor.');
        }
        if (input.templateId) {
          const template = await tx.documentTemplate.findFirst({
            where: { id: input.templateId, doctorId: caller.id },
            select: { id: true },
          });
          if (!template) {
            throw new ApiError(400, 'VALIDATION_FAILED', 'Choose one of your own templates.', [
              { field: 'templateId', problem: 'must be one of your templates' },
            ]);
          }
        }
        const row = await tx.issuedDocument.create({
          data: {
            appointmentId,
            kind: input.kind,
            title: input.title,
            body: input.body,
            templateId: input.templateId ?? null,
            issuedById: caller.id,
          },
          select: issuedDocumentSelect,
        });
        await this.recordVisit(caller, 'document.issue', appointmentId, tx, { documentId: row.id, kind: row.kind });
        return toIssuedDocumentView(row);
      }),
    );
  }

  // ---------------------------------------------------------------- helpers

  /** Another doctor's template is "not found", and the attempt is audited. */
  private async ownTemplate(caller: Caller, templateId: string, action: string, tx: Prisma.TransactionClient) {
    const template = await tx.documentTemplate.findUnique({
      where: { id: templateId },
      select: { doctorId: true },
    });
    if (!template || template.doctorId !== caller.id) {
      // Outside the transaction, so the refusal is kept when it rolls back.
      await this.audit.record({ caller, action, entityType: 'document_template', entityId: templateId, outcome: 'DENIED' });
      throw notFound();
    }
  }

  private recordTemplate(caller: Caller, action: string, templateId: string, tx: Prisma.TransactionClient) {
    return this.audit.record(
      { caller, action, entityType: 'document_template', entityId: templateId, outcome: 'SUCCESS' },
      tx,
    );
  }

  private recordVisit(
    caller: Caller,
    action: string,
    appointmentId: string,
    tx: Prisma.TransactionClient,
    details?: Record<string, string>,
  ) {
    return this.audit.record(
      { caller, action, entityType: 'appointment', entityId: appointmentId, outcome: 'SUCCESS', ...(details && { details }) },
      tx,
    );
  }

  /** Never let document text reach the logs or an error response. */
  private async protect<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      this.logger.error('Document operation failed.');
      throw new ApiError(500, 'INTERNAL', 'The document request could not be completed.');
    }
  }
}
