# Notifications module (INotifications)

KAN-63: the push worker also refuses ticks when `BACKGROUND_WORKERS_ENABLED=false`, leaving durable jobs/reminder scans to the selected active core.

KAN-61 adds opt-in generic Expo Push and one previous-day 09:00 Cairo reminder per appointment/start. `NotificationsService.remind(now)` scans at most 100 due BOOKED visits with row locks and dedupe keys. Run each minute; large batches drain on subsequent runs. New inbox rows and per-device jobs commit together, including rollback. Registration does not backfill historical messages.

- `expo-push.service.ts`: fixed HTTPS Expo endpoint, ten-second timeout, optional enhanced-security token, fixed bilingual public prompt and inbox destination. No identifiers or saved inbox text go to Expo. Classifies HTTP/ticket/receipt failures without logging provider data. Unit tests cover payload privacy and errors.
- `push-worker.ts`: enabled by `PUSH_ENABLED=true`, polls one job per second and runs the reminder scan each minute. Two-minute SKIP LOCKED leases recover after crashes; claim IDs reject stale writes. Rechecks destination owner/session/expiry/activity and pending reminder status/start/day before sending. Five send attempts with exponential delay; receipts start after 15 minutes and retry every 15 minutes, at most 96 attempts/24 hours. Invalid destinations are disabled. A crash after provider acceptance may duplicate a generic message; SENT means provider receipt acceptance, not proof of display. Failure logs contain no database/provider details.
- `test/push-reminders.e2e-spec.ts` (service test folder): real grants, transactional rollback, Cairo winter/DST boundaries, catch-up, cancellation/rescheduling/check-in, lease concurrency/recovery, receipt processing, bounded retry, disabled/expired/rebound devices. All provider calls are mocked.

Core joins the outbound egress network for provider access. The authoritative inbox works while push is disabled. Native opt-in requires configured Expo project/APNs/FCM credentials; no actual credentials or external sends are used in tests. See the root README for setup.

The in-app inbox and alerts: booking confirmed, appointment cancelled, result ready, your turn is close.
KAN-45 uses this same durable inbox for newest-first listing, unread counts, first-read state and live refresh; it does not add a competing notification table or type.

**Rule:** Other modules use this one only through its public service.

## Files

- `notifications.module.ts`: global module registering the patient controller and exporting the public `NotificationsService`. Other feature modules inject this service; no module imports its internals.
- `notifications.controller.ts`: patient-only `GET /me/notifications` (50 per page, owned UUID cursor, whole-inbox unread count) and `POST /notifications/{id}/read`, with private/no-store responses. The query DTO lives here because it has one field.
- `notifications.service.ts`: durable bilingual booking, rescheduling, cancellation, released-result and near-turn messages. Writers use the originating transaction (appointments, walk-ins, patient changes, series, absence moves, referral bookings, queue and clinical care); turn alerts use the queue's moved-up/check-in/ID ordering and deduplicate once per appointment. Result alerts deduplicate per test. Inbox reads select only owned public fields; mark-read preserves the first timestamp and audits mutations/denials.

Notifications are stored synchronously with the visit mutation. The outbox only signals that the inbox changed, so a missed live pulse cannot erase saved history. Generic message text contains no names, phone numbers or clinical contents. Regression coverage: `test/notifications.e2e-spec.ts` (real database) and the contract-driven authorization matrix.
