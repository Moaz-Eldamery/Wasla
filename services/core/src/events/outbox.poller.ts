import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { PrismaService } from '../shared/prisma.service.js';
import type { LiveEvent } from './outbox.js';

export type LiveEventHandler = (event: LiveEvent) => Promise<void>;

/** How often new events are read; live screens update within about this long. */
export const POLL_MS = 500;
/** At most this many events per read. */
const BATCH = 100;
/** Delivered events are kept this long, then deleted. */
const KEEP_MS = 24 * 60 * 60 * 1000;
const CLEAN_EVERY_MS = 60 * 60 * 1000;

/**
 * Reads new rows of core.outbox_events and hands each to the in-process
 * handlers (realtime). Rows are marked as published in the same transaction
 * that reads them, with SKIP LOCKED, so two core processes never deliver the
 * same event. Delivery is at most once: a screen that missed one reloads
 * everything when it reconnects.
 */
@Injectable()
export class OutboxPoller implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OutboxPoller.name);
  private readonly handlers: LiveEventHandler[] = [];
  private timer?: NodeJS.Timeout;
  private busy = false;
  private lastCleanup = 0;

  constructor(private readonly prisma: PrismaService) {}

  subscribe(handler: LiveEventHandler): void {
    this.handlers.push(handler);
  }

  onApplicationBootstrap(): void {
    if (process.env.BACKGROUND_WORKERS_ENABLED === 'false') return;
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** One read: delivers what's new and returns how many events it delivered. */
  async tick(now: Date = new Date()): Promise<number> {
    if (this.busy || process.env.BACKGROUND_WORKERS_ENABLED === 'false') return 0;
    this.busy = true;
    try {
      const rows = await this.prisma.$transaction(async (tx) => {
        const batch = await tx.$queryRaw<{ id: bigint; type: string; payload: Record<string, unknown> }[]>`
          SELECT id, type, payload FROM core.outbox_events
          WHERE published_at IS NULL
          ORDER BY id
          LIMIT ${BATCH}
          FOR UPDATE SKIP LOCKED`;
        if (batch.length > 0) {
          await tx.outboxEvent.updateMany({
            where: { id: { in: batch.map((r) => r.id) } },
            data: { publishedAt: now },
          });
        }
        return batch;
      });

      for (const row of rows) {
        const event = { ...row.payload, type: row.type } as LiveEvent;
        for (const handler of this.handlers) {
          try {
            await handler(event);
          } catch (error) {
            this.logger.warn(`Live event ${row.type} #${row.id} not delivered: ${String(error)}`);
          }
        }
      }

      if (now.getTime() - this.lastCleanup >= CLEAN_EVERY_MS) {
        this.lastCleanup = now.getTime();
        await this.prisma.outboxEvent.deleteMany({
          where: { publishedAt: { lt: new Date(now.getTime() - KEEP_MS) } },
        });
      }
      return rows.length;
    } catch (error) {
      this.logger.warn(`Reading live events failed: ${String(error)}`);
      return 0;
    } finally {
      this.busy = false;
    }
  }
}
