import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiClientService } from '../../shared/ai-client.service.js';
import { ApiError } from '../../shared/api-error.js';
import type { AppointmentsService } from './appointments.service.js';
import { SymptomCheckerService } from './symptom-checker.service.js';

const DERMATOLOGY = {
  id: 'dep-derm',
  kind: 'CLINICAL',
  name: { en: 'Dermatology', ar: 'الجلدية' },
  clinics: [],
};

function setup(aiReply: unknown) {
  const fetchMock =
    aiReply instanceof Error
      ? vi.fn().mockRejectedValue(aiReply)
      : vi.fn().mockResolvedValue(new Response(JSON.stringify(aiReply), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  const appointments = { listDepartments: vi.fn().mockResolvedValue([DERMATOLOGY]) };
  const service = new SymptomCheckerService(
    new AiClientService(),
    appointments as unknown as AppointmentsService,
  );
  return { service, fetchMock, appointments };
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

  it('sends only the symptoms and the bookable departments, and returns the department to book', async () => {
    const { service, fetchMock, appointments } = setup({
      outcome: 'SUGGESTED',
      departmentId: 'dep-derm',
    });

    const result = await service.check('Itchy rash for two weeks');

    expect(appointments.listDepartments).toHaveBeenCalledWith('CLINICAL');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toEqual({
      symptoms: 'Itchy rash for two weeks',
      departments: [{ id: 'dep-derm', name: { en: 'Dermatology', ar: 'الجلدية' } }],
    });
    expect(result).toEqual({
      outcome: 'SUGGESTED',
      department: DERMATOLOGY,
      message: {
        en: expect.stringContaining('Dermatology is usually the right department'),
        ar: expect.stringContaining('قسم الجلدية'),
      },
      emergencyNumber: '123',
    });
    expect(result.message.en).toContain('not a diagnosis');
  });

  it('is unsure when the AI is unsure or names a department that cannot be booked', async () => {
    expect((await setup({ outcome: 'UNSURE' }).service.check('meh')).outcome).toBe('UNSURE');
    const other = await setup({ outcome: 'SUGGESTED', departmentId: 'dep-gone' }).service.check(
      'rash',
    );
    expect(other.outcome).toBe('UNSURE');
    expect(other.message.en).toContain('reception desk');
  });

  it('answers a message that is not about symptoms without a department', async () => {
    const result = await setup({ outcome: 'NOT_SYMPTOMS' }).service.check("what's today's date?");

    expect(result.outcome).toBe('NOT_SYMPTOMS');
    expect(result.department).toBeNull();
    expect(result.message.en).toContain('only suggest which department');
    expect(result.message.ar).toContain('أعراضك');
  });

  it('passes on an emergency the AI spotted', async () => {
    expect((await setup({ outcome: 'URGENT' }).service.check('feel very strange')).outcome).toBe(
      'URGENT',
    );
  });

  it('reports AI_UNAVAILABLE when the AI is down for a non-urgent description', async () => {
    const error = await setup(new Error('down'))
      .service.check('Itchy rash')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('AI_UNAVAILABLE');
  });
});
