import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { unauthenticated } from '../api-error.js';
import { AuditService } from '../audit.service.js';
import { accountOperation } from '../authentication/recovery.service.js';
import { SessionService } from '../authentication/session.service.js';
import { PrismaService } from '../prisma.service.js';
import type { PatientSession } from './patient.guard.js';

@Injectable()
export class PushDeviceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  execute(
    patient: PatientSession,
    registration?: { token: string; language: 'ar' | 'en' } | null,
  ) {
    return accountOperation(() =>
      this.prisma.$transaction(async (db) => {
        // Same order as recovery: account, session, destination. Revocation cannot race a registration.
        await db.$queryRaw`SELECT id FROM auth.accounts WHERE id = ${patient.user.id}::uuid FOR UPDATE`;
        const user = await this.sessions.validate(
          patient.token,
          new Date(),
          db,
        );
        if (!user || user.id !== patient.user.id || user.type !== 'PATIENT')
          throw unauthenticated();
        const hash = createHash('sha256').update(patient.token).digest('hex');
        const [session] = await db.$queryRaw<
          { id: string; expires_at: Date }[]
        >`
        SELECT id, expires_at FROM auth.sessions WHERE token_hash = ${hash} AND revoked_at IS NULL AND expires_at > now() FOR UPDATE`;
        if (!session) throw unauthenticated();
        if (registration !== undefined) {
          await db.pushDevice.updateMany({
            where: { sessionId: session.id },
            data: { enabled: false },
          });
          if (registration) {
            const data = {
              patientId: user.id,
              sessionId: session.id,
              expiresAt: session.expires_at,
              enabled: true,
              language: registration.language,
            };
            await db.pushDevice.upsert({
              where: { token: registration.token },
              create: { ...data, token: registration.token },
              update: data,
            });
          }
          await this.audit.record(
            {
              actor: user,
              action: registration ? 'push.enable' : 'push.disable',
              outcome: 'SUCCESS',
            },
            db,
          );
        }
        return {
          enabled: Boolean(
            await db.pushDevice.findFirst({
              where: {
                sessionId: session.id,
                patientId: user.id,
                enabled: true,
                expiresAt: { gt: new Date() },
              },
              select: { id: true },
            }),
          ),
        };
      }),
    );
  }
}
