import { Injectable } from '@nestjs/common';
import { ApiError, unauthenticated } from '../api-error.js';
import { AuditService } from '../audit.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma.service.js';
import {
  RecoveryService,
  accountOperation,
} from '../authentication/recovery.service.js';
import { RateLimitService } from '../authentication/rate-limit.service.js';
import { SessionService } from '../authentication/session.service.js';
import type { ConfirmPhoneChangeDto } from '../authentication/dto/recovery.dto.js';
import type { PatientSession } from './patient.guard.js';
import type { UpdatePatientProfileDto } from './dto/profile.dto.js';

const profileSelect = {
  id: true,
  name: true,
  phone: true,
  emergencyContactName: true,
  emergencyContactPhone: true,
} satisfies Prisma.AccountSelect;
type ProfileRow = Prisma.AccountGetPayload<{ select: typeof profileSelect }>;
const view = (row: ProfileRow) => ({
  id: row.id,
  name: row.name,
  phone: row.phone!,
  emergencyContact:
    row.emergencyContactName && row.emergencyContactPhone
      ? { name: row.emergencyContactName, phone: row.emergencyContactPhone }
      : null,
});

@Injectable()
export class PatientProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly codes: RecoveryService,
    private readonly limits: RateLimitService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  get(patient: PatientSession, ip?: string) {
    return accountOperation(() =>
      this.prisma.$transaction(async (db) => {
        await this.lockPatient(db, patient);
        const row = await db.account.findUniqueOrThrow({
          where: { id: patient.user.id },
          select: profileSelect,
        });
        await this.record(db, patient, 'patient.profile.read', ip);
        return view(row);
      }),
    );
  }

  update(patient: PatientSession, input: UpdatePatientProfileDto, ip?: string) {
    return accountOperation(() =>
      this.prisma.$transaction(async (db) => {
        await this.lockPatient(db, patient);
        const row = await db.account.update({
          where: { id: patient.user.id },
          data: {
            name: input.name,
            emergencyContactName: input.emergencyContact?.name ?? null,
            emergencyContactPhone: input.emergencyContact?.phone ?? null,
          },
          select: profileSelect,
        });
        await this.record(db, patient, 'patient.profile.update', ip);
        return view(row);
      }),
    );
  }

  requestPhone(patient: PatientSession, phone: string, ip?: string) {
    return accountOperation(() =>
      this.prisma.$transaction(async (db) => {
        const now = new Date();
        // Rate locks precede account locks, matching the reset/login lock order.
        await this.limits.spendCode(
          db,
          'phone-change-sender',
          patient.user.id,
          now,
        );
        await this.limits.spendCode(db, 'otp-send', phone, now);
        await this.lockPatient(db, patient);
        await this.assertFree(db, phone);
        const sent = await this.codes.issue(
          db,
          patient.user.id,
          phone,
          'PHONE_CHANGE',
          now,
        );
        await this.record(db, patient, 'patient.phone_change.request', ip);
        return sent;
      }),
    );
  }

  async confirmPhone(
    patient: PatientSession,
    input: ConfirmPhoneChangeDto,
    ip?: string,
  ) {
    return accountOperation(async () => {
      const result = await this.prisma.$transaction(async (db) => {
        const now = new Date();
        await this.lockPatient(db, patient);
        const error = await this.codes.check(
          db,
          patient.user.id,
          input.phone,
          'PHONE_CHANGE',
          input.code,
          now,
        );
        if (error) {
          await this.record(db, patient, 'patient.phone_change', ip, 'FAILED');
          return error;
        }
        await this.assertFree(db, input.phone);
        const row = await db.account.update({
          where: { id: patient.user.id },
          data: { phone: input.phone, phoneVerifiedAt: now },
          select: profileSelect,
        });
        await this.codes.invalidate(db, patient.user.id, now);
        await this.record(db, patient, 'patient.phone_change', ip);
        return view(row);
      });
      if (result instanceof ApiError) throw result;
      return result;
    });
  }

  private async lockPatient(
    db: Prisma.TransactionClient,
    patient: PatientSession,
  ) {
    await this.codes.lockAccount(db, patient.user.id);
    const user = await this.sessions.validate(patient.token, new Date(), db);
    if (!user || user.id !== patient.user.id || user.type !== 'PATIENT')
      throw unauthenticated();
  }

  private async assertFree(
    db: Prisma.TransactionClient,
    phone: string,
  ): Promise<void> {
    if (
      await db.account.findUnique({ where: { phone }, select: { id: true } })
    ) {
      throw new ApiError(
        409,
        'PHONE_TAKEN',
        'This phone number already has an account.',
      );
    }
  }

  private record(
    db: Prisma.TransactionClient,
    patient: PatientSession,
    action: string,
    ip?: string,
    outcome: 'SUCCESS' | 'FAILED' = 'SUCCESS',
  ) {
    return this.audit.record(
      {
        actor: { id: patient.user.id, type: 'PATIENT' },
        action,
        entityType: 'account',
        entityId: patient.user.id,
        outcome,
        ip,
      },
      db,
    );
  }
}
