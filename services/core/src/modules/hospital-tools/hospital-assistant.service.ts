import { Injectable } from '@nestjs/common';
import { AiClientService } from '../../shared/ai-client.service.js';
import { cairoToday } from '../../shared/cairo-time.js';
import type { Caller } from '../../shared/caller.js';
import { PrismaService } from '../../shared/prisma.service.js';
import {
  isChatbotAnswer,
  isToolCallsReply,
  noInformation,
  type ChatbotAnswer,
  type ToolCallsReply,
} from './assistant-answer.js';
import {
  HospitalToolsService,
  type ToolResult,
} from './hospital-tools.service.js';
import { toolsFor, type ToolAudience } from './tools.js';

const AI_PATH = '/internal/admin/chatbot/answer';
/** Most tools the AI may run for one question. */
export const MAX_TOOL_CALLS = 3;

/**
 * The hospital-information assistant with live data. Sends the question to the
 * AI service with the list of tools this audience may use; if the AI asks for
 * tools, runs them here (the AI service never touches the clinical database),
 * sends the results back and returns the AI's grounded answer. An answer that
 * names a doctor the tools didn't return is replaced by "I don't have that
 * information", so names and times come only from the database.
 *
 * `accept` lets the admin chatbot also take a statistics query (KAN-52).
 */
@Injectable()
export class HospitalAssistantService {
  constructor(
    private readonly ai: AiClientService,
    private readonly prisma: PrismaService,
    private readonly tools: HospitalToolsService,
  ) {}

  async ask<T = never>(
    question: string,
    audience: ToolAudience,
    now: Date = new Date(),
    accept: (value: unknown) => value is T = (_v: unknown): _v is T => false,
    caller?: Caller,
  ): Promise<ChatbotAnswer | T> {
    const departments = await this.prisma.department.findMany({
      where: { kind: 'CLINICAL' },
      select: { id: true, nameEn: true, nameAr: true },
    });
    const availableTools = toolsFor(audience).filter(
      (tool) => !tool.requiresPatient || caller?.type === 'PATIENT',
    );
    const request = {
      question,
      today: cairoToday(now),
      audience,
      departments: departments.map((d) => ({
        id: d.id,
        name: { en: d.nameEn, ar: d.nameAr },
      })),
      tools: availableTools.map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        params: [...t.params],
      })),
    };
    const first = await this.ai.post(
      AI_PATH,
      request,
      (v): v is ChatbotAnswer | ToolCallsReply | T =>
        isChatbotAnswer(v) || isToolCallsReply(v) || accept(v),
    );
    if (!isToolCallsReply(first)) return first;

    const results: {
      name: string;
      arguments: Record<string, unknown>;
      result: ToolResult;
    }[] = [];
    for (const call of first.calls.slice(0, MAX_TOOL_CALLS)) {
      const result = await this.tools.run(call.name, call.arguments, {
        audience,
        language: first.language,
        now,
        caller,
      });
      results.push({ name: call.name, arguments: call.arguments, result });
    }
    const answer = await this.ai.post(
      AI_PATH,
      { ...request, tool_results: results },
      isChatbotAnswer,
    );
    if (
      answer.status === 'ANSWERED' &&
      (await this.namesUnknownDoctor(answer.answer, results))
    )
      return noInformation(answer.language);
    return answer;
  }

  /** True when the answer names a doctor who isn't in any tool result. */
  private async namesUnknownDoctor(
    answer: string,
    results: { result: ToolResult }[],
  ): Promise<boolean> {
    const returned = JSON.stringify(results.map((r) => r.result)).toLowerCase();
    const doctors = await this.prisma.account.findMany({
      where: { type: 'STAFF', roles: { has: 'DOCTOR' } },
      select: { name: true },
    });
    const text = answer.toLowerCase();
    return doctors.some((d) => {
      const name = d.name.toLowerCase();
      return name.length > 3 && text.includes(name) && !returned.includes(name);
    });
  }
}
