# Managed dependent profiles (KAN-53)

`migration.sql` adds managed-only accounts with no login identifiers and a single-caregiver ownership table. Checks and a trigger reject linking existing independent accounts, invalid relationships or managed caregivers. Auth can read/create ownership; core can only read it. No clinical delegation is granted. Apply through the clinical migration command as wasla_migrator.
