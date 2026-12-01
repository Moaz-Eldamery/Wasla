import type { ArgumentsHost } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { vi } from 'vitest';
import { ApiExceptionFilter } from './api-exception.filter.js';

function mockHost() {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  const setHeader = vi.fn();
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status, setHeader }),
    }),
  } as unknown as ArgumentsHost;
  return { host, status, json };
}

describe('ApiExceptionFilter log redaction (KAN-35)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('redacts passwords, verification codes and tokens from unexpected error logs', () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const filter = new ApiExceptionFilter();
    const { host, status, json } = mockHost();

    const sensitive = Object.assign(
      new Error('Query failed with password=super-secret-pass code=482910 token=tok_live_999'),
      { code: 'P2002' },
    );
    filter.catch(sensitive, host);

    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({
      error: { code: 'INTERNAL', message: 'Something went wrong.' },
    });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const logged = String(errorSpy.mock.calls[0]?.[0] ?? '');
    expect(logged).toContain('Error');
    expect(logged).toContain('P2002');
    expect(logged).not.toContain('super-secret-pass');
    expect(logged).not.toContain('482910');
    expect(logged).not.toContain('tok_live_999');
  });
});
