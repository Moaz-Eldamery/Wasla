# Push and reminders (KAN-61)

Approved 2026-12-01. Adds the reminder inbox kind/start snapshot, session-bound Expo destinations and durable per-device delivery jobs. Auth binds tokens to live patient sessions; core can read destinations and disable invalid ones, but cannot bind or transfer them. A session revocation trigger disables destinations in the same transaction, including password recovery. Provider tokens never appear in public responses or logs.
