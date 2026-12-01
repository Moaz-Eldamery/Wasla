import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import type { NotificationKind } from '../../generated/prisma/enums.js';
import { publishEvent } from '../../events/outbox.js';
import { ApiError, notFound } from '../../shared/api-error.js';
import { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import { PrismaService } from '../../shared/prisma.service.js';

const select = {
  id: true,
  kind: true,
  titleAr: true,
  titleEn: true,
  bodyAr: true,
  bodyEn: true,
  appointmentId: true,
  testId: true,
  createdAt: true,
  readAt: true,
} satisfies Prisma.NotificationSelect;
const view = (
  row: Prisma.NotificationGetPayload<{ select: typeof select }>,
) => ({
  id: row.id,
  kind: row.kind,
  title: { ar: row.titleAr, en: row.titleEn },
  body: { ar: row.bodyAr, en: row.bodyEn },
  appointmentId: row.appointmentId,
  testId: row.testId,
  createdAt: row.createdAt,
  readAt: row.readAt,
});
const messages = {
  APPOINTMENT_REMINDER: {
    titleAr: 'تذكير بالموعد',
    titleEn: 'Appointment reminder',
    bodyAr: 'لديك موعد غداً. افتح زيارتي للاطلاع على التفاصيل.',
    bodyEn: 'You have an appointment tomorrow. Open My Visit for the details.',
  },
  BOOKING_CONFIRMED: {
    titleAr: 'تم تأكيد الموعد',
    titleEn: 'Appointment confirmed',
    bodyAr: 'تم حفظ موعدك. افتح زيارتي للاطلاع على التفاصيل.',
    bodyEn: 'Your appointment is saved. Open My Visit for the details.',
  },
  APPOINTMENT_CANCELLED: {
    titleAr: 'تم إلغاء الموعد',
    titleEn: 'Appointment cancelled',
    bodyAr: 'تم إلغاء موعدك. يمكنك حجز موعد جديد.',
    bodyEn: 'Your appointment was cancelled. You can book a new appointment.',
  },
  RESULT_READY: {
    titleAr: 'نتيجتك جاهزة',
    titleEn: 'Your result is ready',
    bodyAr: 'أتاح الطبيب نتيجتك. يمكنك الاطلاع عليها في النتائج.',
    bodyEn: 'Your doctor has released a result. You can read it in Results.',
  },
  TURN_CLOSE: {
    titleAr: 'اقترب دورك',
    titleEn: 'Your turn is close',
    bodyAr: 'أمامك شخصان أو أقل. يرجى البقاء بالقرب من العيادة.',
    bodyEn: 'At most two people are ahead of you. Please stay near the clinic.',
  },
} satisfies Record<
  NotificationKind,
  { titleAr: string; titleEn: string; bodyAr: string; bodyEn: string }
>;
type Visit = { id: string; patient: { id: string } };

/** INotifications: writers receive the caller's transaction, so alerts cannot outlive a failed change. */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async confirmed(db: Prisma.TransactionClient, visit: Visit) {
    await this.save(db, visit.patient.id, visit.id, 'BOOKING_CONFIRMED');
  }
  /** Calendar days and 09:00 follow Cairo's IANA timezone, including DST. */
  async remind(now = new Date()) {
    return this.prisma.$transaction(async (db) => {
      const visits = await db.$queryRaw<
        { id: string; patient_id: string; starts_at: Date }[]
      >`
        SELECT a.id, a.patient_id, s.starts_at FROM core.appointments a JOIN core.slots s ON s.id = a.slot_id
        WHERE a.status = 'BOOKED'
        AND (${now}::timestamptz AT TIME ZONE 'Africa/Cairo')::time >= time '09:00'
        AND (s.starts_at AT TIME ZONE 'Africa/Cairo')::date = (${now}::timestamptz AT TIME ZONE 'Africa/Cairo')::date + 1
        AND NOT EXISTS (SELECT 1 FROM core.notifications n WHERE n.appointment_id = a.id AND n.reminder_starts_at = s.starts_at)
        ORDER BY s.starts_at, a.id LIMIT 100 FOR UPDATE OF a SKIP LOCKED`;
      for (const visit of visits)
        await this.save(
          db,
          visit.patient_id,
          visit.id,
          'APPOINTMENT_REMINDER',
          undefined,
          `reminder:${visit.id}:${visit.starts_at.toISOString()}`,
          visit.starts_at,
          now,
        );
      return visits.length;
    });
  }
  async cancelled(db: Prisma.TransactionClient, appointmentId: string) {
    const visit = await db.appointment.findUniqueOrThrow({
      where: { id: appointmentId },
      select: { patientId: true },
    });
    await this.save(
      db,
      visit.patientId,
      appointmentId,
      'APPOINTMENT_CANCELLED',
    );
  }
  async resultReady(db: Prisma.TransactionClient, testId: string) {
    const test = await db.testOrder.findUniqueOrThrow({
      where: { id: testId },
      select: {
        status: true,
        appointmentId: true,
        appointment: { select: { patientId: true } },
      },
    });
    if (test.status !== 'RELEASED') return;
    await this.save(
      db,
      test.appointment.patientId,
      test.appointmentId,
      'RESULT_READY',
      testId,
      `result:${testId}`,
    );
  }
  async queueChanged(
    db: Prisma.TransactionClient,
    clinicId: string,
    doctorId: string,
  ) {
    const first = await db.appointment.findMany({
      where: { status: 'CHECKED_IN', slot: { clinicId, doctorId } },
      orderBy: [
        { movedUpAt: { sort: 'desc', nulls: 'last' } },
        { checkedInAt: 'asc' },
        { id: 'asc' },
      ],
      take: 3,
      select: { id: true, patientId: true },
    });
    // Consistent dedupe-key order also keeps concurrent bulk insertions from crossing locks.
    for (const visit of first.sort((a, b) => a.id.localeCompare(b.id))) {
      await this.save(
        db,
        visit.patientId,
        visit.id,
        'TURN_CLOSE',
        undefined,
        `turn:${visit.id}`,
      );
    }
  }
  private async save(
    db: Prisma.TransactionClient,
    patientId: string,
    appointmentId: string,
    kind: NotificationKind,
    testId?: string,
    dedupeKey?: string,
    reminderStartsAt?: Date,
    now = new Date(),
  ) {
    const saved = await db.notification.createManyAndReturn({
      data: [
        {
          patientId,
          appointmentId,
          testId,
          kind,
          dedupeKey,
          reminderStartsAt,
          ...messages[kind],
        },
      ],
      skipDuplicates: true,
      select: { id: true },
    });
    if (saved.length) {
      const devices = await db.pushDevice.findMany({
        where: { patientId, enabled: true, expiresAt: { gt: now } },
        select: { id: true, sessionId: true },
      });
      if (devices.length)
        await db.pushDelivery.createMany({
          data: saved.flatMap((n) =>
            devices.map((d) => ({
              notificationId: n.id,
              deviceId: d.id,
              sessionId: d.sessionId,
            })),
          ),
          skipDuplicates: true,
        });
      await publishEvent(db, { type: 'notifications.changed', patientId });
    }
  }

  async list(caller: Caller, cursor?: string) {
    try {
      return await this.prisma.$transaction(async (db) => {
        const after = cursor
          ? await db.notification.findFirst({
              where: { id: cursor, patientId: caller.id },
              select: { createdAt: true, id: true },
            })
          : null;
        if (cursor && !after) throw notFound();
        const rows = await db.notification.findMany({
          where: {
            patientId: caller.id,
            ...(after
              ? {
                  OR: [
                    { createdAt: { lt: after.createdAt } },
                    { createdAt: after.createdAt, id: { lt: after.id } },
                  ],
                }
              : {}),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 51,
          select,
        });
        const unreadCount = await db.notification.count({
          where: { patientId: caller.id, readAt: null },
        });
        const items = rows.slice(0, 50);
        return {
          items: items.map(view),
          nextCursor: rows.length > 50 ? items.at(-1)!.id : null,
          unreadCount,
        };
      });
    } catch (error) {
      if (cursor && error instanceof ApiError && error.getStatus() === 404) {
        await this.audit.record({
          caller,
          action: 'notification.list',
          entityType: 'notification',
          entityId: cursor,
          outcome: 'DENIED',
        });
      }
      throw error;
    }
  }
  async markRead(caller: Caller, id: string) {
    try {
      return await this.prisma.$transaction(async (db) => {
        const own = await db.notification.findFirst({
          where: { id, patientId: caller.id },
          select: { id: true },
        });
        if (!own) throw notFound();
        const { count } = await db.notification.updateMany({
          where: { id, patientId: caller.id, readAt: null },
          data: { readAt: new Date() },
        });
        if (count) {
          await this.audit.record(
            {
              caller,
              action: 'notification.read',
              entityType: 'notification',
              entityId: id,
              outcome: 'SUCCESS',
            },
            db,
          );
          await publishEvent(db, {
            type: 'notifications.changed',
            patientId: caller.id,
          });
        }
        return view(
          await db.notification.findFirstOrThrow({
            where: { id, patientId: caller.id },
            select,
          }),
        );
      });
    } catch (error) {
      if (error instanceof ApiError && error.getStatus() === 404) {
        await this.audit.record({
          caller,
          action: 'notification.read',
          entityType: 'notification',
          entityId: id,
          outcome: 'DENIED',
        });
      }
      throw error;
    }
  }
}
