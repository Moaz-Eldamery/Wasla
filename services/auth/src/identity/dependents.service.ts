import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { AuditService } from '../audit.service.js';
import { unauthenticated } from '../api-error.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma.service.js';
import { hashPassword } from '../authentication/password.js';
import { SessionService } from '../authentication/session.service.js';
import { accountOperation } from '../authentication/recovery.service.js';
import type { PatientSession } from './patient.guard.js';

const select = {
  id: true,
  relationship: true,
  createdAt: true,
  profile: { select: { name: true } },
} satisfies Prisma.DependentSelect;
const view = (row: Prisma.DependentGetPayload<{ select: typeof select }>) => ({
  id: row.id,
  name: row.profile.name,
  relationship: row.relationship,
  createdAt: row.createdAt,
});
@Injectable()
export class DependentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}
  private async authorize(
    db: Prisma.TransactionClient,
    patient: PatientSession,
  ) {
    await db.$queryRaw`SELECT id FROM auth.accounts WHERE id = ${patient.user.id}::uuid FOR UPDATE`;
    const current = await this.sessions.validate(patient.token, new Date(), db);
    if (
      !current ||
      current.type !== 'PATIENT' ||
      current.id !== patient.user.id
    )
      throw unauthenticated();
  }
  list(patient: PatientSession) {
    return accountOperation(() =>
      this.prisma.$transaction(async (db) => {
        await this.authorize(db, patient);
        const rows = await db.dependent.findMany({
          where: { caregiverId: patient.user.id },
          select,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
        await this.audit.record(
          { actor: patient.user, action: 'dependent.list', outcome: 'SUCCESS' },
          db,
        );
        return rows.map(view);
      }),
    );
  }
  create(patient: PatientSession, name: string, relationship: string) {
    return accountOperation(async () => {
      const passwordHash = await hashPassword(
        randomBytes(32).toString('base64url'),
      );
      return this.prisma.$transaction(async (db) => {
        await this.authorize(db, patient);
        const profile = await db.account.create({
          data: { type: 'PATIENT', name, managedOnly: true, passwordHash },
          select: { id: true },
        });
        const saved = await db.dependent.create({
          data: { id: profile.id, caregiverId: patient.user.id, relationship },
          select,
        });
        await this.audit.record(
          {
            actor: patient.user,
            action: 'dependent.create',
            entityType: 'account',
            entityId: profile.id,
            outcome: 'SUCCESS',
          },
          db,
        );
        return view(saved);
      });
    });
  }
}
