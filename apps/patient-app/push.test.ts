import { enablePush } from './lib/push';
import { getSessionToken, registerPushDevice } from './lib/api';
import * as Notifications from 'expo-notifications';

jest.mock('expo-constants', () => ({ __esModule: true, default: { appOwnership: 'standalone', easConfig: { projectId: '00000000-0000-4000-8000-000000000061' } } }));
jest.mock('./lib/api', () => ({ getSessionToken: jest.fn(), registerPushDevice: jest.fn(async () => ({ enabled: true })) }));
jest.mock('expo-notifications', () => ({
  getPermissionsAsync: jest.fn(), requestPermissionsAsync: jest.fn(), getExpoPushTokenAsync: jest.fn(),
  setNotificationChannelAsync: jest.fn(), AndroidImportance: { DEFAULT: 3 },
}));
describe('native push opt-in', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getSessionToken as jest.Mock).mockReturnValue('synthetic-session');
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });
    (Notifications.getExpoPushTokenAsync as jest.Mock).mockResolvedValue({ data: 'ExpoPushToken[synthetic]' });
  });
  it('requests permission only when needed and never registers after denial', async () => {
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false });
    (Notifications.requestPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false });
    expect(await enablePush('en')).toBe('permission');
    expect(Notifications.getExpoPushTokenAsync).not.toHaveBeenCalled(); expect(registerPushDevice).not.toHaveBeenCalled();
  });
  it('registers the Expo token and chosen language through the authenticated API', async () => {
    expect(await enablePush('ar')).toBe('enabled');
    expect(registerPushDevice).toHaveBeenCalledWith('ExpoPushToken[synthetic]', 'ar');
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  });
  it('refuses to register when the login changes while obtaining the token', async () => {
    (getSessionToken as jest.Mock).mockReturnValueOnce('old-session').mockReturnValue('new-session');
    await expect(enablePush('en')).rejects.toThrow('Session changed'); expect(registerPushDevice).not.toHaveBeenCalled();
  });
});
