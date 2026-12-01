import { Injectable } from '@nestjs/common';
import { AiClientService } from '../../shared/ai-client.service.js';
import { ApiError, notFound } from '../../shared/api-error.js';
import { AuditService } from '../../shared/audit.service.js';
import type { Caller } from '../../shared/caller.js';
import type { LocalizedText } from '../../shared/clinic.views.js';
import { PrismaService } from '../../shared/prisma.service.js';

/**
 * The admin-editable chatbot knowledge base. The entries live in the AI
 * service's database; this service decides who may do what (admins edit,
 * doctors review referral changes), audits every change, and shows staff names
 * instead of IDs. Rules: business.md, "Admin chatbot".
 */
export const KNOWLEDGE_CATEGORIES = [
  'opening-hours',
  'departments',
  'locations',
  'booking-rules',
  'what-to-bring',
  'visiting-hours',
  'referrals',
] as const;
export type KnowledgeCategory = (typeof KNOWLEDGE_CATEGORIES)[number];

export interface KnowledgeText {
  category: KnowledgeCategory;
  title: LocalizedText;
  content: LocalizedText;
}

interface AiVersion extends KnowledgeText {
  id: string;
  version: number;
  status: 'PUBLISHED' | 'PENDING_REVIEW' | 'REJECTED' | 'SUPERSEDED';
  changedBy: string | null;
  changedAt: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
}

interface AiEntry extends KnowledgeText {
  id: string;
  sourceId: string;
  active: boolean;
  publishedVersion: number | null;
  updatedAt: string;
  pending: AiVersion | null;
  versions?: AiVersion[];
}

interface AiReview {
  versionId: string;
  entryId: string;
  sourceId: string | null;
  version: number;
  proposed: KnowledgeText;
  current: KnowledgeText | null;
  changedBy: string | null;
  changedAt: string;
}

type AiResult =
  | { status: 'OK'; entry?: AiEntry }
  | { status: 'NOT_FOUND' }
  | { status: 'INVALID'; message?: string };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;
const isResult = (v: unknown): v is AiResult =>
  isObject(v) && ['OK', 'NOT_FOUND', 'INVALID'].includes(v.status as string);
const isEntryList = (v: unknown): v is { entries: AiEntry[] } =>
  isObject(v) && Array.isArray(v.entries);
const isReviewList = (v: unknown): v is { reviews: AiReview[] } =>
  isObject(v) && Array.isArray(v.reviews);

const BASE = '/internal/knowledge-base';

/** A version as the website sees it: who changed or reviewed it, by name. */
export type KnowledgeVersionView = Omit<
  AiVersion,
  'changedBy' | 'reviewedBy'
> & {
  changedByName: string | null;
  reviewedByName: string | null;
};

@Injectable()
export class KnowledgeBaseService {
  constructor(
    private readonly ai: AiClientService,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
  ) {}

  async list() {
    const { entries } = await this.ai.post(
      `${BASE}/entries/list`,
      {},
      isEntryList,
    );
    const names = await this.names(
      entries.flatMap((e) => [e.pending?.changedBy]),
    );
    return entries.map((e) => this.entryView(e, names));
  }

  async get(entryId: string) {
    const result = await this.ai.post(
      `${BASE}/entries/get`,
      { entryId },
      isResult,
    );
    const entry = this.unwrap(result);
    const names = await this.names(
      (entry.versions ?? []).flatMap((v) => [v.changedBy, v.reviewedBy]),
    );
    return {
      ...this.entryView(entry, names),
      versions: (entry.versions ?? []).map((v) => this.versionView(v, names)),
    };
  }

  async create(caller: Caller, text: KnowledgeText) {
    const result = await this.ai.post(
      `${BASE}/entries`,
      { ...text, actorId: caller.id },
      isResult,
    );
    const entry = this.unwrap(result);
    await this.record(caller, 'knowledge_base.create', entry.id);
    return this.get(entry.id);
  }

  async update(caller: Caller, entryId: string, text: KnowledgeText) {
    const result = await this.ai.post(
      `${BASE}/entries/update`,
      { ...text, entryId, actorId: caller.id },
      isResult,
    );
    this.unwrap(result);
    await this.record(caller, 'knowledge_base.update', entryId);
    return this.get(entryId);
  }

  async setActive(caller: Caller, entryId: string, active: boolean) {
    const result = await this.ai.post(
      `${BASE}/entries/active`,
      { entryId, active, actorId: caller.id },
      isResult,
    );
    this.unwrap(result);
    await this.record(
      caller,
      active ? 'knowledge_base.reactivate' : 'knowledge_base.deactivate',
      entryId,
    );
    return this.get(entryId);
  }

  async reviews() {
    const { reviews } = await this.ai.post(
      `${BASE}/reviews/list`,
      {},
      isReviewList,
    );
    const names = await this.names(reviews.map((r) => r.changedBy));
    return reviews.map(({ changedBy, ...review }) => ({
      ...review,
      changedByName: changedBy ? (names.get(changedBy) ?? null) : null,
    }));
  }

  async review(
    caller: Caller,
    versionId: string,
    decision: 'APPROVED' | 'REJECTED',
    comment?: string,
  ) {
    const result = await this.ai.post(
      `${BASE}/reviews/decide`,
      { versionId, decision, comment: comment ?? null, actorId: caller.id },
      isResult,
    );
    this.check(result);
    await this.record(
      caller,
      decision === 'APPROVED'
        ? 'knowledge_base.review.approve'
        : 'knowledge_base.review.reject',
      versionId,
    );
    return { versionId, decision };
  }

  /** NOT_FOUND → 404, INVALID → 409 with the reason; OK passes. */
  private check(result: AiResult): void {
    if (result.status === 'NOT_FOUND') throw notFound();
    if (result.status === 'INVALID')
      throw new ApiError(
        409,
        'INVALID_TRANSITION',
        result.message ?? 'Not possible now.',
      );
  }

  private unwrap(result: AiResult): AiEntry {
    this.check(result);
    const entry = result.status === 'OK' ? result.entry : undefined;
    if (!entry)
      throw new ApiError(
        503,
        'AI_UNAVAILABLE',
        'The AI service is temporarily unavailable.',
      );
    return entry;
  }

  private entryView(entry: AiEntry, names: Map<string, string>) {
    const { versions: _versions, pending, ...rest } = entry;
    return {
      ...rest,
      pending: pending ? this.versionView(pending, names) : null,
    };
  }

  private versionView(
    v: AiVersion,
    names: Map<string, string>,
  ): KnowledgeVersionView {
    const { changedBy, reviewedBy, ...rest } = v;
    return {
      ...rest,
      changedByName: changedBy ? (names.get(changedBy) ?? null) : null,
      reviewedByName: reviewedBy ? (names.get(reviewedBy) ?? null) : null,
    };
  }

  /** Staff names for the IDs the AI service stored (only id and name are read). */
  private async names(
    ids: (string | null | undefined)[],
  ): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    if (unique.length === 0) return new Map();
    const rows = await this.prisma.account.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private record(caller: Caller, action: string, entityId: string) {
    return this.audit.record({
      caller,
      action,
      entityType: 'knowledge_base_entry',
      entityId,
      outcome: 'SUCCESS',
    });
  }
}
