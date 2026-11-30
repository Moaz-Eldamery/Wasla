import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiClientService } from '../../shared/ai-client.service.js';
import { ApiError } from '../../shared/api-error.js';
import { ChatbotService } from './chatbot.service.js';

const newService = () => new ChatbotService(new AiClientService());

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
        body: JSON.stringify({ question: 'Where is reception?' }),
        signal: expect.any(AbortSignal),
      }),
    );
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
