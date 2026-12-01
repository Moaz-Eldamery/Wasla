# Live updates and events (KAN-27)

How open screens hear that something changed, without reloading. The REST API in `openapi.yaml` stays the only way to read data: a live message only says *what* changed, by ID, and the screen asks the API again, which checks who may see what. No names, phone numbers or medical content ever go over the live connection.

## The connection

- **Address:** Socket.IO at `<gateway>/socket.io` (the website uses `/api/socket.io` on its own origin, like the API).
- **Who:** it goes through the gateway like any request, so forward-auth checks the session and sets the `X-User-*` headers. Without a valid session the connection is refused (401) or closed.
- **Transport:** HTTP long-polling only. The client sends `Authorization: Bearer <token>`; a browser can't put that header on a WebSocket, and the token must never go in a URL.
- **Rooms:** a patient hears about their own records. Staff hear about the clinics they are assigned to (joined when they connect; reconnect after an assignment changes).
- **Reconnecting:** the client reconnects on its own. When it comes back after a drop, it reloads everything on screen, since a message may have been missed.

## The message

One event name, `changed`, with:

| Field | When | Meaning |
|---|---|---|
| `type` | always | `appointment.changed`, `test.changed`, `slots.changed`, `queue.changed`, `notifications.changed` or `notification.changed` |
| `appointmentId` | `appointment.changed`, `test.changed` | the visit that changed (for a test, the visit it belongs to) |
| `testId` | `test.changed` | the test that changed |
| `clinicId` | `slots.changed` | the clinic whose slots changed |
| `notificationId` | `notification.changed` | the patient's notification that changed |

| `type` | Sent when | Sent to |
|---|---|---|
| `appointment.changed` | an appointment is booked (in the app, as a walk-in, for a referral or in a series), moved because its doctor is away, checked in, called in, completed, marked a no-show, moved to the front, cancelled by its patient or with its slot, rescheduled, or has a follow-up requested/edited | the appointment's current clinic and its patient |
| `queue.changed` | the same, for the other patients waiting in that doctor's line in that clinic (their place may have moved). No other field | those patients |
| `test.changed` | a test is ordered, started, given a result or released | the test's lab or radiology clinic, the visit's clinic and the patient |
| `slots.changed` | slots are added, blocked, opened again or cancelled, or a patient cancels/reschedules a booking | the clinic; rescheduling notifies both the old and new clinics |
| `notifications.changed` | an inbox item is saved or first marked read; no notification content | only the inbox owner's patient room |
| `notification.changed` | a patient notification is created or marked read; includes its ID | that patient |

## Internal events (the outbox)

Each change saves its event in `core.outbox_events` (see `schema.md`) in the same transaction as the change, with `publishEvent()` in `services/core/src/events/outbox.ts`. The poller in that folder reads new rows about every 500 ms and hands them to `services/core/src/realtime`, which sends the messages above. Delivery is at most once; the reload on reconnect, and each screen's slow safety-net refresh, cover a missed message.

Saved notifications commit synchronously with their originating booking, cancellation, release or queue mutation. They do not depend on poller delivery. Internally `notifications.changed` carries the patient ID for room selection; the live client payload contains only the event type. The KAN-45 singular event is retained as a compatible ID-only notification update.
