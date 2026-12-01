import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiClientService, defaultAiTimeoutMs } from './ai-client.service.js';

describe('AiClientService timeout', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('waits 15 s by default and AI_TIMEOUT_MS when set (a local model is slower)', () => {
    expect(defaultAiTimeoutMs()).toBe(15_000);
    vi.stubEnv('AI_TIMEOUT_MS', '60000');
    expect(defaultAiTimeoutMs()).toBe(60_000);
    vi.stubEnv('AI_TIMEOUT_MS', 'not-a-number');
    expect(defaultAiTimeoutMs()).toBe(15_000);
  });

  it('uses the configured timeout unless the caller gives its own', async () => {
    vi.stubEnv('AI_TIMEOUT_MS', '60000');
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const ai = new AiClientService();
    const anything = (v: unknown): v is object => typeof v === 'object';

    await ai.post('/x', {}, anything);
    await ai.post('/x', {}, anything, 800);

    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([60_000, 800]);
  });
});
