import { ApiError } from '../../shared/api-error.js';
import type { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import type { PrismaService } from '../../shared/prisma.service.js';
import { FollowUpsService } from './follow-ups.service.js';

const APPT = 'a0000000-0000-4000-8000-000000000002';
const PATIENT = 'b0000000-0000-4000-8000-000000000001';
const doctor: Caller = { id: 'e0000000-0000-4000-8000-000000000001', type: 'STAFF', roles: ['DOCTOR'] };
const otherDoctor: Caller = { id: 'e0000000-0000-4000-8000-000000000002', type: 'STAFF', roles: ['DOCTOR'] };

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'f0000000-0000-4000-8000-000000000001',
    appointmentId: APPT,
    dueOn: new Date('2026-12-22T00:00:00Z'),
    note: null,
    createdAt: new Date('2026-11-24T08:00:00Z'),
    patient: { id: PATIENT, name: 'Test Patient' },
    doctor: { id: doctor.id, name: 'Dr. Test' },
    bookedAppointment: null,
    ...overrides,
  };
}

function setup(status = 'IN_CONSULTATION') {
  const prisma = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    outboxEvent: { create: vi.fn().mockResolvedValue({}) },
    appointment: {
      findUnique: vi.fn().mockResolvedValue({
        status,
        patientId: PATIENT,
        // 08:30 UTC on 24 Nov is 10:30 Cairo time: the visit's day is 24 Nov.
        slot: { doctorId: doctor.id, startsAt: new Date('2026-11-24T08:30:00Z') },
      }),
    },
    followUpRequest: {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue(row()),
      update: vi.fn().mockResolvedValue(row()),
      findMany: vi.fn().mockResolvedValue([]),
    },
    $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const service = new FollowUpsService(prisma as unknown as PrismaService, audit as unknown as AuditService);
  return { prisma, audit, service };
}

async function code(promise: Promise<unknown>): Promise<string> {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  return (error as ApiError).code;
}

describe('FollowUpsService.request', () => {
  it("is due on the visit's Cairo day plus the weeks, and is audited", async () => {
    const { prisma, audit, service } = setup();

    const view = await service.request(doctor, APPT, { weeks: 4, note: '  Bring your old results  ' });

    expect(prisma.followUpRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          appointmentId: APPT,
          patientId: PATIENT,
          doctorId: doctor.id,
          dueOn: new Date('2026-12-22T00:00:00Z'),
          note: 'Bring your old results',
        },
      }),
    );
    expect(view.dueOn).toBe('2026-12-22');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'follow_up.request', outcome: 'SUCCESS' }), prisma);
  });

  it('changes a pending request instead of making a second one', async () => {
    const { prisma, service } = setup('COMPLETED');
    prisma.followUpRequest.findUnique.mockResolvedValue({ id: 'f1', bookedAppointmentId: null });

    await service.request(doctor, APPT, { weeks: 2 });

    expect(prisma.followUpRequest.create).not.toHaveBeenCalled();
    expect(prisma.followUpRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'f1' }, data: { dueOn: new Date('2026-12-08T00:00:00Z'), note: null } }),
    );
  });

  it('refuses once the patient has booked it', async () => {
    const { prisma, service } = setup();
    prisma.followUpRequest.findUnique.mockResolvedValue({ id: 'f1', bookedAppointmentId: 'booked' });
    expect(await code(service.request(doctor, APPT, { weeks: 2 }))).toBe('INVALID_TRANSITION');
  });

  it('refuses before the visit has started', async () => {
    const { service } = setup('BOOKED');
    expect(await code(service.request(doctor, APPT, { weeks: 2 }))).toBe('INVALID_TRANSITION');
  });

  it("hides another doctor's visit, and audits the attempt", async () => {
    const { audit, service } = setup();
    expect(await code(service.request(otherDoctor, APPT, { weeks: 2 }))).toBe('NOT_FOUND');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'follow_up.request', outcome: 'DENIED' }));
  });
});

describe('FollowUpsService.get', () => {
  it('is 404 when the visit has no follow-up', async () => {
    const { service } = setup();
    expect(await code(service.get(doctor, APPT))).toBe('NOT_FOUND');
  });

  it('shows the booked visit once the patient booked it', async () => {
    const { prisma, service } = setup();
    const startsAt = new Date('2026-12-20T08:00:00Z');
    prisma.followUpRequest.findUnique.mockResolvedValue(row({ bookedAppointment: { id: 'booked', slot: { startsAt } } }));
    expect((await service.get(doctor, APPT)).bookedAppointment).toEqual({ id: 'booked', startsAt });
  });
});
