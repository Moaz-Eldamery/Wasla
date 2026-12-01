import type { Prisma } from '../../generated/prisma/client.js';

/** All slot holders and staff mutations take these locks before appointment locks. */
export async function lockSlots(
  db: Prisma.TransactionClient,
  ids: string[],
): Promise<void> {
  for (const id of [
    ...new Set(ids.map((value) => value.toLowerCase())),
  ].sort()) {
    await db.$queryRaw`SELECT id FROM core.slots WHERE id = ${id}::uuid FOR UPDATE`;
  }
}
