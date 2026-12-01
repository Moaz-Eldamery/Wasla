import { Injectable, Logger } from '@nestjs/common';
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { ApiError } from '../api-error.js';
import { AuditService } from '../audit.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma.service.js';
import {
  CODE_TTL_MS,
  MAX_WRONG_GUESSES,
  type SentCode,
} from './otp.service.js';
import { hashPassword } from './password.js';
import { RateLimitService } from './rate-limit.service.js';
import { SessionService } from './session.service.js';
import type { ResetPasswordDto } from './dto/recovery.dto.js';

type Purpose = 'PASSWORD_RESET' | 'PHONE_CHANGE';
const digest = (code: string) => createHash('sha256').update(code).digest();
export const invalidRecoveryCode = () =>
  new ApiError(400, 'CODE_INVALID', 'Invalid or expired code.');

/** Do not log Prisma errors containing passwords, codes or contact fields. */
export async function accountOperation<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new ApiError(
        409,
        'PHONE_TAKEN',
        'This phone number already has an account.',
      );
    }
    new Logger('AccountRecovery').error('Account operation failed.');
    throw new ApiError(500, 'INTERNAL', 'Something went wrong.');
  }
}

@Injectable()
export class RecoveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
    private readonly limits: RateLimitService,
  ) {}

  requestReset(phone: string, ip?: string): Promise<SentCode> {
    return accountOperation(() =>
      this.prisma.$transaction(async (db) => {
        const now = new Date();
        await this.limits.spendCode(db, 'otp-send', phone, now);
        let patient = await this.eligible(db, phone);
        if (patient) {
          await this.lockAccount(db, patient.id);
          patient = await this.eligible(db, phone);
        }
        // Always return the same shape, even in the simulated-SMS prototype.
        const sent = patient
          ? await this.issue(db, patient.id, phone, 'PASSWORD_RESET', now)
          : {
              expiresAt: new Date(now.getTime() + CODE_TTL_MS),
              simulatedCode: String(randomInt(1_000_000)).padStart(6, '0'),
            };
        await this.audit.record(
          {
            actor: patient ? { id: patient.id, type: 'PATIENT' } : null,
            action: 'auth.password_reset.request',
            outcome: 'SUCCESS',
            ip,
          },
          db,
        );
        return sent;
      }),
    );
  }

  async resetPassword(input: ResetPasswordDto, ip?: string): Promise<void> {
    return accountOperation(async () => {
      const passwordHash = await hashPassword(input.password);
      const error = await this.prisma.$transaction(
        async (db) => {
          const now = new Date();
          let patient = await this.eligible(db, input.phone);
          if (patient) {
            await this.lockAccount(db, patient.id);
            patient = await this.eligible(db, input.phone);
          }
          const invalid = patient
            ? await this.check(
                db,
                patient.id,
                input.phone,
                'PASSWORD_RESET',
                input.code,
                now,
              )
            : invalidRecoveryCode();
          const actor = patient
            ? { id: patient.id, type: 'PATIENT' as const }
            : null;
          if (invalid || !patient) {
            await this.audit.record(
              { actor, action: 'auth.password_reset', outcome: 'FAILED', ip },
              db,
            );
            return invalid ?? invalidRecoveryCode();
          }
          await db.account.update({
            where: { id: patient.id },
            data: { passwordHash },
            select: { id: true },
          });
          const revoked = await this.sessions.revokeAll(patient.id, db, now);
          await this.invalidate(db, patient.id, now);
          await this.audit.record(
            {
              actor,
              action: 'auth.password_reset',
              outcome: 'SUCCESS',
              ip,
              details: { sessionsRevoked: revoked.count },
            },
            db,
          );
          return null;
        },
        { timeout: 15_000 },
      );
      if (error) throw error;
    });
  }

  async lockAccount(
    db: Prisma.TransactionClient,
    accountId: string,
  ): Promise<void> {
    await db.$queryRaw`SELECT id FROM auth.accounts WHERE id = ${accountId}::uuid FOR UPDATE`;
  }

  /** Caller holds the account lock, serializing send, verify and replacement. */
  async issue(
    db: Prisma.TransactionClient,
    accountId: string,
    phone: string,
    purpose: Purpose,
    now: Date,
  ): Promise<SentCode> {
    await db.otpCode.updateMany({
      where: { accountId, purpose, consumedAt: null },
      data: { consumedAt: now },
    });
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    const expiresAt = new Date(now.getTime() + CODE_TTL_MS);
    await db.otpCode.create({
      data: {
        accountId,
        purpose,
        targetPhone: phone,
        codeHash: digest(code).toString('hex'),
        expiresAt,
        createdAt: now,
      },
      select: { id: true },
    });
    // The request response is the simulated SMS; no code is written to audit.
    return { expiresAt, simulatedCode: code };
  }

  /** Returns failures so wrong guesses commit before the HTTP error is thrown. */
  async check(
    db: Prisma.TransactionClient,
    accountId: string,
    phone: string,
    purpose: Purpose,
    code: string,
    now: Date,
  ): Promise<ApiError | null> {
    const latest = await db.otpCode.findFirst({
      where: { accountId, purpose, targetPhone: phone, consumedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    if (
      !latest ||
      latest.expiresAt <= now ||
      latest.attempts >= MAX_WRONG_GUESSES
    )
      return invalidRecoveryCode();
    const stored = Buffer.from(latest.codeHash, 'hex');
    const valid = stored.length === 32 && timingSafeEqual(stored, digest(code));
    await db.otpCode.update({
      where: { id: latest.id },
      data: valid ? { consumedAt: now } : { attempts: { increment: 1 } },
      select: { id: true },
    });
    return valid ? null : invalidRecoveryCode();
  }

  async invalidate(
    db: Prisma.TransactionClient,
    accountId: string,
    now: Date,
  ): Promise<void> {
    await db.otpCode.updateMany({
      where: {
        accountId,
        purpose: { in: ['PASSWORD_RESET', 'PHONE_CHANGE'] },
        consumedAt: null,
      },
      data: { consumedAt: now },
    });
  }

  private eligible(db: Prisma.TransactionClient, phone: string) {
    return db.account.findFirst({
      where: {
        phone,
        type: 'PATIENT',
        active: true,
        phoneVerifiedAt: { not: null },
      },
      select: { id: true },
    });
  }
}
