# Patient app

KAN-61 adds `expo-notifications` and its config plugin, optional native push controls in Inbox, and `push.test.ts` for permission and login-race checks. `app.test.tsx` tests opt-in/out and denial/retry. Configure an EAS project (or EXPO_PUBLIC_EAS_PROJECT_ID), APNs/FCM credentials and a native development/preview build. Expo Go and web retain the inbox without push; no project or platform secrets are committed.

The patient mobile app (React Native + Expo, expo-router), in Arabic and English. This README also covers the app's own files in this folder and in `app/`.

**Rule:** Talks to the backend only through `lib/`. No test files in `app/`: expo-router would turn them into screens.

## Files

- `package.json`: dependencies (including `expo-file-system` and `expo-sharing` for result files) and scripts (`start`, `android`, `ios`, `web`, `generate:api-types`, `lint`, `test`). `main` points at expo-router.
- `app.json`: Expo settings: name, icons, the `wasla://` link scheme, the expo-router plugin, and the Expo project it belongs to (`owner`: the `nours_swe-team` organization, `extra.eas.projectId`). Expo Go only opens a project the computer's Expo CLI can sign, so whoever runs the phone server must be logged in (`npx expo login`) as a member of that organization.
- `tsconfig.json`: TypeScript settings (extends Expo's).
- `app.test.tsx`: tests for the patient app (sign-up, verification code, login, logout, booking with the four dropdowns (auto-picked single options, a fully booked day, a time someone else took), My Visit (stage-to-step mapping, people ahead, the 30-second refresh, the lab step of a completed visit, the return trip to the doctor, no visits), the assistant placeholder, test results (open, share, deleted at logout, refused downloads), past visits and their summaries (not ready yet, switching visits, cancelled visits), and Arabic/English translations). Mocks `expo-sharing`, the safe-area insets and expo-router (including `useFocusEffect`); My Visit tests answer requests by path.
- `components/`: UI pieces several screens share (see its README).
- `assets/`: app icons and splash image.
- `app/_layout.tsx`: the root layout (a stack navigator) around every screen, re-rendering when the language changes; it turns on the demo clock (`lib/demo-clock.ts`) before anything else.
- `app/index.tsx`: redirects to `/(tabs)/book` when logged in or `/(auth)/login` when logged out.
- `eas.json`: internal Android preview APK profile.
- KAN-38 adds the Inbox tab. `app.test.tsx` covers authenticated loading, unread/read state, failed-read retries, older pages, live refresh and stale-page rejection, Arabic text, navigation and expired sessions. KAN-61 adds optional generic native push.
- KAN-40 adds patient follow-ups through a hidden tab route linked from booking. `app.test.tsx` checks private loading, doctor notes/dates, booking handoff and preselection, unavailable doctors/departments, stale mounted-form selections, live refresh, retries and Arabic text.
- KAN-53 adds an appointment-only Dependents route from booking. Tests cover new-profile creation, Arabic error/retry, profile-switch response isolation, cancellation/rescheduling, verified booking targets and refusal to fall back to self for an unknown profile.

## Android preview APK

An internal APK profile is available with `eas.json`:

```sh
cd apps/patient-app
EXPO_PUBLIC_API_URL=https://YOUR-REAL-DOMAIN/api eas build --platform android --profile preview
```

Sign in to an Expo account and initialize/link this app to its EAS project before
building. Set `EXPO_PUBLIC_API_URL` to the deployed HTTPS gateway URL before the
build; the repository does not contain a public server URL, so this profile does not
claim to connect to a server. EAS Free includes a limited number of low-priority
builds each month and does not charge overages on the Free plan.

