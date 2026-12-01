import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { AiClientService, defaultAiTimeoutMs } from '../../shared/ai-client.service.js';
import { ApiError, notFound } from '../../shared/api-error.js';
import { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import type { LocalizedText } from '../../shared/clinic.views.js';
import { FileStorageService } from '../../shared/file-storage.service.js';
import { PrismaService } from '../../shared/prisma.service.js';
import { RecordAccessService } from '../../shared/record-access.service.js';
import {
  explanationSelect,
  toVersionView,
  type FlaggedNumber,
  type ResultExplanationView,
} from './result-explanations.views.js';

const AI_PATH = '/internal/results/explanation';
const AI_TIMEOUT_MS = 60_000;
const PDF = 'application/pdf';

interface AiDraft {
  status: 'DRAFTED' | 'UNREADABLE';
  textEn?: string;
  textAr?: string;
  flaggedNumbers?: FlaggedNumber[];
}

const isAiDraft = (value: unknown): value is AiDraft => {
  if (typeof value !== 'object' || value === null) return false;
  const draft = value as Partial<AiDraft>;
  if (draft.status === 'UNREADABLE') return true;
  return (
    draft.status === 'DRAFTED' &&
    typeof draft.textEn === 'string' &&
    draft.textEn.trim() !== '' &&
    typeof draft.textAr === 'string' &&
    draft.textAr.trim() !== '' &&
    (draft.flaggedNumbers === undefined ||
      (Array.isArray(draft.flaggedNumbers) &&
        draft.flaggedNumbers.every(
          (f) => typeof f?.value === 'string' && (f.language === 'en' || f.language === 'ar'),
        )))
  );
};

const needsPdf = () =>
  new ApiError(
    409,
    'EXPLANATION_NEEDS_PDF',
    'Only a PDF with text can get an AI draft. Write the explanation instead.',
  );
const notReady = () =>
  new ApiError(409, 'INVALID_TRANSITION', 'The result has not been uploaded yet.');

/**
 * Plain-language result explanations (KAN-51). The test's own doctor (the same
 * check as releasing the result) asks for an AI draft of a PDF result, or writes
 * one, then approves or rejects it. Every change is a new version; nothing is
 * deleted. A draft whose numbers don't match the report can't be approved. The
 * patient sees only the newest approved version, once the result is released.
 */
@Injectable()
export class ResultExplanationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: RecordAccessService,
    private readonly audit: AuditService,
    private readonly storage: FileStorageService,
    private readonly ai: AiClientService,
  ) {}

  async get(caller: Caller, testId: string): Promise<ResultExplanationView> {
    await this.access.test(caller, testId, 'doctor', 'result_explanation.read');
    return this.view(testId);
  }

  async draft(caller: Caller, testId: string): Promise<ResultExplanationView> {
    const test = await this.access.test(caller, testId, 'doctor', 'result_explanation.draft');
    if (test.status !== 'AWAITING_REVIEW' && test.status !== 'RELEASED') throw notReady();
    const file = await this.prisma.testResultFile.findUnique({
      where: { testOrderId: testId },
      select: { storageKey: true, contentType: true, testOrder: { select: { testName: true } } },
    });
    if (!file) throw notReady();
    if (file.contentType !== PDF) throw needsPdf();

    const pdf = await this.read(file.storageKey);
    const draft = await this.ai.post(
      AI_PATH,
      { testName: file.testOrder.testName, pdfBase64: pdf.toString('base64') },
      isAiDraft,
      Math.max(AI_TIMEOUT_MS, 2 * defaultAiTimeoutMs()),
    );
    if (draft.status === 'UNREADABLE') throw needsPdf();

    await this.addVersion(caller, testId, 'AI', { en: draft.textEn!, ar: draft.textAr! }, draft.flaggedNumbers ?? [], 'result_explanation.draft');
    return this.view(testId);
  }

  async write(caller: Caller, testId: string, text: LocalizedText): Promise<ResultExplanationView> {
    const test = await this.access.test(caller, testId, 'doctor', 'result_explanation.write');
    if (test.status !== 'AWAITING_REVIEW' && test.status !== 'RELEASED') throw notReady();
    await this.addVersion(caller, testId, 'DOCTOR', text, [], 'result_explanation.write');
    return this.view(testId);
  }

  async review(
    caller: Caller,
    testId: string,
    version: number,
    decision: 'APPROVED' | 'REJECTED',
  ): Promise<ResultExplanationView> {
    const action = decision === 'APPROVED' ? 'result_explanation.approve' : 'result_explanation.reject';
    await this.access.test(caller, testId, 'doctor', action);
    await this.prisma.$transaction(async (tx) => {
      await this.lockTest(tx, testId);
      const row = await tx.resultExplanation.findUnique({
        where: { testOrderId_version: { testOrderId: testId, version } },
        select: { id: true, status: true, flaggedNumbers: true },
      });
      if (!row) throw notFound();
      if (row.status !== 'DRAFT')
        throw new ApiError(409, 'INVALID_TRANSITION', 'Only a draft can be approved or rejected.');
      if (
        decision === 'APPROVED' &&
        Array.isArray(row.flaggedNumbers) &&
        row.flaggedNumbers.length > 0
      )
        throw new ApiError(
          409,
          'EXPLANATION_HAS_MISMATCHES',
          'Some numbers do not match the report. Edit the explanation before approving it.',
        );
      await tx.resultExplanation.update({
        where: { id: row.id },
        data: { status: decision, reviewedById: caller.id, reviewedAt: new Date() },
      });
      await this.record(caller, action, testId, tx);
    });
    return this.view(testId);
  }

  /** The newest approved explanation of each released test, for the patient's results list. */
  async approvedFor(testIds: string[], db: Prisma.TransactionClient = this.prisma) {
    if (testIds.length === 0) return new Map<string, LocalizedText>();
    const rows = await db.resultExplanation.findMany({
      where: { testOrderId: { in: testIds }, status: 'APPROVED', testOrder: { status: 'RELEASED' } },
      select: { testOrderId: true, textEn: true, textAr: true },
      orderBy: { version: 'desc' },
    });
    const approved = new Map<string, LocalizedText>();
    for (const row of rows)
      if (!approved.has(row.testOrderId))
        approved.set(row.testOrderId, { en: row.textEn, ar: row.textAr });
    return approved;
  }

  private async addVersion(
    caller: Caller,
    testId: string,
    source: 'AI' | 'DOCTOR',
    text: LocalizedText,
    flaggedNumbers: FlaggedNumber[],
    action: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await this.lockTest(tx, testId);
      const latest = await tx.resultExplanation.findFirst({
        where: { testOrderId: testId },
        select: { version: true },
        orderBy: { version: 'desc' },
      });
      await tx.resultExplanation.create({
        data: {
          testOrderId: testId,
          version: (latest?.version ?? 0) + 1,
          source,
          textEn: text.en,
          textAr: text.ar,
          flaggedNumbers: flaggedNumbers as unknown as Prisma.InputJsonValue,
          createdById: caller.id,
        },
      });
      await this.record(caller, action, testId, tx);
    });
  }

  private async view(testId: string): Promise<ResultExplanationView> {
    const [file, rows] = await Promise.all([
      this.prisma.testResultFile.findUnique({
        where: { testOrderId: testId },
        select: { contentType: true },
      }),
      this.prisma.resultExplanation.findMany({
        where: { testOrderId: testId },
        select: explanationSelect,
        orderBy: { version: 'desc' },
      }),
    ]);
    return { testId, canDraft: file?.contentType === PDF, versions: rows.map(toVersionView) };
  }

  private async read(key: string): Promise<Buffer> {
    const stream = await this.storage.get(key);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
    return Buffer.concat(chunks);
  }

  private async lockTest(tx: Prisma.TransactionClient, testId: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM core.test_orders WHERE id = ${testId}::uuid FOR UPDATE`;
  }

  private record(caller: Caller, action: string, testId: string, tx: Prisma.TransactionClient) {
    return this.audit.record(
      { caller, action, entityType: 'test_order', entityId: testId, outcome: 'SUCCESS' },
      tx,
    );
  }
}
