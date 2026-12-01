import { ExpoPushService } from './expo-push.service.js';

describe('Expo public-channel privacy and provider outcomes', () => {
  afterEach(() => vi.unstubAllGlobals());
  const respond = (data: unknown, status = 200) => {
    const fetcher = vi
      .fn()
      .mockResolvedValue({
        ok: status < 400,
        status,
        json: async () => ({ data }),
      });
    vi.stubGlobal('fetch', fetcher);
    return fetcher;
  };
  it('sends only a fixed bilingual prompt and inbox destination', async () => {
    const fetcher = respond({ status: 'ok', id: 'synthetic-ticket' });
    expect(
      await new ExpoPushService().send('ExpoPushToken[synthetic]', 'en'),
    ).toEqual({ status: 'ok', ticket: 'synthetic-ticket' });
    const body = JSON.parse(fetcher.mock.calls[0][1].body);
    expect(body).toEqual({
      to: 'ExpoPushToken[synthetic]',
      title: 'Wasla',
      body: 'You have an update in Wasla. Open the app to view it.',
      data: { screen: 'notifications' },
      sound: 'default',
      channelId: 'default',
      ttl: 300,
    });
    await new ExpoPushService().send('ExpoPushToken[synthetic]', 'ar');
    expect(JSON.parse(fetcher.mock.calls[1][1].body).body).toContain('وصلة');
  });
  it.each([429, 500, 503])('retries HTTP %s', async (status) => {
    respond(null, status);
    expect(await new ExpoPushService().send('fake', 'en')).toEqual({
      status: 'retry',
    });
  });
  it('disables an unregistered token found through receipts', async () => {
    respond({
      ticket: { status: 'error', details: { error: 'DeviceNotRegistered' } },
    });
    expect(await new ExpoPushService().receipt('ticket')).toEqual({
      status: 'invalid',
    });
  });
  it('retries missing receipts but refuses permanent payload errors', async () => {
    respond({});
    expect(await new ExpoPushService().receipt('ticket')).toEqual({
      status: 'retry',
    });
    respond(null, 400);
    expect(await new ExpoPushService().send('fake', 'en')).toEqual({
      status: 'failed',
    });
  });
});
