import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { ApiError } from '../api-error.js';
import { AuditService } from '../audit.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { OtpService, type SentCode } from '../authentication/otp.service.js';
import { hashPassword } from '../authentication/password.js';
import type { SessionUser } from '../authentication/session.service.js';
import { PrismaService } from '../prisma.service.js';

/** A patient registered at the desk, as the contract shows it (`WalkInPatient`). */
export interface WalkInPatientView {
  patient: { id: string; name: string; phone: string };
  /** True when the phone already belonged to a patient; nothing was changed. */
  existing: boolean;
}

const phoneTaken = () =>
  new ApiError(409, 'PHONE_TAKEN', 'This phone number already has an account.');

/** Accounts. Patients register themselves; staff accounts come from an admin (KAN-36). */
@Injectable()
export class IdentityService {
  private readonly logger = new Logger(IdentityService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Creates an unverified patient and sends a code. A number whose earlier
   * sign-up was never verified starts over with the new name and password;
   * a verified number (or a staff one) is taken.
   */
  async registerPatient(
    name: string,
    phone: string,
    password: string,
    ip?: string,
  ): Promise<SentCode> {
    const existing = await this.prisma.account.findUnique({
      where: { phone },
      select: { id: true, type: true, phoneVerifiedAt: true },
    });
    if (existing && (existing.type !== 'PATIENT' || existing.phoneVerifiedAt)) {
      throw phoneTaken();
    }

    const passwordHash = await hashPassword(password);
    let account: { id: string };
    try {
      account = existing
        ? await this.prisma.account.update({
            where: { id: existing.id },
            data: { name, passwordHash },
            select: { id: true },
          })
        : await this.prisma.account.create({
            data: { type: 'PATIENT', name, phone, passwordHash },
            select: { id: true },
          });
    } catch (error) {
      // Two sign-ups for the same number at once: the second one loses.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw phoneTaken();
      }
      throw error;
    }

    await this.audit.record({
      actor: { id: account.id, type: 'PATIENT' },
      action: 'auth.register',
      outcome: 'SUCCESS',
      ip,
      details: { restarted: Boolean(existing) },
    });
    return this.otp.send({ id: account.id, phone });
  }

  /**
   * A receptionist registers a patient who came without the app (KAN-37).
   * The account has no password anyone knows and an unverified phone, so it
   * can't log in. If the patient signs up in the app later with this phone,
   * sign-up starts the unverified account over and they keep its visits.
   * A phone that already belongs to a patient returns that patient unchanged.
   */
  async registerWalkIn(
    receptionist: SessionUser,
    name: string,
    phone: string,
    ip?: string,
  ): Promise<WalkInPatientView> {
    try {
      const existing = await this.prisma.account.findUnique({
        where: { phone },
        select: { id: true, type: true, name: true, active: true },
      });
      if (existing) {
        if (existing.type !== 'PATIENT' || !existing.active) throw phoneTaken();
        return {
          patient: { id: existing.id, name: existing.name, phone },
          existing: true,
        };
      }

      // Unusable until the patient signs up: nobody ever sees this secret.
      const passwordHash = await hashPassword(
        randomBytes(32).toString('base64url'),
      );
      return await this.prisma.$transaction(async (db) => {
        // ON CONFLICT waits for a concurrent registration, without overwriting
        // the winning patient's name/password or aborting this transaction.
        const created = await db.account.createMany({
          data: [{ type: 'PATIENT', name, phone, passwordHash }],
          skipDuplicates: true,
        });
        const account = await db.account.findUniqueOrThrow({
          where: { phone },
          select: { id: true, name: true, type: true, active: true },
        });
        if (account.type !== 'PATIENT' || !account.active) throw phoneTaken();
        if (created.count > 0)
          await this.audit.record(
            {
              actor: { id: receptionist.id, type: 'STAFF' },
              action: 'auth.register_walk_in',
              entityType: 'account',
              entityId: account.id,
              outcome: 'SUCCESS',
              ip,
            },
            db,
          );
        return {
          patient: { id: account.id, name: account.name, phone },
          existing: created.count === 0,
        };
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      // Prisma failures can include name/phone/hash query arguments.
      this.logger.error('Walk-in registration failed.');
      throw new ApiError(500, 'INTERNAL', 'Something went wrong.');
    }
  }
}
