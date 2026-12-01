import type { HttpAdapterHost } from '@nestjs/core';
import type { Socket } from 'socket.io';
import type { OutboxPoller } from '../events/outbox.poller.js';
import type { PrismaService } from '../shared/prisma.service.js';
import { audienceOf } from './audience.js';
import { RealtimeService } from './realtime.service.js';

const PATIENT = 'b0000000-0000-4000-8000-000000000001';
const STAFF = 'b0000000-0000-4000-8000-000000000002';

function prismaMock() {
  return {
    staffClinic: { findMany: vi.fn().mockResolvedValue([{ clinicId: 'c1' }, { clinicId: 'c2' }]) },
    appointment: { findUnique: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    testOrder: { findUnique: vi.fn() },
  };
}

function socket(headers: Record<string, string>) {
  return { handshake: { headers }, join: vi.fn(), disconnect: vi.fn() };
}

function service(prisma = prismaMock()) {
  return new RealtimeService(
    {} as HttpAdapterHost,
    prisma as unknown as PrismaService,
    { subscribe: vi.fn() } as unknown as OutboxPoller,
  );
}

describe('RealtimeService.join', () => {
  it('puts a patient in their own room only', async () => {
    const s = socket({ 'x-user-id': PATIENT, 'x-user-type': 'PATIENT', 'x-user-roles': '' });
    await service().join(s as unknown as Socket);
    expect(s.join).toHaveBeenCalledWith(`patient:${PATIENT}`);
  });

  it('puts staff in the rooms of the clinics they are assigned to', async () => {
    const prisma = prismaMock();
    const s = socket({ 'x-user-id': STAFF, 'x-user-type': 'STAFF', 'x-user-roles': 'RECEPTIONIST' });
    await service(prisma).join(s as unknown as Socket);
    expect(prisma.staffClinic.findMany).toHaveBeenCalledWith({ where: { staffId: STAFF }, select: { clinicId: true } });
    expect(s.join).toHaveBeenCalledWith(['clinic:c1', 'clinic:c2']);
  });

  it('closes a connection that did not come through the auth check', async () => {
    const s = socket({});
    await service().join(s as unknown as Socket);
    expect(s.disconnect).toHaveBeenCalledWith(true);
    expect(s.join).not.toHaveBeenCalled();
  });
});

describe('audienceOf', () => {
  it("tells an appointment's clinic and patient, and only 'queue changed' to the others in that doctor's line", async () => {
    const prisma = prismaMock();
    prisma.appointment.findUnique.mockResolvedValue({ patientId: 'p1', slot: { clinicId: 'c1', doctorId: 'd1' } });
    prisma.appointment.findMany.mockResolvedValue([{ patientId: 'p2' }, { patientId: 'p3' }]);

    const messages = await audienceOf(prisma as unknown as PrismaService, { type: 'appointment.changed', appointmentId: 'a1' });

    expect(prisma.appointment.findMany).toHaveBeenCalledWith({
      where: { status: 'CHECKED_IN', slot: { clinicId: 'c1', doctorId: 'd1' }, patientId: { not: 'p1' } },
      select: { patientId: true },
    });
    expect(messages).toEqual([
      { room: 'clinic:c1', payload: { type: 'appointment.changed', appointmentId: 'a1' } },
      { room: 'patient:p1', payload: { type: 'appointment.changed', appointmentId: 'a1' } },
      { room: 'patient:p2', payload: { type: 'queue.changed' } },
      { room: 'patient:p3', payload: { type: 'queue.changed' } },
    ]);
  });

  it("tells a test's lab clinic, the visit's clinic and the patient", async () => {
    const prisma = prismaMock();
    prisma.testOrder.findUnique.mockResolvedValue({
      clinicId: 'lab',
      appointment: { id: 'a1', patientId: 'p1', slot: { clinicId: 'c1' } },
    });
    const messages = await audienceOf(prisma as unknown as PrismaService, { type: 'test.changed', testId: 't1' });
    expect(messages.map((m) => m.room)).toEqual(['clinic:lab', 'clinic:c1', 'patient:p1']);
    expect(messages[0].payload).toEqual({ type: 'test.changed', testId: 't1', appointmentId: 'a1' });
  });

  it("tells a clinic's staff when its slots change", async () => {
    const messages = await audienceOf(prismaMock() as unknown as PrismaService, { type: 'slots.changed', clinicId: 'c1' });
    expect(messages).toEqual([{ room: 'clinic:c1', payload: { type: 'slots.changed', clinicId: 'c1' } }]);
  });

  it('sends notification changes only to the owning patient room', async () => {
    const messages = await audienceOf(prismaMock() as unknown as PrismaService, {
      type: 'notification.changed',
      patientId: PATIENT,
      notificationId: 'n1',
    });

    expect(messages).toEqual([
      {
        room: `patient:${PATIENT}`,
        payload: { type: 'notification.changed', notificationId: 'n1' },
      },
    ]);
  });

  it('tells no one about a record that is gone', async () => {
    const prisma = prismaMock();
    prisma.appointment.findUnique.mockResolvedValue(null);
    expect(await audienceOf(prisma as unknown as PrismaService, { type: 'appointment.changed', appointmentId: 'x' })).toEqual([]);
  });
});
