import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiClientService } from '../../shared/ai-client.service.js';
import { ApiError } from '../../shared/api-error.js';
import type { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import type { FileStorageService } from '../../shared/file-storage.service.js';
import type { PrismaService } from '../../shared/prisma.service.js';
import type { RecordAccessService } from '../../shared/record-access.service.js';
import { ResultExplanationsService } from './result-explanations.service.js';

const doctor: Caller = { id: 'doc-1', type: 'STAFF', roles: ['DOCTOR'] } as Caller;
const TEST = '11111111-1111-4111-8111-111111111111';

interface Row {
  id: string;
  version: number;
  status: 'DRAFT' | 'APPROVED' | 'REJECTED';
  source: 'AI' | 'DOCTOR';
  textEn: string;
  textAr: string;
  flaggedNumbers: unknown;
  createdAt: Date;
  reviewedAt: Date | null;
  testOrderId: string;
}

function setup(opts: { contentType?: string; status?: string; rows?: Row[]; ai?: unknown } = {}) {
  const rows: Row[] = opts.rows ?? [];
  const prisma = {
    testResultFile: {
      findUnique: vi.fn().mockResolvedValue({
        storageKey: 'k',
        contentType: opts.contentType ?? 'application/pdf',
        testOrder: { testName: 'CBC' },
      }),
    },
    resultExplanation: {
      findMany: vi.fn(async ({ where }: { where: { status?: string } }) =>
        rows
          .filter((r) => !where.status || r.status === where.status)
          .sort((a, b) => b.version - a.version),
      ),
      findFirst: vi.fn(async () => [...rows].sort((a, b) => b.version - a.version)[0] ?? null),
      findUnique: vi.fn(async ({ where }: { where: { testOrderId_version: { version: number } } }) =>
        rows.find((r) => r.version === where.testOrderId_version.version) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Omit<Row, 'id' | 'status' | 'createdAt' | 'reviewedAt'> }) => {
        rows.push({ ...data, id: `row-${data.version}`, status: 'DRAFT', createdAt: new Date(), reviewedAt: null });
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        Object.assign(rows.find((r) => r.id === where.id)!, data);
      }),
    },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const access = { test: vi.fn().mockResolvedValue({ status: opts.status ?? 'AWAITING_REVIEW' }) };
  const storage = { get: vi.fn().mockResolvedValue(Readable.from([Buffer.from('%PDF-1.4 fake')])) };
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify(opts.ai ?? {}), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  const service = new ResultExplanationsService(
    prisma as unknown as PrismaService,
    access as unknown as RecordAccessService,
    audit as unknown as AuditService,
    storage as unknown as FileStorageService,
    new AiClientService(),
  );
  return { service, rows, audit, access, fetchMock };
}

const draftRow = (version: number, flagged: unknown[] = [], status: Row['status'] = 'DRAFT'): Row => ({
  id: `row-${version}`,
  testOrderId: TEST,
  version,
  status,
  source: 'AI',
  textEn: `EN ${version}`,
  textAr: `AR ${version}`,
  flaggedNumbers: flagged,
  createdAt: new Date('2026-11-30T10:00:00Z'),
  reviewedAt: null,
});

const code = async (promise: Promise<unknown>) => ((await promise.catch((e: unknown) => e)) as ApiError).code;

describe('ResultExplanationsService (KAN-51)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('drafts from a PDF: sends only the test name and file, stores an AI version with its flags', async () => {
    const { service, rows, fetchMock, access, audit } = setup({
      ai: {
        status: 'DRAFTED',
        textEn: 'Hemoglobin is 12.1 g/dL.',
        textAr: 'الهيموجلوبين 12.1 g/dL.',
        flaggedNumbers: [{ value: '12.1 g/dl', language: 'en' }],
      },
    });

    const view = await service.draft(doctor, TEST);

    expect(access.test).toHaveBeenCalledWith(doctor, TEST, 'doctor', 'result_explanation.draft');
    const sent = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(Object.keys(sent).sort()).toEqual(['pdfBase64', 'testName']);
    expect(Buffer.from(sent.pdfBase64, 'base64').toString()).toBe('%PDF-1.4 fake');
    expect(rows[0]).toMatchObject({ version: 1, source: 'AI', createdById: 'doc-1' });
    expect(view.canDraft).toBe(true);
    expect(view.versions[0]).toMatchObject({
      version: 1,
      status: 'DRAFT',
      source: 'AI',
      text: { en: 'Hemoglobin is 12.1 g/dL.', ar: 'الهيموجلوبين 12.1 g/dL.' },
      flaggedNumbers: [{ value: '12.1 g/dl', language: 'en' }],
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'result_explanation.draft', entityId: TEST }),
      expect.anything(),
    );
  });

  it('never sends an image or an unreadable PDF to the AI as a draft', async () => {
    const image = setup({ contentType: 'image/png' });
    expect(await code(image.service.draft(doctor, TEST))).toBe('EXPLANATION_NEEDS_PDF');
    expect(image.fetchMock).not.toHaveBeenCalled();

    const scan = setup({ ai: { status: 'UNREADABLE' } });
    expect(await code(scan.service.draft(doctor, TEST))).toBe('EXPLANATION_NEEDS_PDF');
    expect(scan.rows).toEqual([]);
  });

  it('refuses before the result is uploaded', async () => {
    expect(await code(setup({ status: 'IN_PROGRESS' }).service.draft(doctor, TEST))).toBe(
      'INVALID_TRANSITION',
    );
  });

  it("keeps every version: the doctor's edit is a new version", async () => {
    const { service, rows } = setup({ rows: [draftRow(1, [{ value: '9', language: 'en' }])] });

    const view = await service.write(doctor, TEST, { en: 'Fixed', ar: 'مصحح' });

    expect(rows).toHaveLength(2);
    expect(view.versions.map((v) => [v.version, v.source])).toEqual([
      [2, 'DOCTOR'],
      [1, 'AI'],
    ]);
  });

  it('will not approve a draft whose numbers do not match the report', async () => {
    const { service, rows } = setup({ rows: [draftRow(1, [{ value: '9', language: 'en' }])] });

    expect(await code(service.review(doctor, TEST, 1, 'APPROVED'))).toBe('EXPLANATION_HAS_MISMATCHES');
    expect(rows[0].status).toBe('DRAFT');
  });

  it('approves or rejects only a draft, and records who and when', async () => {
    const { service, rows, audit } = setup({ rows: [draftRow(1), draftRow(2)] });

    await service.review(doctor, TEST, 2, 'APPROVED');
    await service.review(doctor, TEST, 1, 'REJECTED');

    expect(rows.map((r) => r.status)).toEqual(['REJECTED', 'APPROVED']);
    expect(rows[1]).toMatchObject({ reviewedById: 'doc-1', reviewedAt: expect.any(Date) });
    expect(await code(service.review(doctor, TEST, 2, 'REJECTED'))).toBe('INVALID_TRANSITION');
    expect(await code(service.review(doctor, TEST, 9, 'APPROVED'))).toBe('NOT_FOUND');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'result_explanation.approve' }),
      expect.anything(),
    );
  });

  it('gives the patient the newest approved version only', async () => {
    const { service } = setup({
      rows: [
        draftRow(1, [], 'APPROVED'),
        draftRow(2, [], 'APPROVED'),
        draftRow(3, [], 'DRAFT'),
      ],
    });

    const approved = await service.approvedFor([TEST]);

    expect(approved.get(TEST)).toEqual({ en: 'EN 2', ar: 'AR 2' });
  });
});
