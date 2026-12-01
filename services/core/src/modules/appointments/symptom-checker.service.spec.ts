import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiClientService } from '../../shared/ai-client.service.js';
import { ApiError } from '../../shared/api-error.js';
import type { HospitalAssistantService } from '../hospital-tools/hospital-assistant.service.js';
import type { AppointmentsService } from './appointments.service.js';
import { SymptomCheckerService } from './symptom-checker.service.js';

const DERMATOLOGY = {
  id: 'dep-derm',
  kind: 'CLINICAL',
  name: { en: 'Dermatology', ar: 'الجلدية' },
  clinics: [],
};

const noInfo = {
  status: 'NO_INFORMATION',
  answer: "I don't have that information",
  language: 'en',
  sources: [],
};

function setup(aiReply: unknown, hospitalAnswer: unknown = noInfo) {
  const fetchMock =
    aiReply instanceof Error
      ? vi.fn().mockRejectedValue(aiReply)
      : vi
          .fn()
          .mockResolvedValue(
            new Response(JSON.stringify(aiReply), { status: 200 }),
          );
  vi.stubGlobal('fetch', fetchMock);
  const appointments = {
    listDepartments: vi.fn().mockResolvedValue([DERMATOLOGY]),
  };
  const assistant = { ask: vi.fn().mockResolvedValue(hospitalAnswer) };
  const service = new SymptomCheckerService(
    new AiClientService(),
    appointments as unknown as AppointmentsService,
    assistant as unknown as HospitalAssistantService,
  );
  return { service, fetchMock, appointments, assistant };
}

describe('SymptomCheckerService (KAN-49)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('answers an urgent description from the fixed list without calling the AI', async () => {
    const { service, fetchMock } = setup(new Error('AI is down'));

    const result = await service.check('Severe chest pain and sweating');

    expect(result.outcome).toBe('URGENT');
    expect(result.department).toBeNull();
    expect(result.message.en).toContain('Call 123');
    expect(result.message.ar).toContain('123');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends only the conversation and the bookable departments, and returns the department to book', async () => {
    const { service, fetchMock, appointments } = setup({
      outcome: 'SUGGESTED',
      departmentId: 'dep-derm',
      reply:
        'Since the rash is on your skin, Dermatology is the right place to start.',
    });

    const result = await service.check('Itchy rash for two weeks');

    expect(appointments.listDepartments).toHaveBeenCalledWith('CLINICAL');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toEqual({
      symptoms: 'Itchy rash for two weeks',
      history: [],
      departments: [
        { id: 'dep-derm', name: { en: 'Dermatology', ar: 'الجلدية' } },
      ],
      final: false,
    });
    expect(result).toEqual({
      outcome: 'SUGGESTED',
      reply:
        'Since the rash is on your skin, Dermatology is the right place to start.',
      department: DERMATOLOGY,
      message: {
        en: expect.stringContaining(
          'Dermatology is usually the right department',
        ),
        ar: expect.stringContaining('قسم الجلدية'),
      },
      emergencyNumber: '123',
    });
    expect(result.message.en).toContain('not a diagnosis');
  });

  it('is unsure when the AI is unsure or names a department that cannot be booked', async () => {
    expect(
      (await setup({ outcome: 'UNSURE' }).service.check('meh')).outcome,
    ).toBe('UNSURE');
    const other = await setup({
      outcome: 'SUGGESTED',
      departmentId: 'dep-gone',
    }).service.check('rash');
    expect(other.outcome).toBe('UNSURE');
    expect(other.message.en).toContain('reception desk');
  });

  it('answers a message that is not about symptoms without a department', async () => {
    const result = await setup({ outcome: 'NOT_SYMPTOMS' }).service.check(
      "what's today's date?",
    );

    expect(result.outcome).toBe('NOT_SYMPTOMS');
    expect(result.department).toBeNull();
    expect(result.message.en).toContain('help you find the right department');
    expect(result.message.ar).toContain('القسم المناسب');
  });

  it('passes on an emergency the AI spotted', async () => {
    expect(
      (await setup({ outcome: 'URGENT' }).service.check('feel very strange'))
        .outcome,
    ).toBe('URGENT');
  });

  it('asks a follow-up question in its own words, with a fixed question as a fallback', async () => {
    const asked = await setup({
      outcome: 'ASK',
      reply: 'Where on your body is it?',
    }).service.check('it hurts');
    expect(asked).toMatchObject({
      outcome: 'ASK',
      reply: 'Where on your body is it?',
      department: null,
    });
    expect(asked.message.en).toContain('tell me a bit more');

    const blocked = await setup({ outcome: 'ASK' }).service.check('it hurts');
    expect(blocked).toMatchObject({ outcome: 'ASK', reply: null });
  });

  it('makes the AI decide after the last allowed question, and never shows another one', async () => {
    const history = Array.from({ length: 4 }, (_, i) => [
      { role: 'patient' as const, text: `answer ${i}` },
      { role: 'assistant' as const, text: `question ${i}?` },
    ]).flat();
    const { service, fetchMock } = setup({
      outcome: 'ASK',
      reply: 'One more?',
    });

    const result = await service.check('still hurts', history);

    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toMatchObject({
      final: true,
    });
    expect(result.outcome).toBe('UNSURE');
    expect(result.reply).toBeNull();
  });

  it('checks every patient message against the urgent list, without the AI', async () => {
    const { service, fetchMock } = setup(new Error('AI is down'));

    const result = await service.check('it started an hour ago', [
      { role: 'patient', text: 'severe chest pain' },
      { role: 'assistant', text: 'Since when?' },
    ]);

    expect(result.outcome).toBe('URGENT');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never shows AI words with an urgent or off-topic answer', async () => {
    const urgent = await setup({ outcome: 'URGENT', reply: 'x' }).service.check(
      'feel strange',
    );
    const offTopic = await setup({
      outcome: 'NOT_SYMPTOMS',
      reply: 'x',
    }).service.check('hi');
    expect(urgent.reply).toBeNull();
    expect(offTopic.reply).toBeNull();
  });

  it('answers a question about the hospital from its information and live schedule', async () => {
    const { service, assistant } = setup(
      { outcome: 'NOT_SYMPTOMS' },
      {
        status: 'ANSWERED',
        answer: 'Dr. Hany Fawzy is in Orthopedics Clinic 2 until 13:00.',
        language: 'en',
        sources: [
          {
            entryId: 'live:doctors_on_duty',
            title: { en: 'Live', ar: 'مباشر' },
          },
        ],
      },
    );

    const result = await service.check(
      'who are the ortho surgeons available now?',
    );

    expect(assistant.ask).toHaveBeenCalledWith(
      'who are the ortho surgeons available now?',
      'PATIENT',
      expect.any(Date),
      undefined,
      undefined,
    );
    expect(result).toMatchObject({
      outcome: 'INFO',
      reply: 'Dr. Hany Fawzy is in Orthopedics Clinic 2 until 13:00.',
      department: null,
    });
    expect(result.message.en).toContain('live services');
  });

  it("keeps the fixed answer when the hospital information has nothing, or isn't available", async () => {
    expect(
      (await setup({ outcome: 'NOT_SYMPTOMS' }).service.check('hi')).outcome,
    ).toBe('NOT_SYMPTOMS');
    const { service, assistant } = setup({ outcome: 'NOT_SYMPTOMS' });
    assistant.ask.mockRejectedValue(new Error('down'));
    expect((await service.check('hi')).outcome).toBe('NOT_SYMPTOMS');
  });

  it('reports AI_UNAVAILABLE when the AI is down for a non-urgent description', async () => {
    const error = await setup(new Error('down'))
      .service.check('Itchy rash')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('AI_UNAVAILABLE');
  });
});
