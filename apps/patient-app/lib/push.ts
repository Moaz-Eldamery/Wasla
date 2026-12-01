import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { getSessionToken, registerPushDevice } from './api';

function projectId() {
  return process.env.EXPO_PUBLIC_EAS_PROJECT_ID || Constants.easConfig?.projectId || (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
}
export function isPushAvailable() {
  return Platform.OS !== 'web' && Constants.appOwnership !== 'expo' && Boolean(projectId());
}
export async function enablePush(language: 'ar' | 'en'): Promise<'enabled' | 'permission' | 'unavailable'> {
  if (!isPushAvailable()) return 'unavailable';
  const session = getSessionToken();
  // Load only in configured native builds; Expo Go/web must not initialize this module.
  const notifications: typeof import('expo-notifications') = require('expo-notifications');
  if (Platform.OS === 'android') await notifications.setNotificationChannelAsync('default', { name: 'Wasla', importance: notifications.AndroidImportance.DEFAULT });
  let permission = await notifications.getPermissionsAsync();
  if (!permission.granted) permission = await notifications.requestPermissionsAsync();
  if (!permission.granted) return 'permission';
  const token = (await notifications.getExpoPushTokenAsync({ projectId: projectId() })).data;
  if (!session || getSessionToken() !== session) throw new Error('Session changed');
  await registerPushDevice(token, language);
  return 'enabled';
}

/** Only a fixed inbox destination is accepted, after the current login is checked. */
export async function listenForPushOpen(open: () => void): Promise<() => void> {
  if (!isPushAvailable()) return () => {};
  const notifications: typeof import('expo-notifications') = require('expo-notifications');
  let active = true;
  const handle = (response: import('expo-notifications').NotificationResponse | null) => {
    if (active && getSessionToken() && response?.notification.request.content.data?.screen === 'notifications') {
      open();
      void notifications.clearLastNotificationResponseAsync().catch(() => {});
    }
  };
  const subscription = notifications.addNotificationResponseReceivedListener(handle);
  notifications.setNotificationHandler({ handleNotification: async () => ({ shouldPlaySound: true, shouldSetBadge: false, shouldShowBanner: true, shouldShowList: true }) });
  void notifications.getLastNotificationResponseAsync().then(handle).catch(() => {});
  return () => { active = false; subscription.remove(); };
}
