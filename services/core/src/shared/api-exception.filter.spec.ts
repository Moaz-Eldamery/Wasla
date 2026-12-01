import type { ArgumentsHost } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { vi } from 'vitest';
import { ApiExceptionFilter } from './api-exception.filter.js';

function mockHost() {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status }),
    }),
  } as unknown as ArgumentsHost;
  return { host, status, json };
}

describe('ApiExceptionFilter log redaction (KAN-35)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('redacts medical notes, passwords and codes from unexpected error logs', () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const filter = new ApiExceptionFilter();
    const { host, status, json } = mockHost();

    const sensitive = Object.assign(
      new Error(
        'DB error inserting clinicalNotes="Patient diagnosed with hypertension" password=secret-pw code=123456',
      ),
      { code: 'P2025' },
    );
    filter.catch(sensitive, host);

    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({
      error: { code: 'INTERNAL', message: 'Something went wrong.' },
    });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const logged = String(errorSpy.mock.calls[0]?.[0] ?? '');
    expect(logged).toContain('Error');
    expect(logged).toContain('P2025');
    expect(logged).not.toContain('hypertension');
    expect(logged).not.toContain('secret-pw');
    expect(logged).not.toContain('123456');
  });
});
