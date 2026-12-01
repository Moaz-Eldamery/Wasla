import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Dropdown } from '../../components/Dropdown';
import {
  ApiClientError,
  listMyDependents,
  createMyDependent,
  listDependentAppointments,
  cancelDependentAppointment,
  type DependentProfile,
  type Appointment,
} from '../../lib/api';
import {
  formatCairoDateTime,
  getAppLanguage,
  isRtlLanguage,
  translateErrorCode,
  useTranslation,
} from '../../translations/i18n';

export default function DependentsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ dependentId?: string }>();
  const preferred =
    typeof params.dependentId === 'string' ? params.dependentId : undefined;
  const lang = getAppLanguage();
  const rtl = isRtlLanguage(lang);
  const [profiles, setProfiles] = useState<DependentProfile[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [name, setName] = useState('');
  const [relationship, setRelationship] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingAppointments, setLoadingAppointments] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string[]>([]);
  const scope = useRef<string | null>(null);
  const version = useRef(0);
  const focused = useRef(false);
  const saving = useRef(false);
  const profileVersion = useRef(0);
  const lastPreferred = useRef<string | undefined>(undefined);
  const fail = useCallback(
    (err: unknown) =>
      setError(
        translateErrorCode(
          err instanceof ApiClientError ? err.code : 'INTERNAL',
        ),
      ),
    [],
  );
  const choose = useCallback(
    async (id: string) => {
      scope.current = id;
      const requestId = ++version.current;
      setSelected(id);
      setAppointments([]);
      setLoadingAppointments(true);
      try {
        const rows = await listDependentAppointments(id);
        if (focused.current && version.current === requestId) {
          setAppointments(rows);
          setError(null);
        }
      } catch (err) {
        if (focused.current && version.current === requestId) fail(err);
      } finally {
        if (focused.current && version.current === requestId)
          setLoadingAppointments(false);
      }
    },
    [fail],
  );
  const load = useCallback(async () => {
    const requestId = ++profileVersion.current;
    try {
      const rows = await listMyDependents();
      if (!focused.current || requestId !== profileVersion.current) return;
      setProfiles(rows);
      setError(null);
      const next =
        rows.find((p) => p.id === scope.current) ??
        rows.find((p) => p.id === preferred) ??
        rows[0];
      if (next) void choose(next.id);
      else {
        scope.current = null;
        version.current++;
        setSelected(null);
        setAppointments([]);
        setLoadingAppointments(false);
      }
    } catch (err) {
      if (focused.current && requestId === profileVersion.current) fail(err);
    } finally {
      if (focused.current && requestId === profileVersion.current)
        setLoading(false);
    }
  }, [choose, fail, preferred]);
  useFocusEffect(
    useCallback(() => {
      if (preferred !== lastPreferred.current) {
        scope.current = null;
        lastPreferred.current = preferred;
      }
      focused.current = true;
      void load();
      const timer = setInterval(() => {
        void load();
      }, 60_000);
      return () => {
        focused.current = false;
        version.current++;
        profileVersion.current++;
        clearInterval(timer);
      };
    }, [load]),
  );
  const create = async () => {
    if (saving.current || name.trim().length < 2 || !relationship.trim())
      return;
    saving.current = true;
    setCreating(true);
    try {
      const row = await createMyDependent(name.trim(), relationship.trim());
      if (!focused.current) return;
      profileVersion.current++;
      setProfiles((old) => [...old, row]);
      setName('');
      setRelationship('');
      setError(null);
      void choose(row.id);
    } catch (err) {
      if (focused.current) fail(err);
    } finally {
      saving.current = false;
      if (focused.current) setCreating(false);
    }
  };
  const cancel = async (visit: Appointment) => {
    const id = scope.current;
    if (!id || busy.includes(visit.id)) return;
    setBusy((old) => [...old, visit.id]);
    try {
      await cancelDependentAppointment(id, visit.id);
      if (focused.current && scope.current === id) void choose(id);
    } catch (err) {
      if (focused.current && scope.current === id) fail(err);
    } finally {
      if (focused.current)
        setBusy((old) => old.filter((value) => value !== visit.id));
    }
  };
  const target = profiles.find((p) => p.id === selected);
  const text = [styles.text, rtl && styles.rtl];
  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('dependents.title')} />
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={loading}
            onRefresh={() => {
              void load();
            }}
          />
        }
      >
        <Text style={text}>{t('dependents.scope')}</Text>
        {error && (
          <View>
            <Text style={[...text, styles.error]} accessibilityRole="alert">
              {error}
            </Text>
            <Pressable
              accessibilityRole="button"
              style={styles.action}
              onPress={() => {
                void load();
              }}
            >
              <Text style={styles.link}>{t('dependents.retry')}</Text>
            </Pressable>
          </View>
        )}
        <View style={styles.card}>
          <Text accessibilityRole="header" style={[...text, styles.title]}>
            {t('dependents.add')}
          </Text>
          <TextInput
            accessibilityLabel={t('dependents.name')}
            placeholder={t('dependents.name')}
            value={name}
            onChangeText={setName}
            maxLength={100}
            style={[styles.input, rtl && styles.rtl]}
          />
          <TextInput
            accessibilityLabel={t('dependents.relationship')}
            placeholder={t('dependents.relationship')}
            value={relationship}
            onChangeText={setRelationship}
            maxLength={100}
            style={[styles.input, rtl && styles.rtl]}
          />
          <Pressable
            accessibilityRole="button"
            disabled={
              creating || name.trim().length < 2 || !relationship.trim()
            }
            style={styles.action}
            onPress={() => {
              void create();
            }}
          >
            <Text style={styles.link}>
              {t(creating ? 'dependents.saving' : 'dependents.create')}
            </Text>
          </Pressable>
        </View>
        {loading ? (
          <ActivityIndicator accessibilityLabel={t('dependents.loading')} />
        ) : !profiles.length ? (
          <Text style={text}>{t('dependents.empty')}</Text>
        ) : (
          <Dropdown
            testID="dependent-picker"
            label={t('dependents.select')}
            placeholder={t('dependents.select')}
            emptyText={t('dependents.empty')}
            options={profiles.map((p) => ({
              value: p.id,
              label: `${p.name} · ${p.relationship}`,
            }))}
            value={selected}
            onChange={(id) => {
              void choose(id);
            }}
          />
        )}
        {target && (
          <View>
            <Text accessibilityRole="header" style={[...text, styles.title]}>
              {t('dependents.appointmentsFor', { name: target.name })}
            </Text>
            <Pressable
              accessibilityRole="button"
              style={styles.action}
              onPress={() =>
                router.push({
                  pathname: '/(tabs)/book',
                  params: { dependentId: target.id, changeAppointmentId: '' },
                })
              }
            >
              <Text style={styles.link}>{t('dependents.book')}</Text>
            </Pressable>
            {loadingAppointments ? (
              <ActivityIndicator />
            ) : !appointments.length ? (
              <Text style={text}>{t('dependents.noAppointments')}</Text>
            ) : (
              appointments.map((visit) => (
                <View key={visit.id} style={styles.card}>
                  <Text style={text}>{visit.doctor.name}</Text>
                  <Text style={text}>
                    {formatCairoDateTime(visit.startsAt, lang)}
                  </Text>
                  <Text style={text}>{t(`status.${visit.status}`)}</Text>
                  {visit.cancelReason && (
                    <Text style={text}>{visit.cancelReason}</Text>
                  )}
                  {visit.status === 'BOOKED' && (
                    <View>
                      <Pressable
                        accessibilityRole="button"
                        disabled={busy.includes(visit.id)}
                        style={styles.action}
                        onPress={() => {
                          void cancel(visit);
                        }}
                      >
                        <Text style={styles.link}>
                          {t('dependents.cancel')}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={busy.includes(visit.id)}
                        style={styles.action}
                        onPress={() =>
                          router.push({
                            pathname: '/(tabs)/book',
                            params: {
                              dependentId: target.id,
                              changeAppointmentId: visit.id,
                            },
                          })
                        }
                      >
                        <Text style={styles.link}>
                          {t('dependents.reschedule')}
                        </Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              ))
            )}
          </View>
        )}
      </ScrollView>
    </View>
  );
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F8FAFC' },
  content: { padding: 20, gap: 16, paddingBottom: 40 },
  text: { fontSize: 16, lineHeight: 24, color: '#0F172A' },
  rtl: { textAlign: 'right', writingDirection: 'rtl' },
  card: {
    padding: 16,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    gap: 8,
    marginTop: 12,
  },
  title: { fontSize: 18, fontWeight: '700' },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: '#64748B',
    borderRadius: 8,
    padding: 10,
    color: '#0F172A',
    fontSize: 16,
  },
  action: { minHeight: 44, justifyContent: 'center', paddingVertical: 8 },
  link: { color: '#0B5CAB', fontSize: 16, fontWeight: '600' },
  error: { color: '#B91C1C' },
});
