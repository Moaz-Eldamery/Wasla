import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Prisma } from '../generated/prisma/client.js';
import { rateLimited } from '../api-error.js';

export const LOGIN_WINDOW_MS = 15 * 60_000;
export const LOGIN_FAILURE_LIMIT = 5;
export const SEND_WINDOW_MS = 60 * 60_000;

export interface LimitBucket {
  keyHash: string;
  windowStartedAt: Date;
  attempts: number;
  attemptedAt: Date[];
}

/** Postgres counters with a lock even when the key has no row yet. */
@Injectable()
export class RateLimitService {
  async acquire(
    db: Prisma.TransactionClient,
    scope: string,
    identifier: string,
    periodMs: number,
    now: Date,
  ): Promise<LimitBucket> {
    const keyHash = createHash('sha256')
      .update(`${scope}:${identifier}`)
      .digest('hex');
    await db.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${keyHash}, 0))`;
    const row = await db.rateLimit.findUnique({ where: { keyHash } });
    if (row?.blockedUntil && row.blockedUntil > now) {
      throw rateLimited(
        Math.max(
          1,
          Math.ceil((row.blockedUntil.getTime() - now.getTime()) / 1000),
        ),
      );
    }
    const attemptedAt =
      row?.attemptedAt.filter(
        (at) => at.getTime() > now.getTime() - periodMs,
      ) ?? [];
    return {
      keyHash,
      windowStartedAt: attemptedAt[0] ?? now,
      attempts: attemptedAt.length,
      attemptedAt,
    };
  }

  async increment(
    db: Prisma.TransactionClient,
    bucket: LimitBucket,
    limit: number,
    blockedUntil: Date,
    now: Date,
  ): Promise<void> {
    const data = {
      windowStartedAt: bucket.windowStartedAt,
      attempts: bucket.attempts + 1,
      attemptedAt: [...bucket.attemptedAt, now],
      blockedUntil: bucket.attempts + 1 >= limit ? blockedUntil : null,
    };
    await db.rateLimit.upsert({
      where: { keyHash: bucket.keyHash },
      create: { keyHash: bucket.keyHash, ...data },
      update: data,
    });
  }

  async spendCode(
    db: Prisma.TransactionClient,
    scope: string,
    identifier: string,
    now: Date,
  ): Promise<void> {
    const bucket = await this.acquire(
      db,
      scope,
      identifier,
      SEND_WINDOW_MS,
      now,
    );
    await this.increment(
      db,
      bucket,
      3,
      new Date(bucket.windowStartedAt.getTime() + SEND_WINDOW_MS),
      now,
    );
  }
}
