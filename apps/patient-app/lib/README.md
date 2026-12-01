# Backend calls (patient app)

KAN-61: `api.ts` adds typed push status/register/unregister calls under auth. `push.ts` requests native permission only on explicit opt-in, obtains an Expo token for the configured EAS project and refuses registration after a login change. It installs generic foreground handling and accepts only the fixed inbox destination on tap, while logged in. Web/Expo Go/unconfigured builds explain availability without prompting for permission. Native behavior tests live in `push.test.ts` at the app root.

The only code in the app that talks to the backend, always through the gateway.

**Rule:** Screens never call the server directly; they use these files. `api-types.ts` is generated from `contracts/openapi.yaml`, so never edit it by hand.

## Files

- `demo-clock.ts`: not a backend call: the demo clock (business.md). With `EXPO_PUBLIC_DEMO_CLOCK_OFFSET_MS` set (by `./dev.sh --clock`), the app's `Date` is moved by the same offset as the backend. Imported first in `app/_layout.tsx`.
- `api-types.ts`: TypeScript types generated from `contracts/openapi.yaml` (`pnpm --filter @wasla/patient-app generate:api-types`); checked in `pnpm lint`.
- `api.ts`: gateway HTTP client, session token state, and typed calls for auth (`registerPatient`, `verifyPhone`, `resendVerificationCode`, `login`, `logout`, `fetchMe`), booking (`listDepartments`, `listDepartmentDoctors`, `listDoctorFreeSlots`, `bookAppointment`, `listMyAppointments`), queue (`getQueuePosition`), journey (`getAppointmentJourney`), results and visit summaries (`listMyResults`, `downloadTestResult`, `getVisitSummary`), and the symptom checker (`checkSymptoms`). `downloadTestResult` saves the file's bytes to the app's private cache (`results/<testId>.<pdf|jpg|png>`); `clearDownloadedResults` empties that folder and runs whenever the session ends. Defaults to `http://localhost:8080` and supports `EXPO_PUBLIC_API_URL` (e.g. `http://localhost:4010` for `pnpm mock`). On a phone or emulator a `localhost` URL is pointed at the dev server's host (Expo's `hostUri`), since there `localhost` is the device itself.
- `socket.ts`: the live-update connection (KAN-27). `connectLive()` opens Socket.IO at `<gateway>/socket.io` with the patient's session (long-polling, so the token goes in the Authorization header, never a URL) and reports each `changed` message and each reconnect after a drop. My Visit uses it while an active visit is open.

KAN-38 adds typed `listMyNotifications(cursor?)` and `markMyNotificationRead(id)` calls to `api.ts`; the generated Notification/Page shapes carry bilingual saved messages and first-read timestamps. `socket.ts` also accepts the patient-only `notifications.changed` pulse used by the inbox.

KAN-40 adds `listMyFollowUps()` and the generated PatientFollowUp type. The owned pending list includes the patient-facing note and a nullable booking department. Booking still calls the existing slot-only appointment endpoint, which links the oldest pending request for that doctor on the server.

KAN-53 adds managed-profile list/create calls under auth and appointment-only delegated list/book/cancel/reschedule calls under core. All use the signed-in caregiver's session; the client never sends a caregiver ID or impersonated identity headers.

