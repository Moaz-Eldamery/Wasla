# Saved in-app notifications (KAN-38)

`migration.sql` adds the NotificationKind enum and the patient-owned bilingual inbox, foreign keys, read timestamps, deduplication and pagination indexes. The result/test check requires a test ID exactly for released-result notifications. Existing core runtime grants apply; auth and AI have no inbox access. Run through the clinical Prisma migration command as wasla_migrator, never through a service.
