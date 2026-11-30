import type { Prisma } from '../../generated/prisma/client.js';
import type { LocalizedText } from '../../shared/clinic.views.js';

export const explanationSelect = {
  version: true,
  status: true,
  source: true,
  textEn: true,
  textAr: true,
  flaggedNumbers: true,
  createdAt: true,
  reviewedAt: true,
} satisfies Prisma.ResultExplanationSelect;

type ExplanationRow = Prisma.ResultExplanationGetPayload<{ select: typeof explanationSelect }>;

export interface FlaggedNumber {
  value: string;
  language: 'ar' | 'en';
}

/** The contract's `ExplanationVersion`. */
export interface ExplanationVersionView {
  version: number;
  status: 'DRAFT' | 'APPROVED' | 'REJECTED';
  source: 'AI' | 'DOCTOR';
  text: LocalizedText;
  flaggedNumbers: FlaggedNumber[];
  createdAt: string;
  reviewedAt: string | null;
}

/** The contract's `ResultExplanation`: what the reviewing doctor sees. */
export interface ResultExplanationView {
  testId: string;
  /** Whether an AI draft can be requested: the result is a PDF (images aren't sent to the AI). */
  canDraft: boolean;
  versions: ExplanationVersionView[];
}

export function toVersionView(row: ExplanationRow): ExplanationVersionView {
  return {
    version: row.version,
    status: row.status,
    source: row.source,
    text: { en: row.textEn, ar: row.textAr },
    flaggedNumbers: Array.isArray(row.flaggedNumbers)
      ? (row.flaggedNumbers as unknown as FlaggedNumber[])
      : [],
    createdAt: row.createdAt.toISOString(),
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
  };
}
