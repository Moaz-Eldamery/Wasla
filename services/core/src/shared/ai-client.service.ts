import { Injectable } from '@nestjs/common';
import { ApiError } from './api-error.js';

/** How long to wait for the AI service: AI_TIMEOUT_MS (a local model needs longer), else 15 s. */
export function defaultAiTimeoutMs(): number {
  const configured = Number(process.env.AI_TIMEOUT_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : 15_000;
}

/**
 * The only code in the core that calls the AI service, which is reachable only
 * on the internal `ai` network. Any failure (network error, timeout, non-2xx,
 * or a payload that fails `isValid`) becomes 503 AI_UNAVAILABLE, so a feature
 * degrades instead of breaking the rest of the core.
 *
 * Never logs the request, the response or the error: they may hold a question,
 * symptoms or other private text.
 */
@Injectable()
export class AiClientService {
  async post<T>(
    path: string,
    body: unknown,
    isValid: (value: unknown) => value is T,
    timeoutMs = defaultAiTimeoutMs(),
  ): Promise<T> {
    const baseUrl = (process.env.AI_SERVICE_URL ?? 'http://ai:8000').replace(
      /\/+$/,
      '',
    );
    try {
      const response = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok)
        throw new Error('AI service returned a non-success status');
      const payload: unknown = await response.json();
      if (!isValid(payload))
        throw new Error('AI service returned an invalid payload');
      return payload;
    } catch {
      throw new ApiError(
        503,
        'AI_UNAVAILABLE',
        'The AI service is temporarily unavailable.',
      );
    }
  }
}
