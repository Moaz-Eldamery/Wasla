import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiClientService } from '../../shared/ai-client.service.js';
import type { PrismaService } from '../../shared/prisma.service.js';
import { HospitalAssistantService } from './hospital-assistant.service.js';
import type { HospitalToolsService } from './hospital-tools.service.js';

const NOW = new Date('2026-12-02T08:00:00Z');
const ORTHO = { id: 'dep-ortho', nameEn: 'Orthopedics', nameAr: 'العظام' };
const live = (name: string) => ({
  entryId: `live:${name}`,
  title: { en: 'Live', ar: 'مباشر' },
});

function setup(replies: unknown[]) {
  const fetchMock = vi.fn();
  for (const reply of replies)
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(reply), { status: 200 }),
    );
  vi.stubGlobal('fetch', fetchMock);
  const prisma = {
    department: { findMany: vi.fn().mockResolvedValue([ORTHO]) },
    account: {
      findMany: vi
        .fn()
        .mockResolvedValue([
          { name: 'Dr. Hany Fawzy' },
          { name: 'Dr. Laila Samir' },
        ]),
    },
  };
  const tools = {
    run: vi
      .fn()
      .mockResolvedValue({
        doctors: [{ doctor: 'Dr. Hany Fawzy', from: '09:00', to: '13:00' }],
      }),
  };
  const service = new HospitalAssistantService(
    new AiClientService(),
    prisma as unknown as PrismaService,
    tools as unknown as HospitalToolsService,
  );
  return { service, fetchMock, tools };
}
const body = (fetchMock: ReturnType<typeof vi.fn>, i: number) =>
  JSON.parse(String(fetchMock.mock.calls[i][1].body));

describe('HospitalAssistantService (live hospital-data tools)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('runs the tools the AI asks for in the core, then returns its answer from their results', async () => {
    const { service, fetchMock, tools } = setup([
      {
        status: 'TOOL_CALLS',
        language: 'en',
        calls: [
          {
            name: 'doctors_on_duty',
            arguments: { department: 'ortho', date: null },
          },
        ],
      },
      {
        status: 'ANSWERED',
        answer: 'Dr. Hany Fawzy is in Orthopedics until 13:00.',
        language: 'en',
        sources: [live('doctors_on_duty')],
      },
    ]);

    const answer = await service.ask(
      'who are the ortho surgeons available now',
      'PATIENT',
      NOW,
    );

    expect(answer.status).toBe('ANSWERED');
    expect(tools.run).toHaveBeenCalledWith(
      'doctors_on_duty',
      { department: 'ortho', date: null },
      { audience: 'PATIENT', language: 'en', now: NOW, caller: undefined },
    );
    expect(body(fetchMock, 0)).toMatchObject({
      audience: 'PATIENT',
      today: '2026-12-02',
    });
    expect(body(fetchMock, 0).tool_results).toBeUndefined();
    expect(body(fetchMock, 1).tool_results).toEqual([
      {
        name: 'doctors_on_duty',
        arguments: { department: 'ortho', date: null },
        result: {
          doctors: [{ doctor: 'Dr. Hany Fawzy', from: '09:00', to: '13:00' }],
        },
      },
    ]);
  });

  it('offers patient-self tools only with the authenticated patient and binds that caller', async () => {
    const caller = { id: 'patient-1', type: 'PATIENT' as const, roles: [] };
    const { service, fetchMock, tools } = setup([
      {
        status: 'TOOL_CALLS',
        language: 'en',
        calls: [{ name: 'my_appointments', arguments: {} }],
      },
      {
        status: 'ANSWERED',
        answer: 'Your next appointment is tomorrow.',
        language: 'en',
        sources: [live('my_appointments')],
      },
    ]);

    await service.ask(
      'show my appointments',
      'PATIENT',
      NOW,
      undefined,
      caller,
    );

    expect(
      body(fetchMock, 0).tools.map((tool: { name: string }) => tool.name),
    ).toContain('my_appointments');
    expect(tools.run).toHaveBeenCalledWith(
      'my_appointments',
      {},
      {
        audience: 'PATIENT',
        language: 'en',
        now: NOW,
        caller,
      },
    );

    const withoutCaller = setup([
      {
        status: 'NO_INFORMATION',
        answer: "I don't have that information",
        language: 'en',
        sources: [],
      },
    ]);
    await withoutCaller.service.ask('show my appointments', 'PATIENT', NOW);
    expect(
      body(withoutCaller.fetchMock, 0).tools.map(
        (tool: { name: string }) => tool.name,
      ),
    ).not.toContain('my_appointments');
  });

  it('runs at most three tools for one question', async () => {
    const calls = Array.from({ length: 5 }, () => ({
      name: 'clinic_locations',
      arguments: {},
    }));
    const { service, tools } = setup([
      { status: 'TOOL_CALLS', language: 'en', calls },
      {
        status: 'NO_INFORMATION',
        answer: "I don't have that information",
        language: 'en',
        sources: [],
      },
    ]);

    await service.ask('where is everything', 'ADMIN', NOW);

    expect(tools.run).toHaveBeenCalledTimes(3);
  });

  it("drops an answer naming a doctor the tools didn't return", async () => {
    const { service } = setup([
      {
        status: 'TOOL_CALLS',
        language: 'en',
        calls: [{ name: 'doctors_on_duty', arguments: {} }],
      },
      {
        status: 'ANSWERED',
        answer: 'Dr. Laila Samir is available now.',
        language: 'en',
        sources: [live('doctors_on_duty')],
      },
    ]);

    const answer = await service.ask('who is available', 'ADMIN', NOW);

    expect(answer).toEqual({
      status: 'NO_INFORMATION',
      answer: "I don't have that information",
      language: 'en',
      sources: [],
    });
  });

  it('answers straight from the knowledge base when no tool is needed', async () => {
    const kb = {
      status: 'ANSWERED',
      answer: 'Visiting hours are 4 to 8 pm.',
      language: 'en',
      sources: [
        {
          entryId: 'KB-010',
          title: { en: 'Visiting hours', ar: 'مواعيد الزيارة' },
        },
      ],
    };
    const { service, fetchMock, tools } = setup([kb]);

    expect(await service.ask('visiting hours?', 'ADMIN', NOW)).toEqual(kb);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(tools.run).not.toHaveBeenCalled();
  });
});
