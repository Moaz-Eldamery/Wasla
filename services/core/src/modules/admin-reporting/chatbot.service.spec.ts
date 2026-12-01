import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiClientService } from '../../shared/ai-client.service.js';
import { ApiError } from '../../shared/api-error.js';
import type { PrismaService } from '../../shared/prisma.service.js';
import { HospitalAssistantService } from '../hospital-tools/hospital-assistant.service.js';
import type { HospitalToolsService } from '../hospital-tools/hospital-tools.service.js';
import { ChatbotService } from './chatbot.service.js';
import type { StatisticsService } from './statistics.service.js';

const CARDIOLOGY = { id: 'dep-cardio', nameEn: 'Cardiology', nameAr: 'أمراض القلب' };
const statistics = { get: vi.fn() };
const prisma = {
  department: {
    findMany: vi.fn().mockResolvedValue([CARDIOLOGY]),
    count: vi.fn(({ where }: { where: { id: string } }) =>
      Promise.resolve(where.id === CARDIOLOGY.id ? 1 : 0),
    ),
  },
  account: { findMany: vi.fn().mockResolvedValue([]) },
} as unknown as PrismaService;
const newService = () =>
  new ChatbotService(
    new HospitalAssistantService(new AiClientService(), prisma, {} as HospitalToolsService),
    prisma,
    statistics as unknown as StatisticsService,
  );

const answer = {
  status: 'ANSWERED',
  answer: 'Open daily.',
  language: 'en',
  sources: [
    {
      entryId: 'KB-001',
      title: { en: 'Reception hours', ar: 'ساعات الاستقبال' },
    },
  ],
};

describe('ChatbotService (through AiClientService)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('forwards a question to the internal AI endpoint and returns the contract response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(answer), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('AI_SERVICE_URL', 'http://ai:8000');

    const result = await newService().ask('Where is reception?');

    expect(result).toEqual(answer);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://ai:8000/internal/admin/chatbot/answer',
      expect.objectContaining({
        method: 'POST',
        signal: expect.any(AbortSignal),
      }),
    );
    const sent = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(sent).toEqual({
      question: 'Where is reception?',
      today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      audience: 'ADMIN',
      departments: [{ id: 'dep-cardio', name: { en: 'Cardiology', ar: 'أمراض القلب' } }],
      // The live hospital-data tools it may ask the core to run.
      tools: expect.arrayContaining([expect.objectContaining({ name: 'doctors_on_duty' })]),
    });
  });

  it('maps an AI outage to the public AI_UNAVAILABLE contract error without question text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('sensitive question contents')),
    );

    const error = await newService()
      .ask('private content')
      .catch((value: unknown) => value);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).getStatus()).toBe(503);
    expect((error as ApiError).code).toBe('AI_UNAVAILABLE');
    expect(JSON.stringify((error as ApiError).getResponse())).not.toContain(
      'private content',
    );
  });

  it('rejects an invalid response from the AI service', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            status: 'ANSWERED',
            answer: 'Guess',
            language: 'en',
            sources: [],
          }),
          {
            status: 200,
          },
        ),
      ),
    );

    const error = await newService()
      .ask('Question')
      .catch((value: unknown) => value);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('AI_UNAVAILABLE');
  });
});

describe('ChatbotService refusals (KAN-32)', () => {
  afterEach(() => vi.unstubAllGlobals());

  const respondWith = (body: unknown) =>
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 200 })),
    );

  it('passes a refusal with its reason through', async () => {
    const refusal = {
      status: 'REFUSED',
      answer: "I can't help with medical questions. In an emergency, call 123.",
      language: 'en',
      sources: [],
      refusalReason: 'MEDICAL',
    };
    respondWith(refusal);

    await expect(newService().ask('What is the treatment for diabetes?')).resolves.toEqual(refusal);
  });

  it('rejects a refusal without a reason or with sources', async () => {
    respondWith({ status: 'REFUSED', answer: 'No.', language: 'en', sources: [] });
    await expect(newService().ask('Q')).rejects.toBeInstanceOf(ApiError);

    respondWith({
      status: 'REFUSED',
      answer: 'No.',
      language: 'en',
      refusalReason: 'PATIENT_DATA',
      sources: [{ entryId: 'KB-001', title: { en: 'x', ar: 'y' } }],
    });
    await expect(newService().ask('Q')).rejects.toBeInstanceOf(ApiError);
  });

  it('rejects a refusal reason on an answer that is not a refusal', async () => {
    respondWith({
      status: 'NO_INFORMATION',
      answer: "I don't have that information",
      language: 'en',
      sources: [],
      refusalReason: 'MEDICAL',
    });
    await expect(newService().ask('Q')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('ChatbotService statistics questions (KAN-52)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    statistics.get.mockReset();
  });

  const NOW = new Date('2026-11-30T10:00:00Z');
  const query = (overrides: object = {}) => ({
    status: 'STATISTICS_QUERY',
    language: 'en',
    query: {
      metric: 'ALL',
      departmentId: 'dep-cardio',
      dateFrom: '2026-11-21',
      dateTo: '2026-11-27',
      ...overrides,
    },
  });
  const view = {
    from: '2026-11-21',
    to: '2026-11-27',
    departmentId: 'dep-cardio',
    departments: [{ id: 'dep-cardio', name: { en: 'Cardiology', ar: 'أمراض القلب' } }],
    days: [],
    totals: { visits: 42, averageWaitMinutes: 23.4, noShowRate: 0.0789 },
  };
  const respondWith = (body: unknown) =>
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 200 })),
    );

  it('runs the chosen query with the statistics page code and writes the numbers the page shows', async () => {
    respondWith(query());
    statistics.get.mockResolvedValue(view);

    const answer = await newService().ask('No-show rate in Cardiology last week?', NOW);

    expect(statistics.get).toHaveBeenCalledWith('2026-11-21', '2026-11-27', 'dep-cardio', NOW);
    expect(answer).toEqual({
      status: 'ANSWERED',
      language: 'en',
      answer: [
        'Cardiology, 21 November 2026 to 27 November 2026:',
        'Completed visits: 42',
        'Average wait (check-in to consultation): 23 min',
        'No-show rate: 7.9%',
      ].join('\n'),
      sources: [{ entryId: 'statistics', title: { en: 'Statistics page', ar: 'صفحة الإحصائيات' } }],
    });
  });

  it('answers one measure in Arabic, and says "not available" instead of 0', async () => {
    respondWith({ ...query({ metric: 'AVERAGE_WAIT', departmentId: null }), language: 'ar' });
    statistics.get.mockResolvedValue({
      ...view,
      departmentId: null,
      totals: { visits: null, averageWaitMinutes: null, noShowRate: null },
    });

    const answer = await newService().ask('ما متوسط الانتظار الأسبوع الماضي؟', NOW);

    expect(statistics.get).toHaveBeenCalledWith('2026-11-21', '2026-11-27', undefined, NOW);
    expect(answer.answer.split('\n')).toEqual([
      expect.stringContaining('كل الأقسام الإكلينيكية'),
      'متوسط الانتظار (من تسجيل الحضور إلى بدء الكشف): غير متاح',
    ]);
  });

  it('says it has no information for an unknown department or a range the page refuses', async () => {
    respondWith(query({ departmentId: 'dep-unknown' }));
    expect((await newService().ask('Q', NOW)).status).toBe('NO_INFORMATION');
    expect(statistics.get).not.toHaveBeenCalled();

    respondWith(query());
    statistics.get.mockRejectedValue(new ApiError(400, 'VALIDATION_FAILED', 'range'));
    expect((await newService().ask('Q', NOW)).status).toBe('NO_INFORMATION');
  });

  it('rejects a malformed query from the AI service', async () => {
    respondWith(query({ dateFrom: 'last week' }));
    await expect(newService().ask('Q', NOW)).rejects.toBeInstanceOf(ApiError);
  });
});
