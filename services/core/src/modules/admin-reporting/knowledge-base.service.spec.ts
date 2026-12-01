import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiClientService } from '../../shared/ai-client.service.js';
import type { ApiError } from '../../shared/api-error.js';
import type { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import type { PrismaService } from '../../shared/prisma.service.js';
import { KnowledgeBaseService } from './knowledge-base.service.js';

const admin: Caller = {
  id: 'a0000000-0000-4000-8000-000000000001',
  type: 'STAFF',
  roles: ['ADMIN'],
};
const doctor: Caller = {
  id: 'd0000000-0000-4000-8000-000000000001',
  type: 'STAFF',
  roles: ['DOCTOR'],
};
const ENTRY = 'e0000000-0000-4000-8000-000000000001';
const TEXT = {
  category: 'referrals' as const,
  title: { en: 'Neurology', ar: 'الأعصاب' },
  content: { en: 'Migraine.', ar: 'الصداع النصفي.' },
};
const version = (extra: object = {}) => ({
  id: 'v1',
  version: 1,
  ...TEXT,
  status: 'PENDING_REVIEW',
  changedBy: admin.id,
  changedAt: '2026-12-01T10:00:00Z',
  reviewedBy: null,
  reviewedAt: null,
  reviewComment: null,
  ...extra,
});
const entry = (extra: object = {}) => ({
  id: ENTRY,
  sourceId: 'KB-045',
  ...TEXT,
  active: false,
  publishedVersion: null,
  updatedAt: '2026-12-01T10:00:00Z',
  pending: version(),
  ...extra,
});

function setup(replies: Record<string, unknown>) {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    const path = new URL(url).pathname.replace('/internal/knowledge-base', '');
    return new Response(JSON.stringify(replies[path] ?? {}), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const prisma = {
    account: {
      findMany: vi.fn().mockResolvedValue([
        { id: admin.id, name: 'Demo Admin' },
        { id: doctor.id, name: 'Dr. Rania' },
      ]),
    },
  };
  const service = new KnowledgeBaseService(
    new AiClientService(),
    audit as unknown as AuditService,
    prisma as unknown as PrismaService,
  );
  const sent = (path: string): unknown => {
    const call = fetchMock.mock.calls.find(([url]) =>
      url.endsWith(`/internal/knowledge-base${path}`),
    );
    return JSON.parse(call?.[1]?.body as string);
  };
  return { service, audit, sent };
}

describe('KnowledgeBaseService', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lists entries with the name of whoever made a pending change', async () => {
    const { service } = setup({ '/entries/list': { entries: [entry()] } });

    const [first] = await service.list();

    expect(first.pending).toMatchObject({
      changedByName: 'Demo Admin',
      status: 'PENDING_REVIEW',
    });
    expect(first.pending).not.toHaveProperty('changedBy');
  });

  it('creates an entry as the admin, audits it and returns it with its versions', async () => {
    const detail = { status: 'OK', entry: entry({ versions: [version()] }) };
    const { service, audit, sent } = setup({
      '/entries': detail,
      '/entries/get': detail,
    });

    const created = await service.create(admin, TEXT);

    expect(sent('/entries')).toEqual({ ...TEXT, actorId: admin.id });
    expect(created.versions[0]).toMatchObject({
      version: 1,
      changedByName: 'Demo Admin',
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'knowledge_base.create',
        entityId: ENTRY,
      }),
    );
  });

  it('turns NOT_FOUND into 404 and INVALID into 409 with the reason', async () => {
    const missing = setup({ '/entries/active': { status: 'NOT_FOUND' } });
    const e404 = (await missing.service
      .setActive(admin, ENTRY, false)
      .catch((e: unknown) => e)) as ApiError;
    expect(e404.code).toBe('NOT_FOUND');
    expect(missing.audit.record).not.toHaveBeenCalled();

    const never = setup({
      '/entries/active': {
        status: 'INVALID',
        message: 'This entry has never been approved.',
      },
    });
    const e409 = (await never.service
      .setActive(admin, ENTRY, true)
      .catch((e: unknown) => e)) as ApiError;
    expect(e409.code).toBe('INVALID_TRANSITION');
    expect(JSON.stringify(e409.getResponse())).toContain('never been approved');
  });

  it("records a doctor's review with the decision and comment", async () => {
    const { service, audit, sent } = setup({
      '/reviews/decide': { status: 'OK' },
    });

    await service.review(
      doctor,
      'v1',
      'REJECTED',
      'Epilepsy belongs here too.',
    );

    expect(sent('/reviews/decide')).toEqual({
      versionId: 'v1',
      decision: 'REJECTED',
      comment: 'Epilepsy belongs here too.',
      actorId: doctor.id,
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'knowledge_base.review.reject',
        entityId: 'v1',
      }),
    );
  });

  it('lists the changes waiting for a doctor with who proposed them', async () => {
    const { service } = setup({
      '/reviews/list': {
        reviews: [
          {
            versionId: 'v1',
            entryId: ENTRY,
            sourceId: 'KB-045',
            version: 1,
            proposed: TEXT,
            current: null,
            changedBy: admin.id,
            changedAt: '2026-12-01T10:00:00Z',
          },
        ],
      },
    });

    expect(await service.reviews()).toEqual([
      expect.objectContaining({
        versionId: 'v1',
        current: null,
        changedByName: 'Demo Admin',
      }),
    ]);
  });
});
