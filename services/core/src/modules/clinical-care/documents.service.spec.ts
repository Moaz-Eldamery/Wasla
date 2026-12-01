import { ApiError } from '../../shared/api-error.js';
import type { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import type { PrismaService } from '../../shared/prisma.service.js';
import type { RecordAccessService } from '../../shared/record-access.service.js';
import { DocumentsService } from './documents.service.js';

const doctor: Caller = { id: 'd0000000-0000-4000-8000-000000000001', type: 'STAFF', roles: ['DOCTOR'] };
const VISIT = 'a0000000-0000-4000-8000-000000000001';
const TEMPLATE = 't0000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-11-30T10:00:00Z');

const templateRow = { id: TEMPLATE, kind: 'SICK_NOTE', title: 'Rest', body: 'Two days of rest.', updatedAt: NOW };
const documentRow = {
  id: 'doc-1',
  appointmentId: VISIT,
  kind: 'SICK_NOTE',
  title: 'Rest',
  body: 'Three days of rest.',
  templateId: TEMPLATE,
  issuedAt: NOW,
  issuedBy: { id: doctor.id, name: 'Dr. Test' },
};

function setup(status = 'IN_CONSULTATION') {
  const prisma = {
    documentTemplate: {
      findMany: vi.fn().mockResolvedValue([templateRow]),
      findUnique: vi.fn().mockResolvedValue({ doctorId: doctor.id }),
      findFirst: vi.fn().mockResolvedValue({ id: TEMPLATE }),
      create: vi.fn().mockResolvedValue(templateRow),
      update: vi.fn().mockResolvedValue(templateRow),
      delete: vi.fn().mockResolvedValue(templateRow),
    },
    issuedDocument: {
      findMany: vi.fn().mockResolvedValue([documentRow]),
      create: vi.fn().mockResolvedValue(documentRow),
    },
    $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const access = { doctorVisit: vi.fn().mockResolvedValue({ id: VISIT, status }) };
  const service = new DocumentsService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
    access as unknown as RecordAccessService,
  );
  return { prisma, audit, access, service };
}

async function apiError(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

const sickNote = { kind: 'SICK_NOTE' as const, title: 'Rest', body: 'Three days of rest.' };

describe('DocumentsService templates (KAN-57)', () => {
  it("lists only the calling doctor's own templates", async () => {
    const { prisma, service } = setup();
    expect(await service.listTemplates(doctor)).toEqual([{ ...templateRow, updatedAt: NOW.toISOString() }]);
    expect(prisma.documentTemplate.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { doctorId: doctor.id } }));
  });

  it('creates a template for the calling doctor, audited', async () => {
    const { prisma, audit, service } = setup();
    await service.createTemplate(doctor, sickNote);
    expect(prisma.documentTemplate.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { doctorId: doctor.id, ...sickNote } }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'document.template.create', outcome: 'SUCCESS' }),
      prisma,
    );
  });

  it("refuses to change or delete another doctor's template, as not found, and audits it", async () => {
    const { prisma, audit, service } = setup();
    prisma.documentTemplate.findUnique.mockResolvedValue({ doctorId: 'someone-else' });

    expect((await apiError(service.updateTemplate(doctor, TEMPLATE, sickNote))).getStatus()).toBe(404);
    expect((await apiError(service.deleteTemplate(doctor, TEMPLATE))).getStatus()).toBe(404);
    expect(prisma.documentTemplate.update).not.toHaveBeenCalled();
    expect(prisma.documentTemplate.delete).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'document.template.delete', outcome: 'DENIED' }));
  });

  it('deletes an own template', async () => {
    const { prisma, service } = setup();
    await service.deleteTemplate(doctor, TEMPLATE);
    expect(prisma.documentTemplate.delete).toHaveBeenCalledWith({ where: { id: TEMPLATE } });
  });
});

describe('DocumentsService issuing (KAN-57)', () => {
  it('issues a copy of the finished text on the visit, audited without the text', async () => {
    const { prisma, audit, access, service } = setup();
    const issued = await service.issue(doctor, VISIT, { ...sickNote, templateId: TEMPLATE });

    expect(access.doctorVisit).toHaveBeenCalledWith(doctor, VISIT, 'document.issue', prisma);
    expect(prisma.issuedDocument.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { appointmentId: VISIT, ...sickNote, templateId: TEMPLATE, issuedById: doctor.id },
      }),
    );
    expect(issued.issuedAt).toBe(NOW.toISOString());
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'document.issue', details: { documentId: 'doc-1', kind: 'SICK_NOTE' } }),
      prisma,
    );
  });

  it('issues after the visit is completed too', async () => {
    const { service } = setup('COMPLETED');
    await expect(service.issue(doctor, VISIT, sickNote)).resolves.toMatchObject({ id: 'doc-1' });
  });

  it('refuses before the patient is with the doctor', async () => {
    const { prisma, service } = setup('BOOKED');
    expect((await apiError(service.issue(doctor, VISIT, sickNote))).code).toBe('INVALID_TRANSITION');
    expect(prisma.issuedDocument.create).not.toHaveBeenCalled();
  });

  it("refuses a template that isn't the doctor's own", async () => {
    const { prisma, service } = setup();
    prisma.documentTemplate.findFirst.mockResolvedValue(null);
    expect((await apiError(service.issue(doctor, VISIT, { ...sickNote, templateId: TEMPLATE }))).code).toBe('VALIDATION_FAILED');
    expect(prisma.issuedDocument.create).not.toHaveBeenCalled();
  });

  it("lists the visit's documents for its own doctor, newest first", async () => {
    const { prisma, access, service } = setup();
    expect(await service.listDocuments(doctor, VISIT)).toHaveLength(1);
    expect(access.doctorVisit).toHaveBeenCalledWith(doctor, VISIT, 'document.read', prisma);
    expect(prisma.issuedDocument.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { issuedAt: 'desc' } }));
  });

  it('hides a database error, which could carry document text', async () => {
    const { prisma, service } = setup();
    prisma.issuedDocument.create.mockRejectedValue(new Error('value too long: "Three days of rest."'));
    const error = await apiError(service.issue(doctor, VISIT, sickNote));
    expect(error.getStatus()).toBe(500);
    expect(error.message).not.toContain('rest');
  });
});
