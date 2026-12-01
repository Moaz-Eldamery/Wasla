# Notifications module (INotifications)

The in-app inbox and alerts: booking confirmed, appointment cancelled, result ready, your turn is close.

**Rule:** Other modules use this one only through its public service.

## Files

- `notifications.module.ts`: global module registering the patient controller and exporting the public `NotificationsService`. Other feature modules inject this service; no module imports its internals.
- `notifications.controller.ts`: patient-only `GET /me/notifications` (50 per page, owned UUID cursor, whole-inbox unread count) and `POST /notifications/{id}/read`, with private/no-store responses. The query DTO lives here because it has one field.
- `notifications.service.ts`: durable bilingual booking, rescheduling, cancellation, released-result and near-turn messages. Writers use the originating transaction; turn alerts use the queue's moved-up/check-in/ID ordering and deduplicate once per appointment. Result alerts deduplicate per test. Inbox reads select only owned public fields; mark-read preserves the first timestamp and audits mutations/denials.

Notifications are stored synchronously with the visit mutation. The outbox only signals that the inbox changed, so a missed live pulse cannot erase saved history. Generic message text contains no names, phone numbers or clinical contents. Regression coverage: `test/notifications.e2e-spec.ts` (real database) and the contract-driven authorization matrix.
