import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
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
import { Dropdown } from '../../components/Dropdown';
import { ScreenHeader } from '../../components/ScreenHeader';
import { VISIT_REFRESH_MS, VisitSteps, isActiveStage } from '../../components/VisitSteps';
import {
  ApiClientError,
  cancelMyAppointment,
  getAppointmentJourney,
  getQueuePosition,
  listDoctorFreeSlots,
  listMyAppointments,
  listMyResults,
  rescheduleMyAppointment,
  type Appointment,
  type Journey,
  type Slot,
} from '../../lib/api';
import { connectLive } from '../../lib/socket';
import {
  formatCairoDateTime,
  getAppLanguage,
  getCairoDayKey,
  isRtlLanguage,
  pickLocalized,
  translateErrorCode,
  useTranslation,
} from '../../translations/i18n';

interface VisitDetails {
  appointmentId: string;
  journey: Journey;
  hasTests: boolean;
  peopleAhead: number | null;
  estimatedWaitMinutes: number | null;
}

/**
 * My Visit: the patient's upcoming visits, plus today's completed visits that still
 * have a lab step, shown as five steps with what to do and where to go.
 */
export default function VisitScreen() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ appointmentId?: string }>();
  const routeAppointmentId =
    typeof params.appointmentId === 'string' ? params.appointmentId : null;
  const lang = getAppLanguage();
  const rtl = isRtlLanguage(lang);

  const [visits, setVisits] = useState<Appointment[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [details, setDetails] = useState<VisitDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [availableSlots, setAvailableSlots] = useState<Slot[]>([]);
  const [rescheduleSlotId, setRescheduleSlotId] = useState<string | null>(null);
  const [showReschedule, setShowReschedule] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [confirmingReschedule, setConfirmingReschedule] = useState(false);
  const [appointmentActionBusy, setAppointmentActionBusy] = useState(false);

  const showError = useCallback((err: unknown) => {
    setErrorMessage(
      translateErrorCode(err instanceof ApiClientError ? err.code : 'INTERNAL'),
    );
  }, []);

  // Only the visit picked last may write the details, so a slow answer for a
  // visit the patient already left can't replace the current one.
  const latestDetailsRequest = useRef<string | null>(null);

  const loadDetails = useCallback(
    async (appointmentId: string, { silent = false } = {}) => {
      latestDetailsRequest.current = appointmentId;
      const isCurrent = () => latestDetailsRequest.current === appointmentId;
      if (!silent) setLoadingDetails(true);
      try {
        const [journey, results] = await Promise.all([
          getAppointmentJourney(appointmentId),
          listMyResults(),
        ]);
        const position =
          journey.stage === 'CHECKED_IN' ? await getQueuePosition(appointmentId) : null;
        if (!isCurrent()) return;
        setDetails({
          appointmentId,
          journey,
          hasTests: results.some((r) => r.appointmentId === appointmentId),
          peopleAhead: position?.peopleAhead ?? null,
          estimatedWaitMinutes: position?.estimatedWaitMinutes ?? null,
        });
        setErrorMessage(null);
      } catch (err) {
        if (isCurrent()) showError(err);
      } finally {
        if (isCurrent()) setLoadingDetails(false);
      }
    },
    [showError],
  );

  const loadVisits = useCallback(
    async (preferredId: string | null, isPullRefresh = false) => {
      setErrorMessage(null);
      if (isPullRefresh) setRefreshing(true);
      try {
        const [upcoming, past] = await Promise.all([
          listMyAppointments('upcoming'),
          listMyAppointments('past'),
        ]);

        // A visit the doctor completed still counts until the patient is done at the lab.
        const today = getCairoDayKey(new Date().toISOString());
        const completedToday = past.filter(
          (a) => a.status === 'COMPLETED' && getCairoDayKey(a.startsAt) === today,
        );
        const stages = await Promise.all(
          completedToday.map((a) =>
            getAppointmentJourney(a.id).then(
              (j) => j.stage,
              () => null,
            ),
          ),
        );
        const unfinished = completedToday.filter((_, i) => stages[i] && stages[i] !== 'DONE');

        const list = [...unfinished, ...upcoming];
        const requested = [...upcoming, ...past].find((a) => a.id === preferredId);
        if (requested && !list.some((a) => a.id === requested.id)) list.push(requested);
        setVisits(list);

        const preferred =
          list.find((a) => a.id === preferredId) ??
          list.find((a) => a.status === 'CHECKED_IN' || a.status === 'IN_CONSULTATION') ??
          list[0] ??
          null;

        setSelectedId(preferred?.id ?? null);
        if (preferred && preferred.status !== 'CANCELLED') {
          await loadDetails(preferred.id, { silent: isPullRefresh });
        } else {
          latestDetailsRequest.current = null;
          setDetails(null);
        }
      } catch (err) {
        showError(err);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [loadDetails, showError],
  );

  // Tabs stay mounted, so reload every time My Visit comes into view: a visit
  // booked on the Book tab has to show up here. Keeps the visit the patient picked.
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;
  useFocusEffect(
    useCallback(() => {
      void loadVisits(routeAppointmentId ?? selectedIdRef.current);
    }, [loadVisits, routeAppointmentId]),
  );

  const shownDetails = details && details.appointmentId === selectedId ? details : null;
  const isActive = shownDetails ? isActiveStage(shownDetails.journey.stage) : false;

  // While the patient is in the hospital and this screen is open, keep it
  // current: changes arrive live (KAN-27), and coming back after a dropped
  // connection reloads too. A slow refresh stays as a safety net.
  useFocusEffect(
    useCallback(() => {
      if (!isActive || !selectedId) return undefined;
      const reload = () => void loadDetails(selectedId, { silent: true });
      const close = connectLive({ onChange: reload, onReconnect: reload });
      const timer = setInterval(reload, VISIT_REFRESH_MS);
      return () => {
        clearInterval(timer);
        close();
      };
    }, [isActive, selectedId, loadDetails]),
  );

  const selectedVisit = visits.find((v) => v.id === selectedId) ?? null;
  const canManageAppointment =
    selectedVisit?.status === 'BOOKED' && new Date(selectedVisit.startsAt).getTime() > Date.now();

  const cancelSelectedAppointment = async () => {
    if (!selectedVisit) return;
    setAppointmentActionBusy(true);
    setErrorMessage(null);
    try {
      await cancelMyAppointment(selectedVisit.id);
      setConfirmingCancel(false);
      await loadVisits(selectedVisit.id);
    } catch (error) {
      showError(error);
    } finally {
      setAppointmentActionBusy(false);
    }
  };

  const findRescheduleSlots = async () => {
    if (!selectedVisit) return;
    setAppointmentActionBusy(true);
    setErrorMessage(null);
    try {
      const slots = (await listDoctorFreeSlots(selectedVisit.doctor.id)).filter(
        (slot) => slot.clinic.id === selectedVisit.clinic.id,
      );
      setAvailableSlots(slots);
      setRescheduleSlotId(slots[0]?.id ?? null);
      setShowReschedule(true);
      setConfirmingReschedule(false);
    } catch (error) {
      showError(error);
    } finally {
      setAppointmentActionBusy(false);
    }
  };

  const confirmSelectedReschedule = async () => {
    if (!selectedVisit || !rescheduleSlotId) return;
    setAppointmentActionBusy(true);
    setErrorMessage(null);
    try {
      await rescheduleMyAppointment(selectedVisit.id, rescheduleSlotId);
      setShowReschedule(false);
      setConfirmingReschedule(false);
      await loadVisits(selectedVisit.id);
    } catch (error) {
      showError(error);
    } finally {
      setAppointmentActionBusy(false);
    }
  };

  return (
    <ScrollView
      testID="visit-scroll-view"
      contentContainerStyle={[
        styles.container,
        { paddingTop: insets.top + 16 },
      ]}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => void loadVisits(selectedId, true)} />
      }
    >
      <ScreenHeader title={t('visit.screenTitle')} />

      {errorMessage ? (
        <View
          style={styles.errorBox}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          testID="visit-error"
        >
          <Text style={[styles.errorText, rtl && styles.textRtl]}>{errorMessage}</Text>
        </View>
      ) : null}

      {loading ? (
        <ActivityIndicator testID="visit-loading" />
      ) : visits.length === 0 ? (
        <View style={styles.card} testID="visit-empty">
          <Text style={[styles.emptyText, rtl && styles.textRtl]}>{t('visit.noVisits')}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('visit.bookVisitButton')}
            testID="visit-go-book"
            onPress={() => router.push('/(tabs)/book')}
            style={styles.primaryButton}
          >
            <Text style={styles.primaryButtonText}>{t('visit.bookVisitButton')}</Text>
          </Pressable>
        </View>
      ) : (
        <>
          {visits.length > 1 ? (
            <Dropdown
              testID="visit-dropdown"
              label={t('visit.selectVisitLabel')}
              placeholder={t('visit.selectVisitLabel')}
              options={visits.map((v) => ({
                value: v.id,
                label: `${v.doctor.name} · ${formatCairoDateTime(v.startsAt, lang)}`,
                sublabel: pickLocalized(v.clinic.name, lang),
              }))}
              value={selectedId}
              onChange={(id) => {
                setSelectedId(id);
                setErrorMessage(null);
                void loadDetails(id);
              }}
            />
          ) : null}

          {selectedVisit ? (
            <View style={styles.card}>
              <Text style={[styles.visitDoctor, rtl && styles.textRtl]} testID="visit-doctor">
                {selectedVisit.doctor.name}
              </Text>
              <Text style={[styles.visitMeta, rtl && styles.textRtl]}>
                {formatCairoDateTime(selectedVisit.startsAt, lang)} ·{' '}
                {pickLocalized(selectedVisit.clinic.name, lang)}
              </Text>
              {selectedVisit.rescheduleReason ? (
                <Text style={[styles.visitMeta, rtl && styles.textRtl]} testID="visit-moved">
                  {t('visit.moved', { reason: selectedVisit.rescheduleReason })}
                </Text>
              ) : null}
              {canManageAppointment ? (
                <View style={styles.appointmentActions}>
                  {confirmingCancel ? (
                    <>
                      <Text
                        style={[styles.confirmText, rtl && styles.textRtl]}
                        accessibilityLiveRegion="polite"
                      >
                        {t('visit.confirmCancel')}
                      </Text>
                      <View style={[styles.actionRow, rtl && styles.rowReverse]}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ disabled: appointmentActionBusy }}
                          disabled={appointmentActionBusy}
                          onPress={() => void cancelSelectedAppointment()}
                          testID="visit-confirm-cancel"
                          style={[styles.actionButton, styles.cancelButton]}
                        >
                          <Text style={styles.cancelButtonText}>
                            {t('visit.confirmCancelButton')}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => setConfirmingCancel(false)}
                          testID="visit-keep-appointment"
                          style={[styles.actionButton, styles.secondaryButton]}
                        >
                          <Text style={styles.secondaryButtonText}>
                            {t('visit.keepAppointmentButton')}
                          </Text>
                        </Pressable>
                      </View>
                    </>
                  ) : (
                    <View style={[styles.actionRow, rtl && styles.rowReverse]}>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => setConfirmingCancel(true)}
                        testID="visit-cancel"
                        style={[styles.actionButton, styles.cancelButton]}
                      >
                        <Text style={styles.cancelButtonText}>{t('visit.cancelButton')}</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ disabled: appointmentActionBusy }}
                        disabled={appointmentActionBusy}
                        onPress={() => void findRescheduleSlots()}
                        testID="visit-reschedule"
                        style={[styles.actionButton, styles.secondaryButton]}
                      >
                        <Text style={styles.secondaryButtonText}>{t('visit.rescheduleButton')}</Text>
                      </Pressable>
                    </View>
                  )}
                  {showReschedule ? (
                    <>
                      {availableSlots.length > 0 ? (
                        <Dropdown
                          testID="visit-reschedule-slots"
                          label={t('visit.reschedulePickerLabel')}
                          placeholder={t('visit.reschedulePickerLabel')}
                          options={availableSlots.map((slot) => ({
                            value: slot.id,
                            label: formatCairoDateTime(slot.startsAt, lang),
                            sublabel: pickLocalized(slot.clinic.name, lang),
                          }))}
                          value={rescheduleSlotId}
                          onChange={setRescheduleSlotId}
                        />
                      ) : (
                        <Text style={[styles.confirmText, rtl && styles.textRtl]}>
                          {t('visit.noRescheduleSlots')}
                        </Text>
                      )}
                      {confirmingReschedule ? (
                        <View style={[styles.actionRow, rtl && styles.rowReverse]}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityState={{
                              disabled: appointmentActionBusy || !rescheduleSlotId,
                            }}
                            disabled={appointmentActionBusy || !rescheduleSlotId}
                            onPress={() => void confirmSelectedReschedule()}
                            testID="visit-confirm-reschedule"
                            style={[styles.actionButton, styles.primaryButton]}
                          >
                            <Text style={styles.primaryButtonText}>
                              {t('visit.rescheduleConfirmButton')}
                            </Text>
                          </Pressable>
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => setConfirmingReschedule(false)}
                            testID="visit-keep-reschedule"
                            style={[styles.actionButton, styles.secondaryButton]}
                          >
                            <Text style={styles.secondaryButtonText}>
                              {t('visit.keepAppointmentButton')}
                            </Text>
                          </Pressable>
                        </View>
                      ) : availableSlots.length > 0 ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => setConfirmingReschedule(true)}
                          testID="visit-review-reschedule"
                          style={[styles.actionButton, styles.primaryButton]}
                        >
                          <Text style={styles.primaryButtonText}>
                            {t('visit.rescheduleConfirmButton')}
                          </Text>
                        </Pressable>
                      ) : null}
                    </>
                  ) : null}
                </View>
              ) : null}

              <View style={styles.divider} />

              {loadingDetails && !shownDetails ? (
                <ActivityIndicator testID="visit-details-loading" />
              ) : shownDetails ? (
                <>
                  <VisitSteps
                    journey={shownDetails.journey}
                    hasTests={shownDetails.hasTests}
                    peopleAhead={shownDetails.peopleAhead}
                    estimatedWaitMinutes={shownDetails.estimatedWaitMinutes}
                  />
                  {shownDetails.journey.stage === 'DONE' ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('visit.seeResultsButton')}
                      testID="visit-see-results"
                      onPress={() => router.push('/(tabs)/results')}
                      style={styles.primaryButton}
                    >
                      <Text style={styles.primaryButtonText}>{t('visit.seeResultsButton')}</Text>
                    </Pressable>
                  ) : null}
                  {isActive ? (
                    <Text style={[styles.hint, rtl && styles.textRtl]}>
                      {t('visit.autoRefreshHint')}
                    </Text>
                  ) : null}
                </>
              ) : null}
            </View>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    paddingHorizontal: 16,
    paddingBottom: 24,
    backgroundColor: '#F4F7FB',
  },
  textRtl: {
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  errorBox: {
    backgroundColor: '#FDECEC',
    borderColor: '#F5B5B5',
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
  },
  errorText: {
    color: '#B42318',
    fontSize: 14,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 16,
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 1,
  },
  emptyText: {
    fontSize: 15,
    color: '#475569',
    marginBottom: 12,
  },
  visitDoctor: {
    fontSize: 18,
    fontWeight: '700',
    color: '#0F172A',
  },
  visitMeta: {
    fontSize: 14,
    color: '#475569',
    marginTop: 2,
  },
  divider: {
    height: 1,
    backgroundColor: '#E2E8F0',
    marginVertical: 14,
  },
  primaryButton: {
    backgroundColor: '#0B5CAB',
    borderRadius: 10,
    minHeight: 48,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 4,
  },
  primaryButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  hint: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 4,
  },
  appointmentActions: {
    gap: 10,
    marginTop: 12,
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  rowReverse: {
    flexDirection: 'row-reverse',
  },
  actionButton: {
    flexGrow: 1,
    flexBasis: 140,
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  cancelButton: {
    backgroundColor: '#B42318',
  },
  cancelButtonText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryButton: {
    borderWidth: 1,
    borderColor: '#0B5CAB',
    backgroundColor: '#FFFFFF',
  },
  secondaryButtonText: {
    color: '#0B5CAB',
    fontSize: 14,
    fontWeight: '700',
  },
  confirmText: {
    fontSize: 14,
    color: '#334155',
  },
});
