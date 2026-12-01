import { Injectable } from '@nestjs/common';

export type PushResult =
  | { status: 'ok'; ticket?: string }
  | { status: 'retry' | 'failed' | 'invalid' };
type ProviderData = {
  status?: string;
  id?: string;
  details?: { error?: string };
};

/** Fixed provider URL; tokens, provider responses and secrets never enter logs. */
@Injectable()
export class ExpoPushService {
  async send(token: string, language: string): Promise<PushResult> {
    return this.call('send', {
      to: token,
      title: language === 'ar' ? 'وصلة' : 'Wasla',
      body:
        language === 'ar'
          ? 'لديك تحديث في وصلة. افتح التطبيق للاطلاع عليه.'
          : 'You have an update in Wasla. Open the app to view it.',
      data: { screen: 'notifications' },
      sound: 'default',
      channelId: 'default',
      ttl: 300,
    });
  }
  async receipt(ticket: string): Promise<PushResult> {
    return this.call('getReceipts', { ids: [ticket] }, ticket);
  }
  private async call(
    path: string,
    body: unknown,
    ticket?: string,
  ): Promise<PushResult> {
    try {
      const response = await fetch(`https://exp.host/--/api/v2/push/${path}`, {
        method: 'POST',
        signal: AbortSignal.timeout(10_000),
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(process.env.EXPO_ACCESS_TOKEN
            ? { Authorization: `Bearer ${process.env.EXPO_ACCESS_TOKEN}` }
            : {}),
        },
        body: JSON.stringify(body),
      });
      if (response.status === 429 || response.status >= 500)
        return { status: 'retry' };
      if (!response.ok) return { status: 'failed' };
      const json = (await response.json()) as {
        data?: ProviderData | Record<string, ProviderData>;
      };
      const data = ticket
        ? (json.data as Record<string, ProviderData> | undefined)?.[ticket]
        : (json.data as ProviderData | undefined);
      if (ticket && !data) return { status: 'retry' };
      if (data?.status === 'ok')
        return ticket
          ? { status: 'ok' }
          : typeof data.id === 'string'
            ? { status: 'ok', ticket: data.id }
            : { status: 'retry' };
      if (data?.details?.error === 'DeviceNotRegistered')
        return { status: 'invalid' };
      if (data?.details?.error === 'MessageRateExceeded')
        return { status: 'retry' };
      return { status: 'failed' };
    } catch {
      return { status: 'retry' };
    }
  }
}
