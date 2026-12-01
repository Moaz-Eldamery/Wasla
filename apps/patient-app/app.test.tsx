import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { File } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import ForgotPasswordScreen from './app/(auth)/forgot-password';
import LoginScreen from './app/(auth)/login';
import SignUpScreen from './app/(auth)/sign-up';
import VerifyCodeScreen from './app/(auth)/verify-code';
import { Linking } from 'react-native';
import AssistantScreen from './app/(tabs)/assistant';
import BookScreen from './app/(tabs)/book';
import NotificationsScreen from './app/(tabs)/notifications';
import ProfileScreen from './app/(tabs)/profile';
import ResultsScreen from './app/(tabs)/results';
import TabsLayout from './app/(tabs)/_layout';
import VisitScreen from './app/(tabs)/visit';
import FollowUpsScreen from './app/(tabs)/follow-ups';
import DependentsScreen from './app/(tabs)/dependents';
import Index from './app/index';
import { VISIT_REFRESH_MS, getVisitSteps } from './components/VisitSteps';
import { Dropdown } from './components/Dropdown';
import { ScreenHeader } from './components/ScreenHeader';
import {
  clearSession,
  getSessionToken,
  setPendingVerification,
  setSession,
  type Appointment,
  type Department,
  type Doctor,
  type Journey,
  type PatientResult,
  type Slot,
  type VisitSummary,
} from './lib/api';
import ar from './translations/ar.json';
import en from './translations/en.json';
import { isRtlLanguage, setAppLanguage } from './translations/i18n';

const mockPush = jest.fn();
const mockPushAvailable = jest.fn(() => false);
const mockEnablePush = jest.fn<Promise<string>, [string]>(async () => 'enabled');
jest.mock('./lib/push', () => ({ isPushAvailable: () => mockPushAvailable(), enablePush: (lang: string) => mockEnablePush(lang), listenForPushOpen: async () => () => {} }));
const mockReplace = jest.fn();
let mockSearchParams: Record<string, string> = {};
// Switching back to a tab that is already open: the router fires "focus" again,
// after the screen's own effects. Tests bump this to simulate that.
let mockRefocus = 0;

// No test opens a real live connection (KAN-27). Tests push changes with liveSend().
const mockLiveHandlers = new Set<{ onChange(change: unknown): void; onReconnect(): void }>();
jest.mock('./lib/socket', () => ({
  connectLive: (handlers: { onChange(change: unknown): void; onReconnect(): void }) => {
    mockLiveHandlers.add(handlers);
    return () => mockLiveHandlers.delete(handlers);
  },
}));
function liveSend(change: unknown): void {
  for (const h of mockLiveHandlers) h.onChange(change);
}

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockSearchParams,
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
  }),
  Redirect: ({ href }: { href: string }) => {
    const { Text } = jest.requireActual('react-native');
    return <Text testID="redirect-target">{href}</Text>;
  },
  // Every rendered screen counts as focused in tests.
  useFocusEffect: (effect: () => void | (() => void)) => {
    const { useEffect } = jest.requireActual('react');
    const refocus = mockRefocus;
    useEffect(() => {
      if (refocus === 0) return effect();
      let cleanup: void | (() => void);
      const t = setTimeout(() => {
        cleanup = effect();
      }, 0);
      return () => {
        clearTimeout(t);
        if (cleanup) cleanup();
      };
    }, [effect, refocus]);
  },
  Stack: () => null,
  Tabs: Object.assign(
    ({ children }: { children?: import('react').ReactNode }) => {
      const { View } = jest.requireActual('react-native');
      const React = jest.requireActual('react');
      return React.createElement(View, null, children);
    },
    {
      Screen: ({
        name,
        options,
      }: {
        name: string;
        options?: { tabBarAccessibilityLabel?: string; tabBarBadge?: string | number };
      }) => {
        const { Text } = jest.requireActual('react-native');
        const React = jest.requireActual('react');
        return React.createElement(
          Text,
          {
            testID: `tab-${name}`,
            accessibilityLabel: options?.tabBarAccessibilityLabel,
          },
          options?.tabBarBadge == null ? '' : String(options.tabBarBadge),
        );
      },
    },
  ),
}));

jest.mock('react-native-safe-area-context', () => {
  const mock = jest.requireActual('react-native-safe-area-context/jest/mock');
  return mock.default ?? mock;
});

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));

/** A fetch response with a JSON body, the shape the app's API client reads. */
const jsonResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
});

const patientUser = {
  id: '11111111-1111-1111-1111-111111111111',
  type: 'PATIENT' as const,
  name: 'Salma Hassan',
  phone: '+201000000006',
  email: null,
  roles: [],
};

const clinic = {
  id: '22222222-2222-2222-2222-222222222222',
  departmentId: '33333333-3333-3333-3333-333333333333',
  name: { ar: 'عيادة الباطنة ١', en: 'Internal Medicine Clinic 1' },
  building: 'A',
  floor: '2',
  directions: { ar: 'المبنى أ، الدور الثاني', en: 'Building A, 2nd floor' },
};

const labClinic = {
  id: '88888888-8888-8888-8888-888888888888',
  departmentId: '99999999-9999-9999-9999-999999999999',
  name: { ar: 'المعمل الرئيسي', en: 'Main Laboratory' },
  building: 'B',
  floor: 'Ground',
  directions: { ar: 'المبنى ب، الدور الأرضي', en: 'Building B, ground floor' },
};

const department = (id: string, en: string, ar: string): Department => ({
  id,
  kind: 'CLINICAL',
  name: { ar, en },
  clinics: [clinic],
});

const doctorNamed = (id: string, name: string): Doctor => ({ id, name, clinics: [clinic] });

const slotAt = (id: string, doctorId: string, startsAt: string): Slot => ({
  id,
  doctorId,
  clinic,
  startsAt,
  endsAt: new Date(new Date(startsAt).getTime() + 15 * 60_000).toISOString(),
});

const appointmentWith = (
  id: string,
  status: Appointment['status'],
  startsAt: string,
  doctorName = 'Dr. Kareem Adel',
): Appointment => ({
  id,
  status,
  startsAt,
  endsAt: startsAt,
  bookedAt: '2026-11-01T10:00:00Z',
  patient: { id: patientUser.id, name: patientUser.name },
  doctor: { id: '44444444-4444-4444-4444-444444444444', name: doctorName },
  clinic,
});

const journeyAt = (
  appointmentId: string,
  stage: Journey['stage'],
  nextStepEn: string,
  location: Journey['location'] = clinic,
): Journey => ({
  appointmentId,
  stage,
  title: { ar: stage, en: stage },
  nextStep: { ar: `ع: ${nextStepEn}`, en: nextStepEn },
  location,
});

/**
 * Answers each request by its method and path, so screens that make several
 * calls at once don't depend on the order they go out in. Change `routes`
 * during a test to change what the server says next.
 */
const routeFetch = (routes: Record<string, unknown>) => {
  (globalThis.fetch as jest.Mock).mockImplementation(async (url: string, init?: { method?: string }) => {
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const key = `${init?.method ?? 'GET'} ${path}`;
    if (!(key in routes)) throw new Error(`Unexpected request: ${key}`);
    const body = routes[key];
    return typeof body === 'function' ? (body as () => unknown)() : jsonResponse(body);
  });
};

// Tests live outside app/: expo-router would treat any file in app/ as a screen.
describe('Patient app (KAN-14: sign up, log in and book)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    mockPush.mockClear();
    mockReplace.mockClear();
    mockSearchParams = {};
    clearSession();
    setPendingVerification(null, null);
    await setAppLanguage('en');
    globalThis.fetch = jest.fn();
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
  });

  describe('KAN-61 push opt-in', () => {
    beforeEach(() => { setSession('push-session', patientUser); mockPushAvailable.mockReturnValue(true); mockEnablePush.mockReset().mockResolvedValue('enabled'); });
    afterEach(() => mockPushAvailable.mockReturnValue(false));
    it('allows opt-in and opt-out while keeping the inbox usable', async () => {
      routeFetch({ 'GET /auth/me/push-device': { enabled: false }, 'DELETE /auth/me/push-device': { enabled: false }, 'GET /me/notifications': { items: [], nextCursor: null, unreadCount: 0 } });
      await render(<NotificationsScreen />);
      await fireEvent.press(await screen.findByText(en.push.enable));
      expect(await screen.findByText(en.push.disable)).toBeTruthy(); expect(mockEnablePush).toHaveBeenCalledWith('en');
      await fireEvent.press(screen.getByText(en.push.disable));
      expect(await screen.findByText(en.push.enable)).toBeTruthy(); expect(screen.getByText('You have no notifications yet.')).toBeTruthy();
    });
    it('explains denied permission and permits retry', async () => {
      mockEnablePush.mockResolvedValueOnce('permission').mockResolvedValueOnce('enabled');
      routeFetch({ 'GET /auth/me/push-device': { enabled: false }, 'GET /me/notifications': { items: [], nextCursor: null, unreadCount: 0 } });
      await render(<NotificationsScreen />);
      await fireEvent.press(await screen.findByText(en.push.enable)); expect(await screen.findByText(en.push.permission)).toBeTruthy();
      await fireEvent.press(screen.getByText(en.push.enable)); expect(await screen.findByText(en.push.disable)).toBeTruthy();
    });
  });

  describe('KAN-38 notifications inbox', () => {
    const item = {
      id: '10000000-0000-4000-8000-000000000001', kind: 'BOOKING_CONFIRMED',
      title: { en: 'Appointment confirmed', ar: 'تم تأكيد الموعد' },
      body: { en: 'Your appointment is saved.', ar: 'تم حفظ موعدك.' },
      appointmentId: '20000000-0000-4000-8000-000000000001', testId: null,
      createdAt: '2026-12-01T07:00:00Z', readAt: null,
    };
    beforeEach(() => setSession('inbox-test-token', patientUser));

    it('loads the authenticated saved inbox, marks an item read, and opens My Visit', async () => {
      routeFetch({
        'GET /me/notifications': { items: [item], nextCursor: null, unreadCount: 1 },
        [`POST /notifications/${item.id}/read`]: { ...item, readAt: '2026-12-01T07:01:00Z' },
      });
      await render(<NotificationsScreen />);
      expect(await screen.findByText('Your appointment is saved.')).toBeTruthy();
      expect(screen.getByText('1 unread notification')).toBeTruthy();
      expect(globalThis.fetch).toHaveBeenCalledWith(expect.stringContaining('/me/notifications'), expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer inbox-test-token' }) }));
      await fireEvent.press(screen.getByRole('button', { name: 'Mark as read: Appointment confirmed' }));
      expect(await screen.findByText('Read')).toBeTruthy();
      expect(screen.getByText('No unread notifications')).toBeTruthy();
      await fireEvent.press(screen.getByText('Open My Visit'));
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/(tabs)/visit',
        params: { appointmentId: item.appointmentId },
      });
    });
    it('shows empty history and updates it live without opening other patients data', async () => {
      const routes = { 'GET /me/notifications': { items: [] as typeof item[], nextCursor: null, unreadCount: 0 } };
      routeFetch(routes);
      const rendered = await render(<NotificationsScreen />);
      expect(await screen.findByText('You have no notifications yet.')).toBeTruthy();
      routes['GET /me/notifications'] = { items: [item], nextCursor: null, unreadCount: 1 };
      await act(async () => liveSend({ type: 'notifications.changed' }));
      expect(await screen.findByText('Your appointment is saved.')).toBeTruthy();
      await rendered.unmount();
      expect(mockLiveHandlers.size).toBe(0);
    });
    it('loads older pages without duplicating existing items', async () => {
      const older = { ...item, id: '10000000-0000-4000-8000-000000000002', body: { en: 'Older message', ar: 'رسالة أقدم' } };
      routeFetch({
        'GET /me/notifications': { items: [item], nextCursor: item.id, unreadCount: 2 },
        [`GET /me/notifications?cursor=${item.id}`]: { items: [older], nextCursor: null, unreadCount: 2 },
      });
      await render(<NotificationsScreen />);
      await fireEvent.press(await screen.findByText('Load older notifications'));
      expect(await screen.findByText('Older message')).toBeTruthy();
      expect(screen.getAllByText('Your appointment is saved.')).toHaveLength(1);
      expect(screen.queryByText('Load older notifications')).toBeNull();
    });
    it('retains the unread item on a failed mark-read and allows retry', async () => {
      const routes: Record<string, unknown> = {
        'GET /me/notifications': { items: [item], nextCursor: null, unreadCount: 1 },
        [`POST /notifications/${item.id}/read`]: () => jsonResponse({ error: { code: 'INTERNAL', message: 'Synthetic failure' } }, 500),
      };
      routeFetch(routes); await render(<NotificationsScreen />);
      await fireEvent.press(await screen.findByRole('button', { name: 'Mark as read: Appointment confirmed' }));
      expect(await screen.findByText(en.errors.INTERNAL)).toBeTruthy();
      expect(screen.getByText('Unread')).toBeTruthy();
      routes[`POST /notifications/${item.id}/read`] = { ...item, readAt: '2026-12-01T07:01:00Z' };
      await fireEvent.press(screen.getByRole('button', { name: 'Mark as read: Appointment confirmed' }));
      expect(await screen.findByText('Read')).toBeTruthy();
    });
    it('discards an old pagination response after a live refresh', async () => {
      let resolveOlder!: (value: unknown) => void;
      const slow = new Promise((resolve) => { resolveOlder = resolve; });
      const routes: Record<string, unknown> = {
        'GET /me/notifications': { items: [item], nextCursor: item.id, unreadCount: 1 },
        [`GET /me/notifications?cursor=${item.id}`]: () => slow,
      };
      routeFetch(routes); await render(<NotificationsScreen />);
      await fireEvent.press(await screen.findByText('Load older notifications'));
      routes['GET /me/notifications'] = { items: [], nextCursor: null, unreadCount: 0 };
      await act(async () => liveSend({ type: 'notifications.changed' }));
      expect(await screen.findByText('You have no notifications yet.')).toBeTruthy();
      await act(async () => resolveOlder(jsonResponse({ items: [item], nextCursor: null, unreadCount: 1 })));
      expect(screen.queryByText('Your appointment is saved.')).toBeNull();
    });
    it('renders Arabic saved messages and sends result notifications to Results', async () => {
      await setAppLanguage('ar');
      routeFetch({ 'GET /me/notifications': { items: [{ ...item, kind: 'RESULT_READY', testId: 'test-1', readAt: '2026-12-01T07:01:00Z' }], nextCursor: null, unreadCount: 0 } });
      await render(<NotificationsScreen />);
      expect(await screen.findByText('تم حفظ موعدك.')).toBeTruthy();
      await fireEvent.press(screen.getByLabelText(/تم تأكيد الموعد/));
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/(tabs)/results',
        params: { testId: 'test-1' },
      });
    });
    it('expires the local session when the inbox request is unauthorized', async () => {
      routeFetch({ 'GET /me/notifications': () => jsonResponse({ error: { code: 'UNAUTHENTICATED', message: 'Expired' } }, 401) });
      await render(<NotificationsScreen />);
      await screen.findByText(en.errors.UNAUTHENTICATED);
      expect(getSessionToken()).toBeNull();
    });
  });

  describe('KAN-40 patient follow-ups', () => {
    const follow = {
      id: 'f0000000-0000-4000-8000-000000000001', appointmentId: 'a0000000-0000-4000-8000-000000000001',
      patient: { id: patientUser.id, name: patientUser.name }, doctor: { id: 'd0000000-0000-4000-8000-000000000001', name: 'Dr. Synthetic Follow-up' },
      dueOn: '2026-12-15', note: 'Bring your synthetic visit record', createdAt: '2026-12-01T10:00:00Z', bookedAppointment: null, bookingDepartmentId: clinic.departmentId,
    };
    beforeEach(() => setSession('follow-up-token', patientUser));
    it('shows the doctor note and due day, and hands the same doctor to booking', async () => {
      routeFetch({ 'GET /me/follow-ups': [follow] });
      await render(<FollowUpsScreen />);
      expect(await screen.findByText(follow.note)).toBeTruthy();
      expect(screen.getByText('Requested return date: 15 Dec 2026')).toBeTruthy();
      await fireEvent.press(screen.getByRole('button', { name: `Book with ${follow.doctor.name}` }));
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/(tabs)/book', params: { followUpDoctorId: follow.doctor.id, followUpDepartmentId: follow.bookingDepartmentId } });
      expect(globalThis.fetch).toHaveBeenCalledWith(expect.stringContaining('/me/follow-ups'), expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer follow-up-token' }) }));
    });
    it('retains an unavailable request without offering to book a different doctor', async () => {
      routeFetch({ 'GET /me/follow-ups': [{ ...follow, bookingDepartmentId: null }] });
      await render(<FollowUpsScreen />);
      expect(await screen.findByText(follow.note)).toBeTruthy();
      const button = screen.getByRole('button', { name: `Book with ${follow.doctor.name}` });
      expect(button.props.accessibilityState.disabled).toBe(true);
      await fireEvent.press(button);
      expect(mockPush).not.toHaveBeenCalled();
    });
    it('updates the pending list after a booking event and disconnects when closed', async () => {
      const routes = { 'GET /me/follow-ups': [follow] };
      routeFetch(routes); const rendered = await render(<FollowUpsScreen />);
      await screen.findByText(follow.note);
      routes['GET /me/follow-ups'] = [];
      await act(async () => liveSend({ type: 'appointment.changed', appointmentId: follow.appointmentId }));
      expect(await screen.findByText('You have no pending follow-ups.')).toBeTruthy();
      await rendered.unmount(); expect(mockLiveHandlers.size).toBe(0);
    });
    it('ignores a slow older answer after a newer live refresh', async () => {
      let finish!: (value: unknown) => void;
      const slow = new Promise((resolve) => { finish = resolve; });
      const routes: Record<string, unknown> = { 'GET /me/follow-ups': () => slow };
      routeFetch(routes); await render(<FollowUpsScreen />);
      routes['GET /me/follow-ups'] = [];
      await act(async () => liveSend({ type: 'appointment.changed' }));
      await screen.findByText('You have no pending follow-ups.');
      await act(async () => finish(jsonResponse([follow])));
      expect(screen.queryByText(follow.note)).toBeNull();
    });
    it('handles a failed load with retry and renders the Arabic interface', async () => {
      await setAppLanguage('ar');
      const routes: Record<string, unknown> = { 'GET /me/follow-ups': () => jsonResponse({ error: { code: 'INTERNAL', message: 'Synthetic failure' } }, 500) };
      routeFetch(routes); await render(<FollowUpsScreen />);
      await screen.findByText(ar.errors.INTERNAL);
      routes['GET /me/follow-ups'] = [{ ...follow, note: 'ملاحظة تجريبية للمريض' }];
      await fireEvent.press(screen.getByText('حاول مجددًا'));
      expect(await screen.findByText('ملاحظة تجريبية للمريض')).toBeTruthy();
      expect(screen.getByText('المتابعات')).toBeTruthy();
    });
    it('opens follow-ups from booking without adding another visible tab', async () => {
      routeFetch({ 'GET /departments?kind=CLINICAL': [] });
      await render(<BookScreen />);
      await fireEvent.press(screen.getByText('Follow-ups'));
      expect(mockPush).toHaveBeenCalledWith('/(tabs)/follow-ups');
    });
    it('preselects the requested doctor among multiple options and books only that doctors slot', async () => {
      const dept = department(clinic.departmentId, 'Synthetic Department', 'قسم تجريبي');
      const selected = doctorNamed(follow.doctor.id, follow.doctor.name);
      const other = doctorNamed('d0000000-0000-4000-8000-000000000002', 'Other Synthetic Doctor');
      const free = slotAt('s-follow-up', selected.id, '2026-12-14T09:00:00Z');
      mockSearchParams = { followUpDoctorId: selected.id, followUpDepartmentId: dept.id };
      routeFetch({
        'GET /departments?kind=CLINICAL': [dept], [`GET /departments/${dept.id}/doctors`]: [other, selected],
        [`GET /doctors/${selected.id}/slots`]: [free], 'POST /appointments': appointmentWith('booked-follow-up', 'BOOKED', free.startsAt),
      });
      await render(<BookScreen />);
      await waitFor(() => expect(screen.getByTestId('book-button').props.accessibilityState.disabled).toBe(false));
      await fireEvent.press(screen.getByTestId('book-button'));
      await screen.findByTestId('booking-success');
      expect(globalThis.fetch).toHaveBeenCalledWith(expect.stringMatching(/\/appointments$/), expect.objectContaining({ method: 'POST', body: JSON.stringify({ slotId: free.id }) }));
      expect((globalThis.fetch as jest.Mock).mock.calls.some(([url]) => String(url).includes(`/doctors/${other.id}/slots`))).toBe(false);
    });
    it('never silently chooses another doctor when the follow-up doctor disappeared', async () => {
      const dept = department(clinic.departmentId, 'Synthetic Department', 'قسم تجريبي');
      const other = doctorNamed('d0000000-0000-4000-8000-000000000002', 'Other Synthetic Doctor');
      mockSearchParams = { followUpDoctorId: follow.doctor.id, followUpDepartmentId: dept.id };
      routeFetch({ 'GET /departments?kind=CLINICAL': [dept], [`GET /departments/${dept.id}/doctors`]: [other] });
      await render(<BookScreen />);
      expect(await screen.findByText(en.followUps.unavailable)).toBeTruthy();
      expect(screen.getByTestId('book-button').props.accessibilityState.disabled).toBe(true);
      expect((globalThis.fetch as jest.Mock).mock.calls.some(([url]) => String(url).includes('/slots'))).toBe(false);
    });
    it('clears a mounted booking tabs old selections when a new handoff targets an unavailable department', async () => {
      const dept = department(clinic.departmentId, 'Synthetic Department', 'قسم تجريبي');
      const doctor = doctorNamed(follow.doctor.id, follow.doctor.name);
      const free = slotAt('s-before-handoff', doctor.id, '2026-12-14T09:00:00Z');
      routeFetch({ 'GET /departments?kind=CLINICAL': [dept], [`GET /departments/${dept.id}/doctors`]: [doctor], [`GET /doctors/${doctor.id}/slots`]: [free] });
      const rendered = await render(<BookScreen />);
      await waitFor(() => expect(screen.getByTestId('book-button').props.accessibilityState.disabled).toBe(false));
      mockSearchParams = { followUpDoctorId: 'missing-doctor', followUpDepartmentId: 'missing-department' };
      await rendered.rerender(<BookScreen />);
      await screen.findByText(en.followUps.unavailable);
      expect(screen.getByTestId('book-button').props.accessibilityState.disabled).toBe(true);
    });
  });

  describe('KAN-53 managed dependents', () => {
    const a = { id: 'c0000000-0000-4000-8000-000000000001', name: 'Synthetic Child A', relationship: 'Child', createdAt: '2026-12-01T10:00:00Z' };
    const b = { ...a, id: 'c0000000-0000-4000-8000-000000000002', name: 'Synthetic Relative B', relationship: 'Relative' };
    const visit = { ...appointmentWith('dependent-visit', 'BOOKED', '2026-12-14T09:00:00Z'), patient: { id: a.id, name: a.name }, cancelReason: null };
    beforeEach(() => setSession('caregiver-token', patientUser));
    it('creates a named profile without login identifiers and opens its appointments', async () => {
      routeFetch({ 'GET /auth/me/dependents': [], 'POST /auth/me/dependents': a, [`GET /dependents/${a.id}/appointments`]: [] });
      await render(<DependentsScreen />);
      await screen.findByText('No dependent profiles yet.');
      await fireEvent.changeText(screen.getByLabelText('Dependent name'), a.name);
      await fireEvent.changeText(screen.getByLabelText('Relationship'), a.relationship);
      await fireEvent.press(screen.getByText('Create profile'));
      expect(await screen.findByText(`Appointments for ${a.name}`)).toBeTruthy();
      expect(globalThis.fetch).toHaveBeenCalledWith(expect.stringMatching(/\/auth\/me\/dependents$/), expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: a.name, relationship: a.relationship }) }));
    });
    it('keeps a failed profile form available for retry, with Arabic labels', async () => {
      await setAppLanguage('ar');
      routeFetch({ 'GET /auth/me/dependents': [], 'POST /auth/me/dependents': () => jsonResponse({ error: { code: 'INTERNAL', message: 'Synthetic outage' } }, 500) });
      await render(<DependentsScreen />);
      await fireEvent.changeText(screen.getByLabelText('اسم التابع'), a.name);
      await fireEvent.changeText(screen.getByLabelText('صلة القرابة'), a.relationship);
      await fireEvent.press(screen.getByText('إنشاء الملف'));
      await screen.findByText(ar.errors.INTERNAL);
      expect(screen.getByLabelText('اسم التابع').props.value).toBe(a.name);
    });
    it('ignores an earlier profile response after selecting a different dependent', async () => {
      let finish!: (value: unknown) => void;
      const pending = new Promise((resolve) => { finish = resolve; });
      routeFetch({ 'GET /auth/me/dependents': [a, b], [`GET /dependents/${a.id}/appointments`]: () => pending, [`GET /dependents/${b.id}/appointments`]: [{ ...visit, patient: { id: b.id, name: b.name }, doctor: { id: 'doctor-b', name: 'Doctor B only' } }] });
      await render(<DependentsScreen />);
      await fireEvent.press(await screen.findByTestId('dependent-picker'));
      await fireEvent.press(screen.getByTestId(`dependent-picker-option-${b.id}`));
      await screen.findByText('Doctor B only');
      await act(async () => finish(jsonResponse([{ ...visit, doctor: { id: 'doctor-a', name: 'Doctor A stale' } }])));
      expect(screen.queryByText('Doctor A stale')).toBeNull();
      expect(screen.getByText(`Appointments for ${b.name}`)).toBeTruthy();
    });
    it('cancels and opens rescheduling only for the selected dependent', async () => {
      const routes: Record<string, unknown> = { 'GET /auth/me/dependents': [a], [`GET /dependents/${a.id}/appointments`]: [visit], [`POST /dependents/${a.id}/appointments/${visit.id}/cancel`]: { ...visit, status: 'CANCELLED' } };
      routeFetch(routes); await render(<DependentsScreen />);
      await fireEvent.press(await screen.findByText('Reschedule appointment'));
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/(tabs)/book', params: { dependentId: a.id, changeAppointmentId: visit.id } });
      routes[`GET /dependents/${a.id}/appointments`] = [{ ...visit, status: 'CANCELLED' }];
      await fireEvent.press(screen.getByText('Cancel appointment'));
      await waitFor(() => expect(screen.queryByText('Cancel appointment')).toBeNull());
    });
    const catalog = () => {
      const d = department(clinic.departmentId, 'Synthetic Department', 'تجريبي');
      const doctor = doctorNamed('d-child', 'Synthetic Doctor'); const free = slotAt('s-child', doctor.id, '2026-12-14T09:00:00Z');
      return { d, doctor, free, routes: { 'GET /auth/me/dependents': [a], 'GET /departments?kind=CLINICAL': [d], [`GET /departments/${d.id}/doctors`]: [doctor], [`GET /doctors/${doctor.id}/slots`]: [free] } };
    };
    it('books for the dependent and links success back to dependent appointments', async () => {
      const f = catalog(); mockSearchParams = { dependentId: a.id };
      routeFetch({ ...f.routes, [`POST /dependents/${a.id}/appointments`]: visit });
      await render(<BookScreen />);
      await screen.findByText(`Booking for ${a.name}`);
      await waitFor(() => expect(screen.getByTestId('book-button').props.accessibilityState.disabled).toBe(false));
      await fireEvent.press(screen.getByTestId('book-button'));
      await fireEvent.press(await screen.findByText('View dependent appointments'));
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/(tabs)/dependents', params: { dependentId: a.id } });
      expect((globalThis.fetch as jest.Mock).mock.calls.some(([url, init]) => String(url).endsWith('/appointments') && !String(url).includes('/dependents/') && init?.method === 'POST')).toBe(false);
    });
    it('moves an existing appointment instead of creating a new one during rescheduling', async () => {
      const f = catalog(); mockSearchParams = { dependentId: a.id, changeAppointmentId: visit.id };
      routeFetch({ ...f.routes, [`POST /dependents/${a.id}/appointments/${visit.id}/reschedule`]: visit });
      await render(<BookScreen />);
      await waitFor(() => expect(screen.getByTestId('book-button').props.accessibilityState.disabled).toBe(false));
      await fireEvent.press(screen.getByTestId('book-button'));
      expect(await screen.findByText('Appointment rescheduled.')).toBeTruthy();
      expect(globalThis.fetch).toHaveBeenCalledWith(expect.stringContaining(`/${visit.id}/reschedule`), expect.objectContaining({ method: 'POST', body: JSON.stringify({ slotId: f.free.id }) }));
    });
    it('never falls back to booking for self when the dependent target is unknown', async () => {
      mockSearchParams = { dependentId: 'missing-dependent' };
      routeFetch({ 'GET /auth/me/dependents': [a] }); await render(<BookScreen />);
      await screen.findByText(en.errors.NOT_FOUND);
      expect(screen.getByTestId('book-button').props.accessibilityState.disabled).toBe(true);
      expect((globalThis.fetch as jest.Mock).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    });
  });

  it('keeps identical translation keys in English and Arabic', () => {
    const collectKeys = (obj: Record<string, unknown>, prefix = ''): string[] =>
      Object.entries(obj).flatMap(([k, v]) => {
        const key = prefix ? `${prefix}.${k}` : k;
        return v && typeof v === 'object' && !Array.isArray(v)
          ? collectKeys(v as Record<string, unknown>, key)
          : [key];
      });

    expect(collectKeys(ar).sort()).toEqual(collectKeys(en).sort());
  });

  it('redirects Index to login when logged out and to book when logged in', async () => {
    const first = await render(<Index />);
    expect((await screen.findByTestId('redirect-target')).props.children).toBe('/(auth)/login');
    await first.unmount();

    setSession('session-token-1', {
      id: '11111111-1111-1111-1111-111111111111',
      type: 'PATIENT',
      name: 'Salma Hassan',
      phone: '+201000000006',
      email: null,
      roles: [],
    });

    await render(<Index />);
    expect((await screen.findByTestId('redirect-target')).props.children).toBe('/(tabs)/book');
  });

  it(
    'signs up a patient, displays the simulated SMS code, and verifies the phone',
    async () => {
    (globalThis.fetch as jest.Mock)
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        text: async () =>
          JSON.stringify({
            expiresAt: '2026-11-06T09:00:00Z',
            simulatedCode: '654321',
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 204,
        text: async () => '',
      });

    const signUp = await render(<SignUpScreen />);
    const nameInput = await screen.findByPlaceholderText('Enter your full name');
    await fireEvent.changeText(nameInput, 'Salma Hassan');
    await fireEvent.changeText(
      await screen.findByPlaceholderText('+201000000006'),
      '+201012345678',
    );
    await fireEvent.changeText(
      await screen.findByPlaceholderText('At least 8 characters'),
      'password123',
    );
    await fireEvent.press(await screen.findByText('Sign up'));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/(auth)/verify-code');
    });
    await signUp.unmount();

    await render(<VerifyCodeScreen />);
    expect(await screen.findByText('Simulated SMS code: 654321')).toBeTruthy();
    expect((await screen.findByPlaceholderText('123456')).props.value).toBe('654321');

    await fireEvent.press(await screen.findByText('Verify Phone'));
    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith('/(auth)/login');
    });
    },
    15_000,
  );

  it('logs in a patient and stores the session token', async () => {
    (globalThis.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          token: 'live-token-abc',
          expiresAt: '2026-11-13T09:00:00Z',
          user: {
            id: '11111111-1111-1111-1111-111111111111',
            type: 'PATIENT',
            name: 'Salma Hassan',
            phone: '+201000000006',
            email: null,
            roles: [],
          },
        }),
    });

    await render(<LoginScreen />);
    await fireEvent.changeText(
      await screen.findByPlaceholderText('+201000000006'),
      '+201000000006',
    );
    await fireEvent.changeText(
      await screen.findByPlaceholderText('At least 8 characters'),
      'demo-password',
    );
    await fireEvent.press((await screen.findAllByText('Log in'))[0]);

    await waitFor(() => {
      expect(getSessionToken()).toBe('live-token-abc');
      expect(mockReplace).toHaveBeenCalledWith('/(tabs)/book');
    });
  });

  it('labels login fields for assistive technology and announces validation errors', async () => {
    await render(<LoginScreen />);

    expect(screen.getByTestId('login-phone-input').props.accessibilityLabel).toBe('Mobile Number');
    expect(screen.getByTestId('login-password-input').props.accessibilityLabel).toBe('Password');

    await fireEvent.press(screen.getByTestId('login-submit-button'));
    expect((await screen.findByTestId('login-error')).props.accessibilityRole).toBe('alert');
  });

  it('updates the patient profile through the authenticated profile API', async () => {
    setSession('profile-session-token');
    const profile = {
      id: patientUser.id,
      name: patientUser.name,
      phone: patientUser.phone,
      emergencyContact: null,
    };
    const updatedProfile = {
      ...profile,
      name: 'Salma Hassan Updated',
      emergencyContact: { name: 'Hana Hassan', phone: '+201000000007' },
    };
    routeFetch({
      'GET /auth/me/profile': profile,
      'PUT /auth/me/profile': updatedProfile,
    });

    await render(<ProfileScreen />);

    expect((await screen.findByTestId('profile-name')).props.value).toBe('Salma Hassan');
    expect(screen.getByTestId('profile-phone').props.children).toBe('+201000000006');
    await fireEvent.changeText(screen.getByTestId('profile-name'), 'Salma Hassan Updated');
    await fireEvent.changeText(screen.getByTestId('profile-emergency-name'), 'Hana Hassan');
    await fireEvent.press(screen.getByTestId('profile-save'));
    expect(await screen.findByText(en.errors.VALIDATION_FAILED)).toBeTruthy();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    await fireEvent.changeText(
      screen.getByTestId('profile-emergency-phone'),
      '+201000000007',
    );
    await fireEvent.press(screen.getByTestId('profile-save'));

    expect(await screen.findByText('Profile updated.')).toBeTruthy();
    const updateCall = (globalThis.fetch as jest.Mock).mock.calls[1];
    expect(updateCall[0]).toMatch(/\/auth\/me\/profile$/);
    expect(JSON.parse(updateCall[1].body)).toEqual({
      name: 'Salma Hassan Updated',
      emergencyContact: { name: 'Hana Hassan', phone: '+201000000007' },
    });
  });

  it('changes the patient phone only after confirming the code for the requested number', async () => {
    setSession('phone-change-session-token');
    const profile = {
      id: patientUser.id,
      name: patientUser.name,
      phone: patientUser.phone,
      emergencyContact: null,
    };
    routeFetch({
      'GET /auth/me/profile': profile,
      'POST /auth/me/phone-change/request': {
        expiresAt: '2026-12-01T08:00:00Z',
        simulatedCode: '234567',
      },
      'POST /auth/me/phone-change/confirm': {
        ...profile,
        phone: '+201000000007',
      },
    });

    await render(<ProfileScreen />);
    await fireEvent.changeText(screen.getByLabelText('New mobile number'), '+201000000007');
    await fireEvent.press(screen.getByTestId('profile-send-phone-code'));
    expect(await screen.findByText('Simulated SMS code: 234567')).toBeTruthy();
    expect(screen.getByTestId('profile-phone').props.children).toBe(patientUser.phone);

    await fireEvent.changeText(screen.getByLabelText('6-Digit Verification Code'), '234567');
    await fireEvent.press(screen.getByTestId('profile-verify-phone-code'));
    await waitFor(() =>
      expect(screen.getByTestId('profile-phone').props.children).toBe('+201000000007'),
    );

    const calls = (globalThis.fetch as jest.Mock).mock.calls;
    expect(JSON.parse(calls[1][1].body)).toEqual({ phone: '+201000000007' });
    expect(JSON.parse(calls[2][1].body)).toEqual({
      phone: '+201000000007',
      code: '234567',
    });
  });

  it('requests and confirms password recovery using the simulated reset code', async () => {
    routeFetch({
      'POST /auth/password-reset/request': {
        expiresAt: '2026-12-01T08:00:00Z',
        simulatedCode: '123456',
      },
      'POST /auth/password-reset/confirm': {},
    });
    await render(<ForgotPasswordScreen />);

    await fireEvent.changeText(screen.getByTestId('password-reset-phone'), patientUser.phone);
    await fireEvent.press(screen.getByTestId('password-reset-request'));

    expect(await screen.findByTestId('password-reset-notice')).toBeTruthy();
    expect(await screen.findByText('Simulated SMS code: 123456')).toBeTruthy();
    expect(screen.getByTestId('password-reset-code').props.value).toBe('');
    const [url, init] = (globalThis.fetch as jest.Mock).mock.calls[0];
    expect(url).toMatch(/\/auth\/password-reset\/request$/);
    expect(JSON.parse(init.body)).toEqual({ phone: patientUser.phone });
    await fireEvent.changeText(screen.getByTestId('password-reset-code'), '123456');
    await fireEvent.changeText(screen.getByTestId('password-reset-password'), 'a-new-password');
    await fireEvent.press(screen.getByTestId('password-reset-submit'));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/(auth)/login'));
    const [confirmUrl, confirmInit] = (globalThis.fetch as jest.Mock).mock.calls[1];
    expect(confirmUrl).toMatch(/\/auth\/password-reset\/confirm$/);
    expect(JSON.parse(confirmInit.body)).toEqual({
      phone: patientUser.phone,
      code: '123456',
      password: 'a-new-password',
    });
  });

  it('marks inbox notifications read and routes to their related visit or result', async () => {
    setSession('notifications-session-token', patientUser);
    const appointmentNotification = {
      id: 'notification-appointment',
      kind: 'BOOKING_CONFIRMED',
      title: { en: 'Appointment confirmed', ar: 'تم تأكيد الموعد' },
      body: { en: 'Your appointment is saved.', ar: 'تم حفظ موعدك.' },
      appointmentId: 'appointment-1',
      testId: null,
      createdAt: '2026-11-06T10:00:00Z',
      readAt: null,
    };
    const resultNotification = {
      id: 'notification-result',
      kind: 'RESULT_READY',
      title: { en: 'Result ready', ar: 'نتيجة التحليل جاهزة' },
      body: { en: 'A result is available.', ar: 'تتوفر نتيجة.' },
      appointmentId: 'appointment-2',
      testId: 'test-2',
      createdAt: '2026-11-07T10:00:00Z',
      readAt: null,
    };
    routeFetch({
      'GET /me/notifications': { items: [resultNotification, appointmentNotification], nextCursor: null, unreadCount: 2 },
      'POST /notifications/notification-appointment/read': {
        ...appointmentNotification,
        readAt: '2026-11-08T10:00:00Z',
      },
      'POST /notifications/notification-result/read': {
        ...resultNotification,
        readAt: '2026-11-08T10:00:00Z',
      },
    });

    await render(<NotificationsScreen />);
    const appointmentButton = await screen.findByRole('button', {
      name: /^Appointment confirmed,/,
    });
    await fireEvent.press(appointmentButton);
    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/(tabs)/visit',
        params: { appointmentId: 'appointment-1' },
      }),
    );
    await fireEvent.press(await screen.findByRole('button', { name: /^Result ready,/ }));
    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/(tabs)/results',
        params: { testId: 'test-2' },
      }),
    );
  });

  it('updates the accessible unread badge when a notification arrives live', async () => {
    setSession('notifications-session-token', patientUser);
    let unread = 2;
    routeFetch({
      'GET /me/notifications': () => jsonResponse({ items: [], nextCursor: null, unreadCount: unread }),
    });

    await render(<TabsLayout />);
    await waitFor(() => expect(screen.getByTestId('tab-notifications').props.children).toBe('2'));
    expect(screen.getByTestId('tab-notifications').props.accessibilityLabel).toBe(
      'Inbox, 2 unread',
    );

    unread = 0;
    await act(async () => {
      liveSend({ type: 'notifications.changed' });
    });
    await waitFor(() => expect(screen.getByTestId('tab-notifications').props.children).toBe(''));
    expect(screen.getByTestId('tab-notifications').props.accessibilityLabel).toBe(
      'Inbox, 0 unread',
    );
  });

  it('provides an accessible route from the shared header to the profile', async () => {
    await render(<ScreenHeader title="My Visit" />);

    const profileButton = screen.getByTestId('profile-link-button');
    expect(profileButton.props.accessibilityRole).toBe('button');
    expect(profileButton.props.accessibilityHint).toBe('View your account details');
    await fireEvent.press(profileButton);
    expect(mockPush).toHaveBeenCalledWith('/(tabs)/profile');
  });

  it('exposes dropdown selection state and keeps long option text available', async () => {
    await render(
      <Dropdown
        label="Choose a clinic"
        placeholder="Choose a clinic"
        options={[
          {
            value: 'clinic',
            label: 'A deliberately long clinic name that must remain readable',
          },
        ]}
        value="clinic"
        onChange={jest.fn()}
        testID="accessible-dropdown"
      />,
    );

    const field = screen.getByTestId('accessible-dropdown');
    expect(field.props.accessibilityRole).toBe('button');
    expect(field.props.accessibilityLabel).toBe('Choose a clinic: A deliberately long clinic name that must remain readable');
    await fireEvent.press(field);

    const option = await screen.findByTestId('accessible-dropdown-option-clinic');
    expect(option.props.accessibilityState.selected).toBe(true);
    expect(screen.getByText('A deliberately long clinic name that must remain readable').props.numberOfLines).toBeUndefined();
  });

  describe('booking with dropdowns', () => {
    beforeEach(() => {
      setSession('live-token-abc', patientUser);
    });

    it('picks the only department, doctor, day and time for the patient, books, and links to My Visit', async () => {
      const doctor = doctorNamed('44444444-4444-4444-4444-444444444444', 'Dr. Kareem Adel');
      const slot = slotAt('55555555-5555-5555-5555-555555555555', doctor.id, '2026-11-08T08:00:00Z');

      (globalThis.fetch as jest.Mock)
        .mockResolvedValueOnce(
          jsonResponse([department(clinic.departmentId, 'Internal Medicine', 'الباطنة')]),
        )
        .mockResolvedValueOnce(jsonResponse([doctor]))
        .mockResolvedValueOnce(jsonResponse([slot]))
        .mockResolvedValueOnce(jsonResponse(appointmentWith('66666666-6666-6666-6666-666666666666', 'BOOKED', slot.startsAt), 201))
        .mockResolvedValueOnce(jsonResponse([])) // free slots after booking
        .mockResolvedValueOnce({ ok: true, status: 204, text: async () => '' }); // logout

      await render(<BookScreen />);

      // One choice each: all four fields fill themselves in
      expect(await screen.findByText('Internal Medicine')).toBeTruthy();
      expect(await screen.findByText('Dr. Kareem Adel')).toBeTruthy();
      expect(await screen.findByText('Sun, Nov 8')).toBeTruthy();
      expect(await screen.findByTestId('selected-slot-info')).toBeTruthy();
      expect(screen.getByText('Hello, Salma Hassan')).toBeTruthy();

      await fireEvent.press(screen.getByTestId('book-button'));
      expect(await screen.findByText('Your appointment is booked.')).toBeTruthy();
      const [bookUrl, bookInit] = (globalThis.fetch as jest.Mock).mock.calls[3];
      expect(bookUrl).toMatch(/\/appointments$/);
      expect(JSON.parse(bookInit.body)).toEqual({ slotId: slot.id });

      // The doctor has no free times left
      expect(await screen.findByTestId('day-dropdown-empty')).toBeTruthy();

      await fireEvent.press(screen.getByTestId('booking-see-visit'));
      expect(mockPush).toHaveBeenCalledWith('/(tabs)/visit');

      // Arabic (RTL), then log out from the shared header
      await act(async () => {
        await setAppLanguage('ar');
      });
      expect(isRtlLanguage()).toBe(true);
      expect(await screen.findByText('الباطنة')).toBeTruthy();
      expect(screen.getByText('احجز زيارة')).toBeTruthy();

      await fireEvent.press(await screen.findByText('تسجيل الخروج'));
      await waitFor(() => {
        expect(getSessionToken()).toBeNull();
        expect(mockReplace).toHaveBeenCalledWith('/(auth)/login');
      });
    });

    it('chooses department, doctor, day and time from dropdowns, and resets the day once it is fully booked', async () => {
      const cardiology = department('33333333-0000-0000-0000-000000000002', 'Cardiology', 'القلب');
      const internal = department(clinic.departmentId, 'Internal Medicine', 'الباطنة');
      const kareem = doctorNamed('44444444-0000-0000-0000-000000000001', 'Dr. Kareem Adel');
      const mona = doctorNamed('44444444-0000-0000-0000-000000000002', 'Dr. Mona Fathy');
      // 10:00 Cairo on three different days, plus 10:30 on the second
      const day1 = slotAt('55555555-0000-0000-0000-000000000001', mona.id, '2026-11-08T08:00:00Z');
      const day2 = slotAt('55555555-0000-0000-0000-000000000002', mona.id, '2026-11-09T08:00:00Z');
      const day2b = slotAt('55555555-0000-0000-0000-000000000004', mona.id, '2026-11-09T08:30:00Z');
      const day3 = slotAt('55555555-0000-0000-0000-000000000003', mona.id, '2026-11-10T08:00:00Z');

      (globalThis.fetch as jest.Mock)
        .mockResolvedValueOnce(jsonResponse([cardiology, internal]))
        .mockResolvedValueOnce(jsonResponse([kareem, mona]))
        .mockResolvedValueOnce(jsonResponse([day1, day2, day2b, day3]))
        .mockResolvedValueOnce(jsonResponse({}, 201)) // book day 2, 10:30
        .mockResolvedValueOnce(jsonResponse([day1, day2, day3])); // free slots after booking

      await render(<BookScreen />);

      // Nothing below the department can be opened yet
      expect((await screen.findByTestId('doctor-dropdown')).props.accessibilityState.disabled).toBe(true);
      expect(screen.getByTestId('book-button').props.accessibilityState.disabled).toBe(true);

      await fireEvent.press(await screen.findByTestId('department-dropdown'));
      await fireEvent.press(screen.getByTestId(`department-dropdown-option-${internal.id}`));

      await fireEvent.press(await screen.findByTestId('doctor-dropdown'));
      await fireEvent.press(await screen.findByTestId(`doctor-dropdown-option-${mona.id}`));

      await fireEvent.press(await screen.findByTestId('day-dropdown'));
      await fireEvent.press(await screen.findByTestId('day-dropdown-option-2026-11-09'));

      // Only the chosen day's times are offered
      await fireEvent.press(screen.getByTestId('time-dropdown'));
      expect(screen.queryByTestId(`time-dropdown-option-${day1.id}`)).toBeNull();
      expect(screen.getByTestId(`time-dropdown-option-${day2.id}`)).toBeTruthy();
      await fireEvent.press(screen.getByTestId(`time-dropdown-option-${day2b.id}`));

      await fireEvent.press(screen.getByTestId('book-button'));
      expect(await screen.findByText('Your appointment is booked.')).toBeTruthy();
      expect(JSON.parse((globalThis.fetch as jest.Mock).mock.calls[3][1].body)).toEqual({
        slotId: day2b.id,
      });

      // The form starts over at the day; the doctor keeps their remaining days
      await waitFor(() => expect(screen.getByText('Choose a day')).toBeTruthy());
      expect(screen.getByTestId('time-dropdown').props.accessibilityState.disabled).toBe(true);
      await fireEvent.press(screen.getByTestId('day-dropdown'));
      expect(screen.getByTestId('day-dropdown-option-2026-11-09')).toBeTruthy();
    });

    it('says when someone else took the time and reloads the free times', async () => {
      const doctor = doctorNamed('44444444-4444-4444-4444-444444444444', 'Dr. Kareem Adel');
      const taken = slotAt('55555555-0000-0000-0000-000000000001', doctor.id, '2026-11-08T08:00:00Z');
      const other = slotAt('55555555-0000-0000-0000-000000000002', doctor.id, '2026-11-08T09:00:00Z');

      (globalThis.fetch as jest.Mock)
        .mockResolvedValueOnce(jsonResponse([department(clinic.departmentId, 'Internal Medicine', 'الباطنة')]))
        .mockResolvedValueOnce(jsonResponse([doctor]))
        .mockResolvedValueOnce(jsonResponse([taken, other]))
        .mockResolvedValueOnce(
          jsonResponse({ error: { code: 'SLOT_TAKEN', message: 'Taken' } }, 409),
        )
        .mockResolvedValueOnce(jsonResponse([other]));

      await render(<BookScreen />);
      await fireEvent.press(await screen.findByTestId('time-dropdown'));
      await fireEvent.press(screen.getByTestId(`time-dropdown-option-${taken.id}`));
      await fireEvent.press(screen.getByTestId('book-button'));

      expect(
        await screen.findByText('This slot was just booked by someone else. Please pick another slot.'),
      ).toBeTruthy();
      expect(screen.queryByTestId('booking-success')).toBeNull();
      // Only one time left, so it is chosen again for the patient
      await waitFor(() => expect(screen.getByTestId('selected-slot-info')).toBeTruthy());
    });
  });

  describe('My Visit steps', () => {
    const appointmentId = '77777777-7777-7777-7777-777777777777';

    beforeEach(() => {
      setSession('live-token-abc', patientUser);
    });

    it('maps every backend stage onto the five steps, moving forward only', () => {
      const states = (stage: Journey['stage'], hasTests: boolean) =>
        getVisitSteps(stage, hasTests).steps.map((s) => s.state);

      expect(states('BOOKED', false)).toEqual(['current', 'upcoming', 'upcoming', 'optional', 'upcoming']);
      expect(states('CHECKED_IN', false)).toEqual(['done', 'current', 'upcoming', 'optional', 'upcoming']);
      expect(states('WITH_DOCTOR', false)).toEqual(['done', 'done', 'current', 'optional', 'upcoming']);
      expect(states('TEST_ORDERED', true)).toEqual(['done', 'done', 'done', 'current', 'upcoming']);
      // Back with the doctor after the lab stays on step 4
      expect(states('WITH_DOCTOR', true)).toEqual(['done', 'done', 'done', 'current', 'upcoming']);
      expect(states('RESULT_READY', true)).toEqual(['done', 'done', 'done', 'current', 'upcoming']);
      expect(getVisitSteps('TEST_ORDERED', true).testsPhase).toBe('atLab');
      expect(getVisitSteps('RESULT_READY', true).testsPhase).toBe('backToDoctor');
      expect(getVisitSteps('WITH_DOCTOR', true).testsPhase).toBe('backToDoctor');
      // Finished: the tests step is skipped when there were none
      expect(states('DONE', false)).toEqual(['done', 'done', 'done', 'skipped', 'done']);
      expect(states('DONE', true)).toEqual(['done', 'done', 'done', 'done', 'done']);
    });

    it('says when staff moved the visit because the doctor is away, and why (KAN-54)', async () => {
      const visit = {
        ...appointmentWith(appointmentId, 'BOOKED', '2026-11-12T09:00:00Z', 'Dr. Karim Hassan'),
        rescheduledAt: '2026-11-07T10:00:00Z',
        rescheduleReason: 'Dr. Kareem is away at a conference',
      };
      routeFetch({
        'GET /me/appointments?when=upcoming': [visit],
        'GET /me/appointments?when=past': [],
        [`GET /appointments/${appointmentId}/journey`]: journeyAt(appointmentId, 'BOOKED', 'Come at your time'),
        'GET /me/results': [],
      });

      await render(<VisitScreen />);

      expect((await screen.findByTestId('visit-moved')).props.children).toBe(
        'Your visit was moved to this time: Dr. Kareem is away at a conference',
      );
      expect(screen.getByTestId('visit-doctor').props.children).toBe('Dr. Karim Hassan');
    });

    it('requires confirmation before cancelling a future booked appointment', async () => {
      const visit = appointmentWith(appointmentId, 'BOOKED', '2030-01-03T08:00:00Z');
      let cancelled = false;
      routeFetch({
        'GET /me/appointments?when=upcoming': () =>
          jsonResponse(cancelled ? [] : [visit]),
        'GET /me/appointments?when=past': [],
        [`GET /appointments/${appointmentId}/journey`]: journeyAt(
          appointmentId,
          'BOOKED',
          'Come at your time',
        ),
        'GET /me/results': [],
        [`POST /appointments/${appointmentId}/cancel`]: () => {
          cancelled = true;
          return jsonResponse({ ...visit, status: 'CANCELLED' });
        },
      });

      await render(<VisitScreen />);
      await fireEvent.press(await screen.findByTestId('visit-cancel'));
      expect(screen.getByTestId('visit-confirm-cancel')).toBeTruthy();
      await fireEvent.press(screen.getByTestId('visit-confirm-cancel'));

      expect(await screen.findByTestId('visit-empty')).toBeTruthy();
      const cancelCall = (globalThis.fetch as jest.Mock).mock.calls.find(
        ([url, init]) => url.endsWith(`/appointments/${appointmentId}/cancel`) && init.method === 'POST',
      );
      expect(cancelCall).toBeTruthy();
    });

    it('reschedules only with a listed same-doctor clinic slot', async () => {
      const visit = appointmentWith(appointmentId, 'BOOKED', '2030-01-03T08:00:00Z');
      const newSlot = slotAt(
        '55555555-0000-0000-0000-000000000001',
        visit.doctor.id,
        '2030-01-05T08:00:00Z',
      );
      const movedVisit = { ...visit, startsAt: newSlot.startsAt };
      let rescheduled = false;
      routeFetch({
        'GET /me/appointments?when=upcoming': () =>
          jsonResponse([rescheduled ? movedVisit : visit]),
        'GET /me/appointments?when=past': [],
        [`GET /appointments/${appointmentId}/journey`]: journeyAt(
          appointmentId,
          'BOOKED',
          'Come at your time',
        ),
        'GET /me/results': [],
        [`GET /doctors/${visit.doctor.id}/slots`]: [newSlot],
        [`POST /appointments/${appointmentId}/reschedule`]: () => {
          rescheduled = true;
          return jsonResponse(movedVisit);
        },
      });

      await render(<VisitScreen />);
      await fireEvent.press(await screen.findByTestId('visit-reschedule'));
      await screen.findByTestId('visit-reschedule-slots');
      await fireEvent.press(screen.getByTestId('visit-review-reschedule'));
      await fireEvent.press(screen.getByTestId('visit-confirm-reschedule'));

      await waitFor(() => {
        const request = (globalThis.fetch as jest.Mock).mock.calls.find(
          ([url, init]) => url.endsWith(`/appointments/${appointmentId}/reschedule`) && init.method === 'POST',
        );
        expect(request).toBeTruthy();
        expect(JSON.parse(request[1].body)).toEqual({ slotId: newSlot.id });
      });
    });

    it('shows the checked-in step with people ahead and where to go, and keeps it current live and every minute', async () => {
      jest.useFakeTimers();
      try {
        const visit = appointmentWith(appointmentId, 'CHECKED_IN', '2026-11-08T09:00:00Z');
        const routes: Record<string, unknown> = {
          'GET /me/appointments?when=upcoming': [visit],
          'GET /me/appointments?when=past': [],
          [`GET /appointments/${appointmentId}/journey`]: journeyAt(
            appointmentId,
            'CHECKED_IN',
            'Wait at the clinic waiting area until the doctor calls you',
          ),
          'GET /me/results': [],
          [`GET /appointments/${appointmentId}/queue-position`]: {
            appointmentId,
            status: 'CHECKED_IN',
            peopleAhead: 3,
            estimatedWaitMinutes: 36,
          },
        };
        routeFetch(routes);

        await render(<VisitScreen />);

        expect((await screen.findByTestId('people-ahead-count')).props.children).toBe(3);
        // The wait is labelled as an estimate (KAN-26).
        expect(screen.getByText('About 36 min wait (an estimate, it may change)')).toBeTruthy();
        expect(screen.getByTestId('visit-step-booked-done')).toBeTruthy();
        expect(screen.getByTestId('visit-step-checkedIn-current')).toBeTruthy();
        expect(screen.getByTestId('visit-step-tests-optional')).toBeTruthy();
        expect(screen.getByText('Only if your doctor orders tests')).toBeTruthy();
        expect(screen.getByTestId('visit-next-step').props.children).toBe(
          'Wait at the clinic waiting area until the doctor calls you',
        );
        expect(screen.getByTestId('visit-location-name').props.children).toBe(
          'Internal Medicine Clinic 1',
        );
        // A single visit needs no visit picker
        expect(screen.queryByTestId('visit-dropdown')).toBeNull();

        // The doctor calls in the people ahead: the screen hears it live (KAN-27),
        // without the patient doing anything and without waiting for a refresh.
        routes[`GET /appointments/${appointmentId}/queue-position`] = {
          appointmentId,
          status: 'CHECKED_IN',
          peopleAhead: 0,
          estimatedWaitMinutes: 0,
        };
        expect(mockLiveHandlers.size).toBe(1);
        await act(async () => {
          liveSend({ type: 'queue.changed' });
        });
        await waitFor(() =>
          expect(screen.getByTestId('people-ahead-count').props.children).toBe(0),
        );
        expect(screen.getByText('You are next!')).toBeTruthy();
        expect(screen.queryByTestId('wait-estimate')).toBeNull();

        // Called in, then sent to the lab; this time the safety-net refresh picks it up
        routes[`GET /appointments/${appointmentId}/journey`] = journeyAt(
          appointmentId,
          'TEST_ORDERED',
          'Go to the lab for your blood test',
          labClinic,
        );
        routes['GET /me/results'] = [
          {
            testId: 'aaaa1111-1111-1111-1111-111111111111',
            appointmentId,
            testName: 'CBC',
            orderedAt: '2026-11-08T09:20:00Z',
            status: 'WAITING_FOR_REVIEW',
          },
        ];
        await act(async () => {
          jest.advanceTimersByTime(VISIT_REFRESH_MS);
        });
        await waitFor(() => expect(screen.getByTestId('visit-step-tests-current')).toBeTruthy());
        expect(screen.getByTestId('visit-tests-phase').props.children).toBe(
          'Go to the lab for your tests',
        );
        expect(screen.getByTestId('visit-location-name').props.children).toBe('Main Laboratory');
        expect(screen.queryByTestId('people-ahead-count')).toBeNull();

        // Arabic (RTL)
        await act(async () => {
          await setAppLanguage('ar');
        });
        expect(screen.getByTestId('visit-location-name').props.children).toBe('المعمل الرئيسي');
        expect(screen.getByText('التحاليل والأشعة')).toBeTruthy();
      } finally {
        jest.useRealTimers();
      }
    });

    it("keeps today's completed visit while the lab step is left, and moves on to the return trip", async () => {
      const labVisit = appointmentWith(appointmentId, 'COMPLETED', new Date().toISOString());
      const doneVisit = appointmentWith(
        '77777777-0000-0000-0000-000000000002',
        'COMPLETED',
        new Date().toISOString(),
        'Dr. Mona Fathy',
      );
      const nextWeek = appointmentWith(
        '77777777-0000-0000-0000-000000000003',
        'BOOKED',
        '2026-11-14T09:00:00Z',
      );
      const routes: Record<string, unknown> = {
        'GET /me/appointments?when=upcoming': [nextWeek],
        'GET /me/appointments?when=past': [labVisit, doneVisit],
        [`GET /appointments/${labVisit.id}/journey`]: journeyAt(
          labVisit.id,
          'TEST_ORDERED',
          'Go to the lab',
          labClinic,
        ),
        [`GET /appointments/${doneVisit.id}/journey`]: journeyAt(doneVisit.id, 'DONE', 'Nothing left', null),
        [`GET /appointments/${nextWeek.id}/journey`]: journeyAt(nextWeek.id, 'BOOKED', 'Come on the day'),
        'GET /me/results': [
          {
            testId: 'aaaa1111-1111-1111-1111-111111111111',
            appointmentId: labVisit.id,
            testName: 'CBC',
            orderedAt: labVisit.startsAt,
            status: 'WAITING_FOR_REVIEW',
          },
        ],
      };
      routeFetch(routes);

      await render(<VisitScreen />);

      // The unfinished visit opens first; the finished one isn't offered
      expect(await screen.findByTestId('visit-step-tests-current')).toBeTruthy();
      expect(screen.getByTestId('visit-location-name').props.children).toBe('Main Laboratory');
      await fireEvent.press(screen.getByTestId('visit-dropdown'));
      expect(screen.getByTestId(`visit-dropdown-option-${labVisit.id}`)).toBeTruthy();
      expect(screen.getByTestId(`visit-dropdown-option-${nextWeek.id}`)).toBeTruthy();
      expect(screen.queryByTestId(`visit-dropdown-option-${doneVisit.id}`)).toBeNull();
      await fireEvent.press(screen.getByTestId('visit-dropdown-close'));

      // Lab done: back to the doctor, still on step 4
      routes[`GET /appointments/${labVisit.id}/journey`] = journeyAt(
        labVisit.id,
        'RESULT_READY',
        'Go back to Dr. Kareem Adel',
      );
      await act(async () => {
        await screen.getByTestId('visit-scroll-view').props.refreshControl.props.onRefresh();
      });
      await waitFor(() =>
        expect(screen.getByTestId('visit-tests-phase').props.children).toBe(
          'Tests done: go back to your doctor',
        ),
      );
      expect(screen.getByTestId('visit-step-doctor-done')).toBeTruthy();
      expect(screen.getByTestId('visit-location-name').props.children).toBe(
        'Internal Medicine Clinic 1',
      );

      // Switching to next week's visit shows it as booked
      await fireEvent.press(screen.getByTestId('visit-dropdown'));
      await fireEvent.press(screen.getByTestId(`visit-dropdown-option-${nextWeek.id}`));
      expect(await screen.findByTestId('visit-step-booked-current')).toBeTruthy();
    });

    it('offers booking when there is no visit to follow', async () => {
      routeFetch({
        'GET /me/appointments?when=upcoming': [],
        'GET /me/appointments?when=past': [],
      });

      await render(<VisitScreen />);
      expect(await screen.findByText('You have no upcoming visits.')).toBeTruthy();
      await fireEvent.press(screen.getByTestId('visit-go-book'));
      expect(mockPush).toHaveBeenCalledWith('/(tabs)/book');
    });
  });

  describe('assistant: symptom checker (KAN-46)', () => {
    const DERM = '44444444-4444-4444-4444-444444444444';
    const dermatology = department(DERM, 'Dermatology', 'الجلدية');
    const answer = (outcome: string, en: string, extra: object = {}) => ({
      outcome,
      reply: null,
      message: { en, ar: `ع: ${en}` },
      department: null,
      emergencyNumber: '123',
      ...extra,
    });
    const ask = async (text: string) => {
      await fireEvent.changeText(screen.getByTestId('assistant-input'), text);
      await fireEvent.press(screen.getByTestId('assistant-send'));
    };

    beforeEach(() => setSession('live-token-abc', patientUser));

    it('suggests a department, opens booking on it, and says it is not medical advice', async () => {
      routeFetch({
        'POST /assistant/symptom-check': answer(
          'SUGGESTED',
          'Dermatology is usually the right department for what you describe.',
          { department: dermatology },
        ),
      });
      await render(<AssistantScreen />);
      expect(screen.getByTestId('assistant-send').props.accessibilityState.disabled).toBe(true);

      await ask('  Itchy red rash on my arms  ');

      expect(
        await screen.findByText('Dermatology is usually the right department for what you describe.'),
      ).toBeTruthy();
      expect(screen.getByText('Itchy red rash on my arms')).toBeTruthy();
      expect(screen.getByText('This is not medical advice or a diagnosis.')).toBeTruthy();
      const [, init] = (globalThis.fetch as jest.Mock).mock.calls[0];
      expect(JSON.parse(init.body)).toEqual({ symptoms: 'Itchy red rash on my arms' });

      await fireEvent.press(screen.getByText('Book Dermatology'));
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/(tabs)/book',
        params: { departmentId: DERM },
      });
    });

    it('asks for symptoms when the message is about something else, with no Book button', async () => {
      routeFetch({
        'POST /assistant/symptom-check': answer(
          'NOT_SYMPTOMS',
          'I can only suggest which department to book from your symptoms.',
        ),
      });
      await render(<AssistantScreen />);

      await ask("what's today's date?");

      expect(
        await screen.findByText('I can only suggest which department to book from your symptoms.'),
      ).toBeTruthy();
      expect(screen.queryByTestId('assistant-book')).toBeNull();
      expect(screen.queryByText('This is not medical advice or a diagnosis.')).toBeNull();
    });

    it('tells an urgent case to call 123 now, one tap away', async () => {
      const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
      routeFetch({
        'POST /assistant/symptom-check': answer('URGENT', 'Your symptoms may need emergency care.'),
      });
      await render(<AssistantScreen />);

      await ask('Crushing chest pain');

      expect(await screen.findByTestId('assistant-answer-URGENT')).toBeTruthy();
      await fireEvent.press(screen.getByText('Call 123 now'));
      expect(openURL).toHaveBeenCalledWith('tel:123');
      expect(screen.queryByTestId('assistant-book')).toBeNull();
    });

    it('says when the assistant is down, and that booking and 123 still work', async () => {
      routeFetch({
        'POST /assistant/symptom-check': () =>
          jsonResponse({ error: { code: 'AI_UNAVAILABLE', message: 'down' } }, 503),
      });
      await render(<AssistantScreen />);

      await ask('Blocked nose');

      expect(await screen.findByTestId('assistant-error')).toBeTruthy();
      expect(screen.getByText(/You can still book from the Book tab/)).toBeTruthy();
    });

    it('keeps the emergency number one tap away, in Arabic too', async () => {
      const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
      await render(<AssistantScreen />);

      await fireEvent.press(screen.getByText('Emergency? Call 123'));
      expect(openURL).toHaveBeenCalledWith('tel:123');
      expect(globalThis.fetch).not.toHaveBeenCalled();

      await act(async () => {
        await setAppLanguage('ar');
      });
      expect(screen.getByText('حالة طارئة؟ اتصل بـ 123')).toBeTruthy();
      expect(screen.getByText(/احكيلي إيه اللي تاعبك/)).toBeTruthy();
    });

    it('holds a conversation: asks, sends what was said, then suggests in its own words', async () => {
      const replies = [
        answer('ASK', 'Could you tell me a bit more?', { reply: 'Where on your body is it?' }),
        answer('SUGGESTED', 'Dermatology is usually the right department for what you describe.', {
          reply: 'Since the itching is on your skin, Dermatology is the right place to start.',
          department: dermatology,
        }),
        answer('ASK', 'Could you tell me a bit more?', { reply: 'Since when?' }),
      ];
      routeFetch({ 'POST /assistant/symptom-check': () => jsonResponse(replies.shift()) });
      await render(<AssistantScreen />);

      await ask('It itches a lot');
      expect(await screen.findByText('Where on your body is it?')).toBeTruthy();
      // Its own question replaces the fixed one.
      expect(screen.queryByText('Could you tell me a bit more?')).toBeNull();
      expect(screen.getByPlaceholderText('Type your answer')).toBeTruthy();

      await ask('On my arm');
      expect(
        await screen.findByText('Since the itching is on your skin, Dermatology is the right place to start.'),
      ).toBeTruthy();
      expect(screen.getByText('Dermatology is usually the right department for what you describe.')).toBeTruthy();
      expect(screen.getByText('Book Dermatology')).toBeTruthy();

      // After a suggestion a new message starts a new conversation.
      await ask('Now my ear hurts');
      await screen.findByText('Since when?');
      const bodies = (globalThis.fetch as jest.Mock).mock.calls.map(([, init]) => JSON.parse(init.body));
      expect(bodies[0]).toEqual({ symptoms: 'It itches a lot' });
      expect(bodies[1]).toEqual({
        symptoms: 'On my arm',
        history: [
          { role: 'patient', text: 'It itches a lot' },
          { role: 'assistant', text: 'Where on your body is it?' },
        ],
      });
      expect(bodies[2]).toEqual({ symptoms: 'Now my ear hurts' });
    });

    it('answers a question about the hospital in its own words, with the fixed line under it', async () => {
      routeFetch({
        'POST /assistant/symptom-check': answer('INFO', "From the hospital's information and live schedule.", {
          reply: 'Dr. Hany Fawzy is in Orthopedics Clinic 2 (Building B, floor 1) until 13:00.',
        }),
      });
      await render(<AssistantScreen />);

      await ask('who are the ortho surgeons available now?');

      expect(
        await screen.findByText('Dr. Hany Fawzy is in Orthopedics Clinic 2 (Building B, floor 1) until 13:00.'),
      ).toBeTruthy();
      expect(screen.getByText("From the hospital's information and live schedule.")).toBeTruthy();
      expect(screen.queryByTestId('assistant-book')).toBeNull();
    });

    it("opens the booking tab on the assistant's department", async () => {
      const OTHER = '55555555-5555-5555-5555-555555555555';
      mockSearchParams = { departmentId: DERM };
      routeFetch({
        'GET /departments?kind=CLINICAL': [department(OTHER, 'Cardiology', 'القلب'), dermatology],
        [`GET /departments/${DERM}/doctors`]: [
          doctorNamed('d-1', 'Dr. Laila Samir'),
          doctorNamed('d-2', 'Dr. Hany Fawzy'),
        ],
      });
      try {
        await render(<BookScreen />);
        await waitFor(() =>
          expect(
            (globalThis.fetch as jest.Mock).mock.calls.some(([url]) =>
              String(url).endsWith(`/departments/${DERM}/doctors`),
            ),
          ).toBe(true),
        );
        // Filled in, and the doctors loaded (not a spinner forever).
        expect(await screen.findByText('Dermatology')).toBeTruthy();
        expect(screen.queryByText(en.booking.departmentPlaceholder)).toBeNull();
        await waitFor(() => expect(screen.queryByTestId('doctor-dropdown-loading')).toBeNull());
      } finally {
        mockSearchParams = {};
      }
    });

    it('fills in the suggestion when the booking tab was already open', async () => {
      routeFetch({
        'GET /departments?kind=CLINICAL': [department('55555555-5555-5555-5555-555555555555', 'Cardiology', 'القلب'), dermatology],
        [`GET /departments/${DERM}/doctors`]: [doctorNamed('d-1', 'Dr. Laila Samir')],
        'GET /doctors/d-1/slots': [],
      });
      const rendered = await render(<BookScreen />);
      await screen.findByText(en.booking.departmentPlaceholder);
      try {
        // The patient taps Book on the assistant's suggestion: new params, then focus.
        mockSearchParams = { departmentId: DERM };
        mockRefocus += 1;
        await rendered.rerender(<BookScreen />);
        expect(await screen.findByText('Dermatology')).toBeTruthy();
        // The only doctor is picked for the patient once the department's doctors arrive.
        expect(await screen.findByText('Dr. Laila Samir')).toBeTruthy();
      } finally {
        mockSearchParams = {};
        mockRefocus = 0;
      }
    });
  });

  describe('results and visit summary (KAN-16)', () => {
    const patient = {
      id: '11111111-1111-1111-1111-111111111111',
      type: 'PATIENT' as const,
      name: 'Salma Hassan',
      phone: '+201000000006',
      email: null,
      roles: [],
    };

    const pendingResult: PatientResult = {
      testId: 'aaaa1111-1111-1111-1111-111111111111',
      appointmentId: '77777777-7777-7777-7777-777777777777',
      testName: 'Chest X-Ray',
      orderedAt: '2026-11-06T09:10:00Z',
      status: 'WAITING_FOR_REVIEW',
      releasedAt: null,
      file: null,
    };

    const releasedResult: PatientResult = {
      testId: 'bbbb2222-2222-2222-2222-222222222222',
      appointmentId: '77777777-7777-7777-7777-777777777777',
      testName: 'Complete Blood Count (CBC)',
      orderedAt: '2026-11-06T09:05:00Z',
      status: 'RELEASED',
      releasedAt: '2026-11-06T11:30:00Z',
      file: {
        fileName: 'cbc-report.pdf',
        contentType: 'application/pdf',
        sizeBytes: 24576,
        uploadedAt: '2026-11-06T11:00:00Z',
      },
    };

    const completedVisit = (id: string, doctorName: string, startsAt: string): Appointment => ({
      id,
      status: 'COMPLETED',
      startsAt,
      endsAt: startsAt,
      bookedAt: '2026-11-01T10:00:00Z',
      checkedInAt: startsAt,
      startedAt: startsAt,
      completedAt: startsAt,
      patient: { id: patient.id, name: patient.name },
      doctor: { id: '44444444-4444-4444-4444-444444444444', name: doctorName },
      clinic,
    });

    const visitA = completedVisit(
      '77777777-7777-7777-7777-777777777777',
      'Dr. Kareem Adel',
      '2026-11-06T09:00:00Z',
    );
    const visitB = completedVisit(
      '88888888-8888-8888-8888-888888888888',
      'Dr. Mona Fathy',
      '2026-10-20T09:00:00Z',
    );

    const summaryFor = (visit: Appointment, text: string): VisitSummary => ({
      appointmentId: visit.id,
      doctorName: visit.doctor.name,
      completedAt: visit.completedAt ?? visit.startsAt,
      summary: text,
    });

    // Real PDF bytes are not valid UTF-8; the app must save them untouched, not decode them.
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0xff, 0xfe, 0x00, 0x9c]);
    const fileResponse = (bytes: Uint8Array, contentType: string) => ({
      ok: true,
      status: 200,
      headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null) },
      arrayBuffer: async () => bytes.slice().buffer,
      text: async () => '',
    });

    beforeEach(() => {
      setSession('live-token-abc', patient);
      (Sharing.shareAsync as jest.Mock).mockClear();
    });

    it('shows waiting and released results, opens and shares the real file, and shows the summary', async () => {
      const previewSpy = jest.spyOn(File.prototype, 'preview');
      const summary = summaryFor(
        visitA,
        'Continue iron supplement once daily for 4 weeks and drink plenty of water.',
      );

      (globalThis.fetch as jest.Mock)
        .mockResolvedValueOnce(jsonResponse([pendingResult, releasedResult])) // listMyResults
        .mockResolvedValueOnce(jsonResponse([visitA])) // listMyAppointments('past')
        .mockResolvedValueOnce(jsonResponse(summary)) // getVisitSummary
        .mockResolvedValueOnce(fileResponse(pdfBytes, 'application/pdf')); // downloadTestResult

      await render(<ResultsScreen />);

      // Unreleased: "Waiting for review", nothing to open or share
      expect(await screen.findByText('Chest X-Ray')).toBeTruthy();
      expect(await screen.findByText('Waiting for review')).toBeTruthy();
      expect(screen.queryByTestId(`download-result-${pendingResult.testId}`)).toBeNull();
      expect(screen.queryByTestId(`share-result-${pendingResult.testId}`)).toBeNull();

      // Released: open saves the exact bytes privately and hands them to the system viewer
      expect(await screen.findByText('Released')).toBeTruthy();
      await fireEvent.press(await screen.findByTestId(`download-result-${releasedResult.testId}`));
      expect(await screen.findByText('Saved cbc-report.pdf on this phone')).toBeTruthy();

      const fetchMock = globalThis.fetch as jest.Mock;
      const [url, init] = fetchMock.mock.calls[3];
      expect(url).toMatch(new RegExp(`/tests/${releasedResult.testId}/result/file$`));
      expect(init.headers.Authorization).toBe('Bearer live-token-abc');

      expect(previewSpy).toHaveBeenCalledWith({
        title: releasedResult.testName,
        mimeType: 'application/pdf',
      });
      const saved = previewSpy.mock.contexts[0] as File;
      expect(saved.uri).toMatch(new RegExp(`results/${releasedResult.testId}\\.pdf$`));
      expect(Array.from(saved.bytesSync())).toEqual(Array.from(pdfBytes));

      // Share reuses the saved file (no second download) and sends the file, not text
      await fireEvent.press(screen.getByTestId(`share-result-${releasedResult.testId}`));
      await waitFor(() =>
        expect(Sharing.shareAsync).toHaveBeenCalledWith(saved.uri, {
          mimeType: 'application/pdf',
          dialogTitle: releasedResult.testName,
        }),
      );
      expect(fetchMock).toHaveBeenCalledTimes(4);

      // Completed visit summary
      expect((await screen.findByTestId('visit-summary-text')).props.children).toBe(
        summary.summary,
      );

      // Arabic (RTL)
      await act(async () => {
        await setAppLanguage('ar');
      });
      expect(await screen.findByText('بانتظار مراجعة الطبيب')).toBeTruthy();
      expect(await screen.findByText('متاحة')).toBeTruthy();
      expect(await screen.findByText('ملخص الزيارة')).toBeTruthy();

      // Ending the session deletes the saved result from the phone
      await act(async () => {
        clearSession();
      });
      expect(new File(saved.uri).exists).toBe(false);
      previewSpy.mockRestore();
    });

    it("shows the doctor's approved explanation under a released result", async () => {
      (globalThis.fetch as jest.Mock)
        .mockResolvedValueOnce(
          jsonResponse([
            {
              ...releasedResult,
              explanation: {
                en: 'Your hemoglobin is 11.2 g/dL, a little below the usual range.',
                ar: 'الهيموجلوبين 11.2 g/dL، أقل قليلًا من المعدل المعتاد.',
              },
            },
          ]),
        )
        .mockResolvedValueOnce(jsonResponse([]));

      await render(<ResultsScreen />);

      expect(
        await screen.findByText('Your hemoglobin is 11.2 g/dL, a little below the usual range.'),
      ).toBeTruthy();
      expect(screen.getByText("Your doctor's explanation")).toBeTruthy();
      expect(screen.getByText(/Not medical advice/)).toBeTruthy();

      await act(async () => {
        await setAppLanguage('ar');
      });
      expect(screen.getByText('الهيموجلوبين 11.2 g/dL، أقل قليلًا من المعدل المعتاد.')).toBeTruthy();
    });

    it('says when a summary is not ready yet and shows an error when a download is refused', async () => {
      (globalThis.fetch as jest.Mock)
        .mockResolvedValueOnce(jsonResponse([releasedResult]))
        .mockResolvedValueOnce(jsonResponse([visitA]))
        .mockResolvedValueOnce(
          jsonResponse(
            { error: { code: 'NOT_YET_AVAILABLE', message: 'No summary yet' } },
            409,
          ),
        )
        .mockResolvedValueOnce(
          jsonResponse({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404),
        );

      await render(<ResultsScreen />);

      expect(await screen.findByTestId('summary-not-available-text')).toBeTruthy();
      expect(screen.queryByTestId('results-error')).toBeNull();

      await fireEvent.press(await screen.findByTestId(`download-result-${releasedResult.testId}`));
      expect(await screen.findByTestId('results-error')).toBeTruthy();
      expect(screen.queryByTestId(`downloaded-result-${releasedResult.testId}`)).toBeNull();
    });

    it('shows the summary of the visit picked last, even if an earlier request answers later', async () => {
      let answerFirst: (value: unknown) => void = () => undefined;
      const firstSummary = new Promise((resolve) => {
        answerFirst = resolve;
      });

      (globalThis.fetch as jest.Mock)
        .mockResolvedValueOnce(jsonResponse([]))
        .mockResolvedValueOnce(jsonResponse([visitA, visitB]))
        .mockResolvedValueOnce(jsonResponse(summaryFor(visitA, 'Summary A')))
        .mockReturnValueOnce(firstSummary) // visit B, slow
        .mockResolvedValueOnce(jsonResponse(summaryFor(visitA, 'Summary A again'))); // visit A

      await render(<ResultsScreen />);
      expect((await screen.findByTestId('visit-summary-text')).props.children).toBe('Summary A');

      await fireEvent.press(screen.getByTestId('summary-visit'));
      await fireEvent.press(screen.getByTestId(`summary-visit-option-${visitB.id}`));
      await fireEvent.press(screen.getByTestId('summary-visit'));
      await fireEvent.press(screen.getByTestId(`summary-visit-option-${visitA.id}`));
      expect((await screen.findByTestId('visit-summary-text')).props.children).toBe(
        'Summary A again',
      );

      await act(async () => {
        answerFirst(jsonResponse(summaryFor(visitB, 'Summary B')));
      });
      expect(screen.getByTestId('visit-summary-text').props.children).toBe('Summary A again');
    });

    it('lists every past visit and only asks for a summary of a completed one', async () => {
      const cancelled: Appointment = { ...visitB, status: 'CANCELLED' };
      (globalThis.fetch as jest.Mock)
        .mockResolvedValueOnce(jsonResponse([]))
        .mockResolvedValueOnce(jsonResponse([cancelled, visitA]))
        .mockResolvedValueOnce(jsonResponse(summaryFor(visitA, 'Summary A')));

      await render(<ResultsScreen />);
      // The completed visit is picked first
      expect((await screen.findByTestId('visit-summary-text')).props.children).toBe('Summary A');

      await fireEvent.press(screen.getByTestId('summary-visit'));
      await fireEvent.press(screen.getByTestId(`summary-visit-option-${cancelled.id}`));
      expect(await screen.findByTestId('no-summary-text')).toBeTruthy();
      expect(screen.getByTestId('past-visit-status')).toBeTruthy();
      expect(screen.getByText('Cancelled')).toBeTruthy();
      expect(globalThis.fetch).toHaveBeenCalledTimes(3);
    });
  });
});
