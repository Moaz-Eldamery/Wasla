import { notFound } from '../../shared/api-error.js';
import type { AuditService } from '../../shared/audit.service.js';
import { hasRole, type Caller } from '../../shared/caller.js';
import type { PrismaService } from '../../shared/prisma.service.js';

/** Appointment-only delegation. This does not change clinical record ownership. */
export async function ownedDependent(
  db: PrismaService,
  audit: AuditService,
  caller: Caller,
  id: string,
) {
  const row = hasRole(caller, 'PATIENT')
    ? await db.dependent.findFirst({
        where: { id, caregiverId: caller.id, profile: { active: true } },
        select: { id: true },
      })
    : null;
  if (!row) {
    await audit.record({
      caller,
      action: 'dependent.access',
      entityType: 'account',
      entityId: id,
      outcome: 'DENIED',
    });
    throw notFound();
  }
  return row.id;
}
