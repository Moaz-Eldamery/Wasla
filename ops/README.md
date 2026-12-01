# Operations scripts

Deployment, release verification, security auditing, and backup/restore scripts for Wasla.

## Files

- `deploy-vm.sh`: deploys a release tarball on the production VM via Docker Compose with atomic symlink switching and automatic rollback if healthchecks fail (KAN-6).
- `verify-ai-off.mjs`: verifies main clinical flows continue working through the gateway when `services/ai` is stopped, and that AI endpoints return `503 AI_UNAVAILABLE` gracefully (KAN-34).
- `load-test.mjs`: runs 100 concurrent virtual users against the gateway and enforces sub-2s latency (`p95 < 2000 ms`, >= 95% under 2s) (KAN-34).
- `verify-security.mjs`: checks that no real `.env` files or secret patterns are tracked in git, that internal services (`postgres`, `minio`, `auth`, `core`, `ai`) expose no host ports, that `data`/`ai` networks are `internal: true`, and that production Compose enforces HTTPS-only TLS (KAN-35).
- `verify-gateway-security.mjs`: runs live behavioral security attacks against the Traefik gateway (unauthenticated & authenticated `X-User-*` header spoofing, untrusted CORS origin rejection, and > 11 MB payload `413` body-limit enforcement) (KAN-35).
- `backup-db.sh`: dumps `wasla_clinical` and `wasla_ai` in compressed custom format (`chmod 600`), verifies each archive with `pg_restore --list`, and prunes backups older than `RETENTION_DAYS` (default 14) (KAN-35).
- `restore-db.sh`: restores a backup pair into temporary verification databases (`--verify-only`, comparing live vs. restored row counts) or live databases (`--apply TIMESTAMP`) (KAN-35).

## Nightly backup cron (VM)

```cron
0 2 * * * /opt/wasla/current/ops/backup-db.sh >> /var/log/wasla-backup.log 2>&1
```

Test a restore drill safely without touching live data:

```sh
BACKUP_DIR=/opt/wasla/backups /opt/wasla/current/ops/restore-db.sh --verify-only
```

## Uptime Kuma Discord alerting (VM)

`uptime-kuma` is bound to `127.0.0.1:3001` only (never exposed publicly). Access it over an SSH tunnel (`ssh -L 3001:127.0.0.1:3001 deploy@<vm>`) and configure:

1. **Notification channel:** Settings -> Notifications -> Setup Notification -> **Discord**, paste the team's Discord Webhook URL (never store the webhook URL in git), click **Test**.
2. **Monitors:**
   - `Core Health`: HTTP(s) `http://core:3000/health` (60s interval, retries 2)
   - `Auth Health`: HTTP(s) `http://auth:3000/auth/health` (60s interval, retries 2)
   - `Public HTTPS Website`: HTTP(s) `https://<DOMAIN>/` (60s interval, cert expiry alert enabled)
3. Attach the Discord notification channel to all monitors.
