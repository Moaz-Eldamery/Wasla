import type { PrismaService } from '../shared/prisma.service.js';
import { publishEvent } from './outbox.js';
import { OutboxPoller } from './outbox.poller.js';

const NOW = new Date('2026-11-30T20:00:00Z');

function setup(
  rows: { id: bigint; type: string; payload: Record<string, unknown> }[] = [],
) {
  const prisma = {
    $queryRaw: vi.fn().mockResolvedValue(rows),
    outboxEvent: {
      updateMany: vi.fn().mockResolvedValue({ count: rows.length }),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const poller = new OutboxPoller(prisma as unknown as PrismaService);
  return { prisma, poller };
}

describe('publishEvent', () => {
  it('saves only the IDs, in the transaction it is given', async () => {
    const tx = { outboxEvent: { create: vi.fn() } };
    await publishEvent(tx as never, {
      type: 'appointment.changed',
      appointmentId: 'a1',
    });
    expect(tx.outboxEvent.create).toHaveBeenCalledWith({
      data: { type: 'appointment.changed', payload: { appointmentId: 'a1' } },
    });
  });
});

describe('OutboxPoller.tick', () => {
  it('leaves events for the active server when this process is passive', async () => {
    const { prisma, poller } = setup([
      { id: 1n, type: 'appointment.changed', payload: { appointmentId: 'a1' } },
    ]);
    vi.stubEnv('BACKGROUND_WORKERS_ENABLED', 'false');
    try {
      expect(await poller.tick(NOW)).toBe(0);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('marks new events as published and hands each to every handler, in order', async () => {
    const { prisma, poller } = setup([
      { id: 1n, type: 'appointment.changed', payload: { appointmentId: 'a1' } },
      { id: 2n, type: 'slots.changed', payload: { clinicId: 'c1' } },
    ]);
    const seen: unknown[] = [];
    poller.subscribe((e) => {
      seen.push(e);
      return Promise.resolve();
    });

    expect(await poller.tick(NOW)).toBe(2);
    expect(prisma.outboxEvent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1n, 2n] } },
      data: { publishedAt: NOW },
    });
    expect(seen).toEqual([
      { type: 'appointment.changed', appointmentId: 'a1' },
      { type: 'slots.changed', clinicId: 'c1' },
    ]);
  });

  it('keeps going when a handler fails', async () => {
    const { poller } = setup([
      { id: 1n, type: 'test.changed', payload: { testId: 't1' } },
      { id: 2n, type: 'test.changed', payload: { testId: 't2' } },
    ]);
    const ok = vi.fn().mockResolvedValue(undefined);
    poller.subscribe(() => Promise.reject(new Error('socket down')));
    poller.subscribe(ok);

    expect(await poller.tick(NOW)).toBe(2);
    expect(ok).toHaveBeenCalledTimes(2);
  });

  it('leaves the table alone when there is nothing new, and deletes events delivered over a day ago', async () => {
    const { prisma, poller } = setup([]);
    expect(await poller.tick(NOW)).toBe(0);
    expect(prisma.outboxEvent.updateMany).not.toHaveBeenCalled();
    expect(prisma.outboxEvent.deleteMany).toHaveBeenCalledWith({
      where: { publishedAt: { lt: new Date('2026-11-29T20:00:00Z') } },
    });
  });

  it('survives the database being unreachable', async () => {
    const { prisma, poller } = setup();
    prisma.$transaction.mockRejectedValueOnce(new Error('connection refused'));
    expect(await poller.tick(NOW)).toBe(0);
  });
});
