import type { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import type { PrismaService } from '../../shared/prisma.service.js';
import { NotificationsService } from './notifications.service.js';

const patient: Caller = {
  id: 'b0000000-0000-4000-8000-000000000001',
  type: 'PATIENT',
  roles: [],
};
const appointmentId = 'a0000000-0000-4000-8000-000000000001';
const notificationId = 'a0000000-0000-4000-8000-000000000002';

function notification(
  id: string,
  createdAt: Date,
  readAt: Date | null = null,
) {
  return {
    id,
    kind: 'BOOKING_CONFIRMED' as const,
    titleAr: 'تم تأكيد الموعد',
    titleEn: 'Appointment confirmed',
    bodyAr: 'تم حفظ موعدك.',
    bodyEn: 'Your appointment is saved.',
    appointmentId,
    testId: null,
    createdAt,
    readAt,
  };
}

function setup(rows = [notification(
  notificationId,
  new Date('2026-11-06T10:00:00Z'),
)]) {
  const updated = notification(
    notificationId,
    new Date('2026-11-06T10:00:00Z'),
    new Date('2026-11-06T11:00:00Z'),
  );
  const tx = {
    notification: {
      findFirst: vi.fn().mockResolvedValue({ id: notificationId }),
      findMany: vi.fn().mockResolvedValue(rows),
      count: vi.fn().mockResolvedValue(1),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findFirstOrThrow: vi.fn().mockResolvedValue(updated),
    },
    outboxEvent: { create: vi.fn().mockResolvedValue(undefined) },
  };
  const prisma = { $transaction: vi.fn((work: (client: typeof tx) => unknown) => work(tx)) };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const service = new NotificationsService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
  );
  return { prisma, tx, audit, service };
}

describe('NotificationsService', () => {
  it('lists only the patient inbox in newest-first order and counts unread items', async () => {
    const older = notification(
      'a0000000-0000-4000-8000-000000000003',
      new Date('2026-11-05T10:00:00Z'),
    );
    const { tx, service } = setup([
      notification(notificationId, new Date('2026-11-06T10:00:00Z')),
      older,
    ]);

    const page = await service.list(patient);

    expect(tx.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { patientId: patient.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 51,
      }),
    );
    expect(page.items.map((item) => item.id)).toEqual([notificationId, older.id]);
    expect(page.items[0].title).toEqual({ ar: 'تم تأكيد الموعد', en: 'Appointment confirmed' });
    expect(page.unreadCount).toBe(1);
  });

  it('marks only an owned unread notification read and publishes its live change', async () => {
    const { tx, audit, service } = setup();

    const result = await service.markRead(patient, notificationId);

    expect(tx.notification.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: notificationId, patientId: patient.id } }),
    );
    expect(tx.notification.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: notificationId, patientId: patient.id, readAt: null },
        data: { readAt: expect.any(Date) },
      }),
    );
    expect(tx.outboxEvent.create).toHaveBeenCalledWith({
      data: {
        type: 'notifications.changed',
        payload: { patientId: patient.id },
      },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'notification.read', entityId: notificationId }),
      tx,
    );
    expect(result.readAt).toEqual(new Date('2026-11-06T11:00:00Z'));
  });

  it('does not modify an already-read notification', async () => {
    const { tx, audit, service } = setup();
    tx.notification.updateMany.mockResolvedValue({ count: 0 });

    await service.markRead(patient, notificationId);

    expect(tx.notification.updateMany).toHaveBeenCalled();
    expect(tx.outboxEvent.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });
});
