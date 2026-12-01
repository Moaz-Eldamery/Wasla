# Screens after login

KAN-61: Inbox offers optional native phone-alert enable/disable controls with permission-denied and retry states. Session status is private, late status responses cannot overwrite a newer toggle, and inbox loading remains independent. `_layout.tsx` opens the authenticated inbox on a generic push tap and cleans listeners up at logout.

The logged-in screens, shown as the bottom tabs. Each one starts with the shared `ScreenHeader` (title, language switch, logout) from `components/`.

## Files

- `_layout.tsx`: bottom-tab navigator for logged-in patients (`book`, `visit`, `results`, `assistant`, `notifications`, each with an icon); redirects to `/(auth)/login` when there is no session.
- `book.tsx`: the booking form: four `Dropdown`s (Department → Doctor → Day → Time), each disabled until the one above is chosen and picked for the patient when it has only one option, then one Book button. After booking it links to My Visit; when the time was just taken it says so and reloads the free times.
- KAN-40 adds a Follow-ups entry point to booking and a `follow-ups.tsx` route hidden from the tab bar. It shows pending doctor requests, notes and return dates, explains oldest-request linking, and refreshes on focus, live changes, reconnect and every minute. Its booking handoff preselects an available department and the requested doctor. Booking reloads on focus and clears stale selections; a missing requested doctor/department never selects a different doctor automatically.
- `dependents.tsx` (KAN-53): hidden route from booking to create profiles and list/manage their appointments. Switching profiles clears old rows and ignores late answers; creation/cancellation errors retain a usable screen. Refreshes on focus, pull and every minute. It offers no clinical-record links. The booking form verifies a delegated target against the current roster, labels who is being booked, uses delegated book/reschedule APIs and returns success to this route; an unknown target never falls back to self.
- `visit.tsx`: My Visit. Lists upcoming visits plus today's completed visits that still have a lab step (a visit `Dropdown` when there are several) and shows the chosen one as five steps (`VisitSteps`) with what to do, where to go and, once checked in, the people ahead and the estimated wait (`GET /appointments/{appointmentId}/journey`, `/queue-position`, `GET /me/results` to know whether tests were ordered). It reloads the list every time the tab comes into view (so a visit just booked shows up), keeping the chosen visit. While the visit is active and the screen is open it updates live (`lib/socket.ts`, KAN-27), reloads when the connection comes back after a drop, and refreshes every minute as a safety net; pull-to-refresh reloads everything.
- `results.tsx`: lists the patient's ordered test results (`GET /me/results`; unreleased ones show "Waiting for review", released ones are downloaded via `GET /tests/{testId}/result/file`, then opened in the phone's viewer or shared as the file) and every past visit (`GET /me/appointments?when=past`, picked with a `Dropdown`), with the doctor's patient-facing summary for a completed one (`GET /appointments/{appointmentId}/summary`).
- `assistant.tsx`: placeholder for the patient's AI assistant (symptom checker): a chat layout with one greeting, the input and send button disabled, and an "Emergency? Call 123" banner that opens the phone dialer. Sends nothing anywhere.

Every screen pads its top by the device's safe-area inset (`react-native-safe-area-context`), so content clears the notch and status bar. All of them work in Arabic (RTL) and English.

Still to come: profile (KAN-29).

- `notifications.tsx`: KAN-38 saved bilingual inbox, total unread count, older-page loading, first-read status and links to visit/results/booking screens. Refreshes on focus, pull-to-refresh, inbox live updates, reconnection and every minute; late responses from an earlier refresh/focus are ignored. Read failures retain the unread card and offer retry; double submission is blocked.
