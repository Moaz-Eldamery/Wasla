import { Injectable } from '@nestjs/common';
import { AiClientService } from '../../shared/ai-client.service.js';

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

/** The admin chatbot: forwards the question to the AI service and checks the answer's shape. */
@Injectable()
export class ChatbotService {
  constructor(private readonly ai: AiClientService) {}

  ask(question: string): Promise<ChatbotAnswer> {
    return this.ai.post(AI_PATH, { question }, isChatbotAnswer);
  }
}
