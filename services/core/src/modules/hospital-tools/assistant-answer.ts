/**
 * The answer shape the AI service's hospital-information assistant returns
 * (`ChatbotAnswer` in the contract), shared by the admin chatbot and the
 * patient assistant.
 */
export type ChatbotLanguage = 'ar' | 'en';
export type ChatbotAnswerStatus = 'ANSWERED' | 'NO_INFORMATION' | 'REFUSED';
export type ChatbotRefusalReason = 'MEDICAL' | 'PATIENT_DATA';

export interface LocalizedText {
  ar: string;
  en: string;
}

export interface ChatbotSource {
  /** A knowledge-base entry ID, or `live:<tool name>` for live hospital data. */
  entryId: string;
  title: LocalizedText;
}

export interface ChatbotAnswer {
  status: ChatbotAnswerStatus;
  answer: string;
  language: ChatbotLanguage;
  sources: ChatbotSource[];
  /** Only when `status` is `REFUSED`. */
  refusalReason?: ChatbotRefusalReason;
}

export const NO_INFORMATION: Record<ChatbotLanguage, string> = {
  en: "I don't have that information",
  ar: 'ليست لدي هذه المعلومات',
};

export function noInformation(language: ChatbotLanguage): ChatbotAnswer {
  return { status: 'NO_INFORMATION', answer: NO_INFORMATION[language], language, sources: [] };
}

export function isChatbotAnswer(value: unknown): value is ChatbotAnswer {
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
    if (!['MEDICAL', 'PATIENT_DATA'].includes(answer.refusalReason ?? '')) return false;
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

/** Internal: the AI asks the core to run tools before it answers. */
export interface ToolCallsReply {
  status: 'TOOL_CALLS';
  language: ChatbotLanguage;
  calls: { name: string; arguments: Record<string, unknown> }[];
}

export function isToolCallsReply(value: unknown): value is ToolCallsReply {
  if (typeof value !== 'object' || value === null) return false;
  const reply = value as Partial<ToolCallsReply>;
  return (
    reply.status === 'TOOL_CALLS' &&
    ['ar', 'en'].includes(reply.language ?? '') &&
    Array.isArray(reply.calls) &&
    reply.calls.length > 0 &&
    reply.calls.every(
      (c) =>
        typeof c?.name === 'string' &&
        typeof c?.arguments === 'object' &&
        c.arguments !== null &&
        !Array.isArray(c.arguments),
    )
  );
}
