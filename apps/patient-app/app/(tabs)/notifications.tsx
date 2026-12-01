import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenHeader } from '../../components/ScreenHeader';
import {
  ApiClientError,
  listMyNotifications,
  markMyNotificationRead,
  getPushDeviceStatus,
  unregisterPushDevice,
  type Notification,
} from '../../lib/api';
import { connectLive } from '../../lib/socket';
import { enablePush, isPushAvailable } from '../../lib/push';
import {
  formatCairoDateTime,
  getAppLanguage,
  isRtlLanguage,
  pickLocalized,
  translateErrorCode,
  useTranslation,
} from '../../translations/i18n';

export default function NotificationsScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const lang = getAppLanguage();
  const rtl = isRtlLanguage(lang);
  const [items, setItems] = useState<Notification[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pushEnabled, setPushEnabled] = useState<boolean | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMessage, setPushMessage] = useState<string | null>(null);
  const pushPending = useRef(false);
  const pushVersion = useRef(0);
  const generation = useRef(0);
  const focused = useRef(false);
  const pendingReads = useRef(new Set<string>());
  const fail = useCallback(
    (err: unknown) =>
      setError(
        translateErrorCode(
          err instanceof ApiClientError ? err.code : 'INTERNAL',
        ),
      ),
    [],
  );

  const load = useCallback(
    async (cursor?: string, pull = false) => {
      const version = cursor ? generation.current : ++generation.current;
      if (cursor) setMore(true);
      if (pull) setRefreshing(true);
      try {
        const page = await listMyNotifications(cursor);
        if (!focused.current || version !== generation.current) return;
        setItems((old) =>
          cursor
            ? [
                ...old,
                ...page.items.filter((n) => !old.some((o) => o.id === n.id)),
              ]
            : page.items,
        );
        setNextCursor(page.nextCursor);
        setUnread(page.unreadCount);
        setError(null);
      } catch (err) {
        if (focused.current && version === generation.current) fail(err);
      } finally {
        if (focused.current && version === generation.current) {
          setLoading(false);
          setRefreshing(false);
          setMore(false);
        }
      }
    },
    [fail],
  );

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      const version = ++pushVersion.current;
      if (isPushAvailable()) void getPushDeviceStatus().then(status => {
        if (focused.current && pushVersion.current === version) setPushEnabled(status.enabled);
      }).catch(() => { if (focused.current) setPushMessage(t('push.error')); });
      void load();
      const disconnect = connectLive({
        onChange: (event) => {
          if (event.type === 'notifications.changed' || event.type === 'notification.changed') {
            void load();
          }
        },
        onReconnect: () => {
          void load();
        },
      });
      const timer = setInterval(() => {
        void load();
      }, 60_000);
      return () => {
        focused.current = false;
        pushVersion.current++;
        generation.current++;
        clearInterval(timer);
        disconnect();
      };
    }, [load, lang]),
  );

  const togglePush = async () => {
    if (pushPending.current) return;
    pushPending.current = true;
    pushVersion.current++;
    setPushBusy(true);
    try {
      if (pushEnabled) {
        await unregisterPushDevice();
        if (focused.current) { setPushEnabled(false); setPushMessage(null); }
      } else {
        const result = await enablePush(lang === 'ar' ? 'ar' : 'en');
        if (focused.current) {
          if (result === 'enabled') { setPushEnabled(true); setPushMessage(null); }
          else setPushMessage(t(`push.${result}`));
        }
      }
    } catch { if (focused.current) setPushMessage(t('push.error')); }
    finally { pushPending.current = false; if (focused.current) setPushBusy(false); }
  };

  const mark = async (item: Notification): Promise<boolean> => {
    if (pendingReads.current.has(item.id)) return false;
    pendingReads.current.add(item.id);
    const version = generation.current;
    setBusy((old) => [...old, item.id]);
    try {
      const saved = await markMyNotificationRead(item.id);
      if (!focused.current) return false;
      if (version !== generation.current) {
        void load();
        return true;
      }
      setItems((old) => old.map((n) => (n.id === item.id ? saved : n)));
      if (!item.readAt) setUnread((old) => Math.max(0, old - 1));
      setError(null);
      return true;
    } catch (err) {
      if (focused.current) fail(err);
      return false;
    } finally {
      pendingReads.current.delete(item.id);
      if (focused.current) setBusy((old) => old.filter((id) => id !== item.id));
    }
  };
  const open = async (item: Notification) => {
    if (!item.readAt && !(await mark(item))) return;
    setError(null);
    if (item.kind === 'RESULT_READY' && item.testId) {
      router.push({ pathname: '/(tabs)/results', params: { testId: item.testId } });
    } else if (item.kind === 'APPOINTMENT_CANCELLED') {
      router.push('/(tabs)/book');
    } else {
      router.push({ pathname: '/(tabs)/visit', params: { appointmentId: item.appointmentId } });
    }
  };
  const text = [styles.text, rtl && styles.rtl];
  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('inbox.title')} />
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              void load(undefined, true);
            }}
          />
        }
      >
        <View style={styles.card}>
          <Text style={text}>{t('push.description')}</Text>
          {isPushAvailable() ? (
            <Pressable accessibilityRole="button" disabled={pushBusy} onPress={() => { void togglePush(); }} style={styles.action}>
              <Text style={styles.link}>{t(pushBusy ? 'push.saving' : pushEnabled ? 'push.disable' : 'push.enable')}</Text>
            </Pressable>
          ) : <Text style={text}>{t('push.unavailable')}</Text>}
          {pushMessage && <Text style={text} accessibilityLiveRegion="polite">{pushMessage}</Text>}
        </View>
        <Text style={text} accessibilityLiveRegion="polite">
          {t('inbox.unread', { count: unread })}
        </Text>
        {error && (
          <View>
            <Text style={[...text, styles.error]} accessibilityRole="alert">
              {error}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void load();
              }}
            >
              <Text style={styles.link}>{t('inbox.retry')}</Text>
            </Pressable>
          </View>
        )}
        {loading ? (
          <ActivityIndicator accessibilityLabel={t('inbox.loading')} />
        ) : !items.length && !error ? (
          <Text style={text}>{t('inbox.empty')}</Text>
        ) : (
          items.map((item) => (
            <View
              key={item.id}
              style={[styles.card, !item.readAt && styles.unread]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${pickLocalized(item.title, lang)}, ${pickLocalized(item.body, lang)}, ${formatCairoDateTime(item.createdAt, lang)}, ${t(item.readAt ? 'inbox.read' : 'inbox.new')}`}
                accessibilityState={{ disabled: busy.includes(item.id) }}
                disabled={busy.includes(item.id)}
                onPress={() => {
                  void open(item);
                }}
                style={styles.openArea}
              >
                <Text style={[...text, styles.title]} accessibilityRole="header">
                  {pickLocalized(item.title, lang)}
                </Text>
                <Text style={text}>{pickLocalized(item.body, lang)}</Text>
                <Text style={[...text, styles.date]}>
                  {formatCairoDateTime(item.createdAt, lang)}
                </Text>
                <Text style={[...text, styles.date]}>
                  {t(item.readAt ? 'inbox.read' : 'inbox.new')}
                </Text>
                <Text style={styles.link}>
                  {t(
                    item.kind === 'RESULT_READY'
                      ? 'inbox.results'
                      : item.kind === 'APPOINTMENT_CANCELLED'
                        ? 'inbox.bookAgain'
                        : 'inbox.visit',
                  )}
                </Text>
              </Pressable>
            {!item.readAt && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('inbox.markReadItem', {
                  title: pickLocalized(item.title, lang),
                })}
                disabled={busy.includes(item.id)}
                onPress={() => {
                  void mark(item);
                }}
                style={styles.action}
              >
                <Text style={styles.link}>
                  {t(busy.includes(item.id) ? 'inbox.saving' : 'inbox.markRead')}
                </Text>
              </Pressable>
            )}
            </View>
          ))
        )}
        {nextCursor && (
          <Pressable
            accessibilityRole="button"
            disabled={more}
            onPress={() => {
              void load(nextCursor);
            }}
            style={styles.action}
          >
            <Text style={styles.link}>
              {t(more ? 'inbox.loading' : 'inbox.more')}
            </Text>
          </Pressable>
        )}
      </ScrollView>
    </View>
  );
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F8FAFC' },
  content: { padding: 20, gap: 16, paddingBottom: 40 },
  card: {
    padding: 16,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    gap: 8,
  },
  openArea: { gap: 8, minHeight: 44 },
  unread: { borderColor: '#0B5CAB', borderStartWidth: 4 },
  text: { fontSize: 16, color: '#0F172A', lineHeight: 24 },
  rtl: { textAlign: 'right', writingDirection: 'rtl' },
  title: { fontWeight: '700', fontSize: 18 },
  date: { fontSize: 13, color: '#475569' },
  error: { color: '#B91C1C' },
  action: { minHeight: 44, justifyContent: 'center', paddingVertical: 8 },
  link: { color: '#0B5CAB', fontWeight: '600', fontSize: 16 },
});
