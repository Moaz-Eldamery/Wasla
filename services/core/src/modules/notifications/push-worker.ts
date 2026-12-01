import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../shared/prisma.service.js';
import { NotificationsService } from './notifications.service.js';
import { ExpoPushService } from './expo-push.service.js';

type Claim = { id: string; claim_id: string };
export function cairoDay(date: Date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

@Injectable()
export class PushWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private busy = false;
  private lastReminder = 0;
  private readonly logger = new Logger(PushWorker.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly expo: ExpoPushService,
  ) {}
  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.tick(), 1_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async tick(now = new Date()) {
    if (
      this.busy ||
      process.env.PUSH_ENABLED !== 'true' ||
      process.env.BACKGROUND_WORKERS_ENABLED === 'false'
    )
      return 0;
    this.busy = true;
    try {
      if (now.getTime() - this.lastReminder >= 60_000) {
        await this.notifications.remind(now);
        this.lastReminder = now.getTime();
      }
      const claim = await this.prisma.$transaction(async (db) => {
        const [row] = await db.$queryRaw<{ id: string }[]>`
          SELECT id FROM core.push_deliveries WHERE status IN ('PENDING','RECEIPT') AND retry_at <= ${now}
          AND (locked_until IS NULL OR locked_until <= ${now}) ORDER BY retry_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`;
        if (!row) return null;
        const claimId = randomUUID();
        await db.pushDelivery.update({
          where: { id: row.id },
          data: {
            claimId,
            lockedUntil: new Date(now.getTime() + 120_000),
            attempts: { increment: 1 },
          },
        });
        return { id: row.id, claim_id: claimId };
      });
      if (!claim) return 0;
      await this.deliver(claim, now);
      return 1;
    } catch {
      // Do not log database errors, destinations, tickets or provider responses.
      this.logger.warn(
        'Push worker operation failed; pending jobs will retry.',
      );
      return 0;
    } finally {
      this.busy = false;
    }
  }
  private async deliver(claim: Claim, now: Date) {
    const job = await this.prisma.pushDelivery.findUniqueOrThrow({
      where: { id: claim.id },
      include: {
        device: { include: { patient: { select: { active: true } } } },
        notification: {
          include: {
            appointment: { include: { slot: { select: { startsAt: true } } } },
          },
        },
      },
    });
    const { device, notification } = job;
    if (job.claimId !== claim.claim_id) return;
    const receipt = job.status === 'RECEIPT';
    const finish = (status: string) =>
      this.prisma.pushDelivery.updateMany({
        where: { id: job.id, claimId: claim.claim_id },
        data: { status, lockedUntil: null, claimId: null },
      });
    const staleReminder =
      !receipt &&
      notification.reminderStartsAt &&
      (notification.appointment.status !== 'BOOKED' ||
        notification.appointment.slot.startsAt.getTime() !==
          notification.reminderStartsAt.getTime());
    const tomorrow = new Date(`${cairoDay(now)}T12:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    if (
      !device.enabled ||
      device.expiresAt <= now ||
      !device.patient.active ||
      device.patientId !== notification.patientId ||
      device.sessionId !== job.sessionId ||
      staleReminder ||
      (!receipt &&
        notification.reminderStartsAt &&
        cairoDay(notification.reminderStartsAt) !== cairoDay(tomorrow))
    ) {
      await finish('SKIPPED');
      return;
    }
    if (
      job.attempts > (receipt ? 96 : 5) ||
      now.getTime() - job.createdAt.getTime() > 24 * 3_600_000
    ) {
      await finish('FAILED');
      return;
    }
    const result =
      receipt && job.ticketId
        ? await this.expo.receipt(job.ticketId)
        : await this.expo.send(device.token, device.language);
    if (result.status === 'invalid') {
      // A token rebound while HTTP was in flight must not disable the new session.
      await this.prisma.pushDevice.updateMany({
        where: { id: device.id, sessionId: job.sessionId },
        data: { enabled: false },
      });
      await finish('FAILED');
    } else if (result.status === 'ok') {
      if (receipt) {
        await finish('SENT');
        return;
      }
      await this.prisma.pushDelivery.updateMany({
        where: { id: job.id, claimId: claim.claim_id },
        data: {
          status: 'RECEIPT',
          ticketId: result.ticket,
          attempts: 0,
          retryAt: new Date(now.getTime() + 15 * 60_000),
          lockedUntil: null,
          claimId: null,
        },
      });
    } else if (
      result.status === 'failed' ||
      job.attempts >= (receipt ? 96 : 5)
    ) {
      await finish('FAILED');
    } else {
      await this.prisma.pushDelivery.updateMany({
        where: { id: job.id, claimId: claim.claim_id },
        data: {
          retryAt: new Date(
            now.getTime() +
              (receipt
                ? 15 * 60_000
                : Math.min(3_600_000, 30_000 * 2 ** (job.attempts - 1))),
          ),
          lockedUntil: null,
          claimId: null,
        },
      });
    }
  }
}
