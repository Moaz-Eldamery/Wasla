import { Redirect, Tabs, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Text, type ColorValue } from 'react-native';
import { getSessionToken, listMyNotifications, subscribeAuth } from '../../lib/api';
import { listenForPushOpen } from '../../lib/push';
import { connectLive } from '../../lib/socket';
import { useTranslation } from '../../translations/i18n';

function TabIcon({ symbol, color }: { symbol: string; color: ColorValue }) {
  return (
    <Text accessible={false} importantForAccessibility="no" style={{ fontSize: 18, color }}>
      {symbol}
    </Text>
  );
}

export default function TabsLayout() {
  const { t } = useTranslation();
  const [token, setToken] = useState<string | null>(getSessionToken);
  const router = useRouter();
  useEffect(() => {
    if (!token) return;
    let stopped = false;
    let disconnect: (() => void) | undefined;
    void listenForPushOpen(() => router.push('/(tabs)/notifications')).then((cleanup) => {
      if (stopped) cleanup(); else disconnect = cleanup;
    }).catch(() => {});
    return () => { stopped = true; disconnect?.(); };
  }, [token, router]);
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const [countUnavailable, setCountUnavailable] = useState(false);

  useEffect(() => {
    return subscribeAuth(() => {
      setToken(getSessionToken());
    });
  }, []);

  useEffect(() => {
    if (!token) {
      setUnreadCount(null);
      setCountUnavailable(false);
      return undefined;
    }

    let active = true;
    const refreshCount = async () => {
      try {
        const { unreadCount: count } = await listMyNotifications();
        if (active) {
          setUnreadCount(count);
          setCountUnavailable(false);
        }
      } catch {
        if (active) {
          setUnreadCount(null);
          setCountUnavailable(true);
        }
      }
    };
    void refreshCount();
    const close = connectLive({
      onChange: (change) => {
        if (change.type === 'notification.changed' || change.type === 'notifications.changed') {
          void refreshCount();
        }
      },
      onReconnect: () => void refreshCount(),
    });
    return () => {
      active = false;
      close();
    };
  }, [token]);

  if (!token) {
    return <Redirect href="/(auth)/login" />;
  }

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: '#0B5CAB',
        tabBarInactiveTintColor: '#64748B',
        tabBarLabelStyle: {
          fontSize: 12,
          fontWeight: '600',
        },
      }}
    >
      <Tabs.Screen name="follow-ups" options={{ href: null, title: t('followUps.title') }} />
      <Tabs.Screen name="dependents" options={{ href: null, title: t('dependents.title') }} />
      <Tabs.Screen
        name="book"
        options={{
          title: t('booking.tabTitle'),
          tabBarAccessibilityLabel: t('booking.tabTitle'),
          tabBarIcon: ({ color }) => <TabIcon symbol="📅" color={color} />,
        }}
      />
      <Tabs.Screen
        name="visit"
        options={{
          title: t('visit.tabTitle'),
          tabBarAccessibilityLabel: t('visit.tabTitle'),
          tabBarIcon: ({ color }) => <TabIcon symbol="🧭" color={color} />,
        }}
      />
      <Tabs.Screen
        name="notifications"
        options={{
          title: t('notifications.tabTitle'),
          tabBarAccessibilityLabel:
            unreadCount !== null
              ? t('notifications.tabUnread', { count: unreadCount })
              : countUnavailable
                ? t('notifications.countUnavailable')
                : t('notifications.tabTitle'),
          tabBarBadge: unreadCount === null ? (countUnavailable ? '!' : undefined) : unreadCount || undefined,
          tabBarBadgeStyle: { fontSize: 10 },
          tabBarIcon: ({ color }) => <TabIcon symbol="🔔" color={color} />,
        }}
      />
      <Tabs.Screen
        name="results"
        options={{
          title: t('results.tabTitle'),
          tabBarAccessibilityLabel: t('results.tabTitle'),
          tabBarIcon: ({ color }) => <TabIcon symbol="📋" color={color} />,
        }}
      />
      <Tabs.Screen
        name="assistant"
        options={{
          title: t('assistant.tabTitle'),
          tabBarAccessibilityLabel: t('assistant.tabTitle'),
          tabBarIcon: ({ color }) => <TabIcon symbol="💬" color={color} />,
        }}
      />
      <Tabs.Screen name="profile" options={{ href: null }} />
    </Tabs>
  );
}
