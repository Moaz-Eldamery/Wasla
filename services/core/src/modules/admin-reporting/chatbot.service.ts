import { Injectable } from '@nestjs/common';
import { AiClientService } from '../../shared/ai-client.service.js';
import { cairoToday } from '../../shared/cairo-time.js';
import { PrismaService } from '../../shared/prisma.service.js';
import {
  isStatisticsQueryAnswer,
  STATISTICS_SOURCE,
  statisticsAnswerText,
  type StatisticsQueryAnswer,
} from './chatbot-statistics.js';
import { StatisticsService } from './statistics.service.js';

const AI_PATH = '/internal/admin/chatbot/answer';

export type ChatbotLanguage = 'ar' | 'en';
export type ChatbotAnswerStatus = 'ANSWERED' | 'NO_INFORMATION' | 'REFUSED';
export type ChatbotRefusalReason = 'MEDICAL' | 'PATIENT_DATA';

export interface LocalizedText {
  ar: string;
  en: string;
}

export interface ChatbotSource {
  entryId: string;
  title: LocalizedText;
}

/** `ChatbotAnswer` in the contract. */
export interface ChatbotAnswer {
  status: ChatbotAnswerStatus;
  answer: string;
  language: ChatbotLanguage;
  sources: ChatbotSource[];
  /** Only when `status` is `REFUSED`. */
  refusalReason?: ChatbotRefusalReason;
}

function isChatbotAnswer(value: unknown): value is ChatbotAnswer {
  if (typeof value !== 'object' || value === null) return false;
  const answer = value as Partial<ChatbotAnswer>;
  if (
    !['ANSWERED', 'NO_INFORMATION', 'REFUSED'].includes(answer.status ?? '') ||
    typeof answer.answer !== 'string' ||
    !answer.answer.trim() ||
    !['ar', 'en'].includes(answer.language ?? '') ||
    !Array.isArray(answer.sources)
  ) {
    return false;
  }
  if (answer.status === 'ANSWERED' && answer.sources.length === 0) return false;
  if (answer.status !== 'ANSWERED' && answer.sources.length !== 0) return false;
  if (answer.status === 'REFUSED') {
    if (!['MEDICAL', 'PATIENT_DATA'].includes(answer.refusalReason ?? ''))
      return false;
  } else if (answer.refusalReason !== undefined) {
    return false;
  }
  return answer.sources.every(
    (source) =>
      typeof source?.entryId === 'string' &&
      typeof source?.title?.ar === 'string' &&
      typeof source?.title?.en === 'string',
  );
}

const NO_INFORMATION: Record<ChatbotLanguage, string> = {
  en: "I don't have that information",
  ar: 'ليست لدي هذه المعلومات',
};

const isAiReply = (value: unknown): value is ChatbotAnswer | StatisticsQueryAnswer =>
  isChatbotAnswer(value) || isStatisticsQueryAnswer(value);

/**
 * The admin chatbot: forwards the question to the AI service with today's Cairo
 * date and the clinical departments, and checks the reply. A statistics question
 * comes back as one of the fixed queries (KAN-52); it is run here with the same
 * StatisticsService as the statistics page, so the numbers always match.
 */
@Injectable()
export class ChatbotService {
  constructor(
    private readonly ai: AiClientService,
    private readonly prisma: PrismaService,
    private readonly statistics: StatisticsService,
  ) {}

  async ask(question: string, now: Date = new Date()): Promise<ChatbotAnswer> {
    const departments = await this.prisma.department.findMany({
      where: { kind: 'CLINICAL' },
      select: { id: true, nameEn: true, nameAr: true },
    });
    const reply = await this.ai.post(
      AI_PATH,
      {
        question,
        today: cairoToday(now),
        departments: departments.map((d) => ({ id: d.id, name: { en: d.nameEn, ar: d.nameAr } })),
      },
      isAiReply,
    );
    if (reply.status !== 'STATISTICS_QUERY') return reply;

    const { query, language } = reply;
    const departmentId = query.departmentId ?? null;
    if (departmentId !== null && !departments.some((d) => d.id === departmentId))
      return { status: 'NO_INFORMATION', answer: NO_INFORMATION[language], language, sources: [] };
    try {
      const view = await this.statistics.get(
        query.dateFrom,
        query.dateTo,
        departmentId ?? undefined,
        now,
      );
      return {
        status: 'ANSWERED',
        answer: statisticsAnswerText({ ...query, departmentId }, view, language),
        language,
        sources: [STATISTICS_SOURCE],
      };
    } catch {
      // An out-of-range period: say so plainly rather than guess.
      return { status: 'NO_INFORMATION', answer: NO_INFORMATION[language], language, sources: [] };
    }
  }
}
