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
  listMyFollowUps,
  type PatientFollowUp,
} from '../../lib/api';
import { connectLive } from '../../lib/socket';
import {
  getAppLanguage,
  isRtlLanguage,
  translateErrorCode,
  useTranslation,
} from '../../translations/i18n';

/** Pending requests; booking with a doctor fulfils the oldest request for that doctor. */
export default function FollowUpsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const lang = getAppLanguage();
  const rtl = isRtlLanguage(lang);
  const [items, setItems] = useState<PatientFollowUp[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const version = useRef(0);
  const focused = useRef(false);
  const load = useCallback(async (pull = false) => {
    const requestId = ++version.current;
    if (pull) setRefreshing(true);
    try {
      const rows = await listMyFollowUps();
      if (focused.current && version.current === requestId) {
        setItems(rows);
        setError(null);
      }
    } catch (err) {
      if (focused.current && version.current === requestId)
        setError(
          translateErrorCode(
            err instanceof ApiClientError ? err.code : 'INTERNAL',
          ),
        );
    } finally {
      if (focused.current && version.current === requestId) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      void load();
      const stop = connectLive({
        onChange: (event) => {
          if (event.type === 'appointment.changed') void load();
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
        version.current++;
        clearInterval(timer);
        stop();
      };
    }, [load]),
  );
  const date = (day: string) =>
    new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${day}T00:00:00Z`));
  const text = [styles.text, rtl && styles.rtl];
  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('followUps.title')} />
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              void load(true);
            }}
          />
        }
      >
        <Text style={text}>{t('followUps.oldest')}</Text>
        {error && (
          <View>
            <Text accessibilityRole="alert" style={[...text, styles.error]}>
              {error}
            </Text>
            <Pressable
              accessibilityRole="button"
              style={styles.button}
              onPress={() => {
                void load();
              }}
            >
              <Text style={styles.link}>{t('followUps.retry')}</Text>
            </Pressable>
          </View>
        )}
        {loading ? (
          <ActivityIndicator accessibilityLabel={t('followUps.loading')} />
        ) : !items.length && !error ? (
          <Text style={text}>{t('followUps.empty')}</Text>
        ) : (
          items.map((item) => (
            <View key={item.id} style={styles.card}>
              <Text accessibilityRole="header" style={[...text, styles.title]}>
                {item.doctor.name}
              </Text>
              <Text style={text}>
                {t('followUps.due', { date: date(item.dueOn) })}
              </Text>
              {item.note && <Text style={text}>{item.note}</Text>}
              {!item.bookingDepartmentId && (
                <Text style={text}>{t('followUps.unavailable')}</Text>
              )}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('followUps.bookDoctor', {
                  name: item.doctor.name,
                })}
                disabled={!item.bookingDepartmentId}
                style={[
                  styles.button,
                  !item.bookingDepartmentId && styles.disabled,
                ]}
                onPress={() => {
                  if (item.bookingDepartmentId)
                    router.push({
                      pathname: '/(tabs)/book',
                      params: {
                        followUpDoctorId: item.doctor.id,
                        followUpDepartmentId: item.bookingDepartmentId,
                      },
                    });
                }}
              >
                <Text style={styles.link}>{t('followUps.book')}</Text>
              </Pressable>
            </View>
          ))
        )}
        <Pressable
          accessibilityRole="button"
          style={styles.button}
          onPress={() => router.push('/(tabs)/book')}
        >
          <Text style={styles.link}>{t('followUps.back')}</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F8FAFC' },
  content: { padding: 20, gap: 16, paddingBottom: 40 },
  card: {
    backgroundColor: '#FFFFFF',
    borderColor: '#CBD5E1',
    borderWidth: 1,
    borderRadius: 12,
    padding: 16,
    gap: 8,
  },
  text: { color: '#0F172A', fontSize: 16, lineHeight: 24 },
  rtl: { textAlign: 'right', writingDirection: 'rtl' },
  title: { fontWeight: '700', fontSize: 18 },
  error: { color: '#B91C1C' },
  button: { minHeight: 44, justifyContent: 'center', paddingVertical: 8 },
  link: { color: '#0B5CAB', fontWeight: '600', fontSize: 16 },
  disabled: { opacity: 0.5 },
});
