import { ApiError } from '../../shared/api-error.js';
import type { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import type { PrismaService } from '../../shared/prisma.service.js';
import type { RecordAccessService } from '../../shared/record-access.service.js';
import { ApprovalsService } from './approvals.service.js';

const NOW = new Date('2026-11-30T10:00:00Z');
const doctor: Caller = { id: 'd0000000-0000-4000-8000-000000000001', type: 'STAFF', roles: ['DOCTOR'] };
const admin: Caller = { id: 'a0000000-0000-4000-8000-0000000000ad', type: 'STAFF', roles: ['ADMIN'] };
const VISIT = 'v0000000-0000-4000-8000-000000000001';
const APPROVAL = 'p0000000-0000-4000-8000-000000000001';

const row = (status = 'PENDING') => ({
  id: APPROVAL,
  appointmentId: VISIT,
  service: 'MRI of the knee',
  reason: 'Suspected ligament tear',
  status,
  createdAt: NOW,
  decidedAt: status === 'PENDING' ? null : NOW,
  decisionComment: null,
  doctor: { id: doctor.id, name: 'Dr. Rania' },
  decidedBy: status === 'PENDING' ? null : { id: admin.id, name: 'Admin' },
  appointment: { slot: { clinic: { department: { nameEn: 'Orthopedics', nameAr: 'العظام' } } } },
});

function setup(visitStatus = 'IN_CONSULTATION') {
  const prisma = {
    serviceApproval: {
      create: vi.fn().mockResolvedValue(row()),
      findMany: vi.fn().mockResolvedValue([row()]),
      findUnique: vi.fn().mockResolvedValue({ id: APPROVAL }),
      findUniqueOrThrow: vi.fn().mockResolvedValue(row('APPROVED')),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const access = { doctorVisit: vi.fn().mockResolvedValue({ id: VISIT, status: visitStatus }) };
  const service = new ApprovalsService(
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

describe('ApprovalsService (KAN-59)', () => {
  it("lets the visit's own doctor ask for a service, audited", async () => {
    const { prisma, audit, access, service } = setup();
    const view = await service.request(doctor, VISIT, { service: 'MRI of the knee', reason: 'Suspected ligament tear' });

    expect(access.doctorVisit).toHaveBeenCalledWith(doctor, VISIT, 'approval.request', prisma);
    expect(prisma.serviceApproval.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { appointmentId: VISIT, doctorId: doctor.id, service: 'MRI of the knee', reason: 'Suspected ligament tear' } }),
    );
    expect(view).toMatchObject({ status: 'PENDING', department: { en: 'Orthopedics' } });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'approval.request', outcome: 'SUCCESS' }), prisma);
  });

  it('never puts the patient in what admins see', async () => {
    const { service } = setup();
    const [view] = await service.list();
    expect(Object.keys(view)).not.toContain('patient');
    expect(JSON.stringify(view)).not.toMatch(/patient/i);
  });

  it('refuses before the patient is with the doctor', async () => {
    const { prisma, service } = setup('BOOKED');
    expect((await apiError(service.request(doctor, VISIT, { service: 'x', reason: 'y' }))).code).toBe('INVALID_TRANSITION');
    expect(prisma.serviceApproval.create).not.toHaveBeenCalled();
  });

  it('lists pending requests oldest first, decided ones newest decision first', async () => {
    const { prisma, service } = setup();
    await service.list();
    expect(prisma.serviceApproval.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' } }));
    await service.list('REJECTED');
    expect(prisma.serviceApproval.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { status: 'REJECTED' }, orderBy: { decidedAt: 'desc' } }));
  });

  it('records an approval with who decided and when', async () => {
    const { prisma, audit, service } = setup();
    const view = await service.decide(admin, APPROVAL, { decision: 'APPROVED' }, NOW);
    expect(prisma.serviceApproval.updateMany).toHaveBeenCalledWith({
      where: { id: APPROVAL, status: 'PENDING' },
      data: { status: 'APPROVED', decidedById: admin.id, decidedAt: NOW, decisionComment: null },
    });
    expect(view.status).toBe('APPROVED');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'approval.decide', details: { decision: 'APPROVED' } }), prisma);
  });

  it('needs a comment to reject', async () => {
    const { prisma, service } = setup();
    expect((await apiError(service.decide(admin, APPROVAL, { decision: 'REJECTED', comment: '  ' }, NOW))).code).toBe('VALIDATION_FAILED');
    expect(prisma.serviceApproval.updateMany).not.toHaveBeenCalled();
  });

  it('refuses to decide twice, and says not found for an unknown request', async () => {
    const { prisma, service } = setup();
    prisma.serviceApproval.updateMany.mockResolvedValue({ count: 0 });
    expect((await apiError(service.decide(admin, APPROVAL, { decision: 'APPROVED' }, NOW))).code).toBe('INVALID_TRANSITION');
    prisma.serviceApproval.findUnique.mockResolvedValue(null);
    expect((await apiError(service.decide(admin, APPROVAL, { decision: 'APPROVED' }, NOW))).code).toBe('NOT_FOUND');
  });
});
