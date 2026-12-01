import { Injectable } from '@nestjs/common';
import {
  noInformation,
  type ChatbotAnswer,
} from '../hospital-tools/assistant-answer.js';
import { HospitalAssistantService } from '../hospital-tools/hospital-assistant.service.js';
import { PrismaService } from '../../shared/prisma.service.js';
import {
  isStatisticsQueryAnswer,
  STATISTICS_SOURCE,
  statisticsAnswerText,
} from './chatbot-statistics.js';
import { StatisticsService } from './statistics.service.js';

export type {
  ChatbotAnswer,
  ChatbotAnswerStatus,
  ChatbotLanguage,
  ChatbotRefusalReason,
  ChatbotSource,
  LocalizedText,
} from '../hospital-tools/assistant-answer.js';

/**
 * The admin chatbot: the hospital-information assistant (knowledge base plus
 * the live hospital-data tools, run here in the core) for admins. A statistics
 * question comes back as one of the fixed queries (KAN-52); it is run here with
 * the same StatisticsService as the statistics page, so the numbers always match.
 */
@Injectable()
export class ChatbotService {
  constructor(
    private readonly assistant: HospitalAssistantService,
    private readonly prisma: PrismaService,
    private readonly statistics: StatisticsService,
  ) {}

  async ask(question: string, now: Date = new Date()): Promise<ChatbotAnswer> {
    const reply = await this.assistant.ask(question, 'ADMIN', now, isStatisticsQueryAnswer);
    if (reply.status !== 'STATISTICS_QUERY') return reply;

    const { query, language } = reply;
    const departmentId = query.departmentId ?? null;
    if (departmentId !== null) {
      const known = await this.prisma.department.count({ where: { id: departmentId, kind: 'CLINICAL' } });
      if (known === 0) return noInformation(language);
    }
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
      return noInformation(language);
    }
  }
}
