import type { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import type { PrismaService } from '../../shared/prisma.service.js';
import type { FollowUpsService } from '../appointments/follow-ups.service.js';
import { DoctorToDoService } from './doctor-todo.service.js';

const NOW = new Date('2026-11-24T10:00:00Z');
const doctor: Caller = { id: 'e0000000-0000-4000-8000-000000000001', type: 'STAFF', roles: ['DOCTOR'] };
const startsAt = new Date('2026-11-24T08:00:00Z');

function visit(id: string, notes: { patientSummary: string | null }[]) {
  return { id, status: 'COMPLETED', patient: { name: `Patient ${id}` }, slot: { startsAt }, noteVersions: notes };
}

function setup() {
  const prisma = {
    testOrder: { findMany: vi.fn().mockResolvedValue([]) },
    appointment: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const followUps = { listPending: vi.fn().mockResolvedValue([]) };
  const service = new DoctorToDoService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
    followUps as unknown as FollowUpsService,
  );
  return { prisma, audit, followUps, service };
}

describe('DoctorToDoService.get', () => {
  it('lists visits with no notes or no patient summary, and leaves out finished ones', async () => {
    const { prisma, service } = setup();
    prisma.appointment.findMany.mockResolvedValue([
      visit('none', []),
      visit('blank', [{ patientSummary: '   ' }]),
      visit('done', [{ patientSummary: 'Rest and drink water.' }]),
    ]);

    const todo = await service.get(doctor, NOW);

    expect(todo.notesToFinish.map((n) => [n.appointmentId, n.missing])).toEqual([
      ['none', 'NOTES'],
      ['blank', 'SUMMARY'],
    ]);
  });

  it("only looks at the doctor's own visits from the last 30 days", async () => {
    const { prisma, service } = setup();
    await service.get(doctor, NOW);
    expect(prisma.appointment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: { in: ['IN_CONSULTATION', 'COMPLETED'] },
          slot: { doctorId: doctor.id, startsAt: { gte: new Date('2026-10-25T10:00:00Z') } },
        },
      }),
    );
    expect(prisma.testOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'AWAITING_REVIEW', appointment: { slot: { doctorId: doctor.id } } },
        // Urgent results first (KAN-56).
        orderBy: [{ urgent: 'desc' }, { orderedAt: 'asc' }],
      }),
    );
  });

  it('lists results waiting for review and the pending follow-ups, and audits the read', async () => {
    const { prisma, audit, followUps, service } = setup();
    const uploadedAt = new Date('2026-11-24T09:00:00Z');
    prisma.testOrder.findMany.mockResolvedValue([
      { id: 't1', testName: 'CBC', appointmentId: 'a1', urgent: true, urgentReason: 'Potassium 6.8', resultFile: { uploadedAt }, appointment: { patient: { name: 'P' }, slot: { startsAt } } },
    ]);
    followUps.listPending.mockResolvedValue([{ id: 'f1' }]);

    const todo = await service.get(doctor, NOW);

    expect(todo.resultsToReview).toEqual([
      { testId: 't1', testName: 'CBC', appointmentId: 'a1', patientName: 'P', visitStartsAt: startsAt, uploadedAt, urgent: true, urgentReason: 'Potassium 6.8' },
    ]);
    expect(todo.followUps).toEqual([{ id: 'f1' }]);
    expect(followUps.listPending).toHaveBeenCalledWith(doctor.id);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'todo.read', outcome: 'SUCCESS' }));
  });
});
