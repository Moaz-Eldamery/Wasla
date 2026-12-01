# Controlled hot standby (KAN-63)

This optional Compose profile runs duplicate auth/core servers and a PostgreSQL 16 streaming standby. An operator selects one server pair and one database writer. It is a local process-failure profile, approved on 2026-12-01. The default Compose stack stays single-node.

The gateway, Docker host, HA state volume and MinIO remain single points of failure. Host failure protection requires separate hosts, independent storage, external fencing and gateway redundancy. This profile does not provide automatic failover, a quorum or a zero-data-loss guarantee. Do not combine it with `docker-compose.production.yml`; production TLS and multi-host routing require a separate deployment design.

## Start and inspect

Use Docker Compose with support for `!override`/`!reset`, Bash and the repository's Node version. On Windows use Git Bash or WSL. Copy `.env.example` to `.env` and choose credentials, including the dedicated `REPLICATION_DB_PASSWORD`.

```sh
bash ha.sh up
bash ha.sh status
```

The default project is `wasla-ha`; `WASLA_HA_PROJECT` and `WASLA_HA_ENV_FILE` select another project/env file. Networks and volumes are project-scoped, so this can coexist with the normal stack if you choose different gateway/Kuma ports. Bootstrap starts gateway, PostgreSQL, migrations, MinIO and both auth/core pairs. AI and monitoring can be started separately with `bash ha.sh compose up -d ai uptime-kuma`.

`postgres-standby` serves read-only queries and streams the whole PostgreSQL cluster, including Clinical, AI, sessions and database grants. Application and migration URLs use the gateway's internal TCP entry point at port 5432; no database port is published. The replication role can read the entire WAL stream and must be treated as a privileged secret. Only same-network SCRAM replication connections are permitted by the supplied rule. Runtime service grants remain unchanged.

The standby core starts with `BACKGROUND_WORKERS_ENABLED=false`. It leaves outbox events and push jobs for the active core. Running both outbox consumers would lose some live messages for clients on the other process. Live clients reconnect and reload after a server switch; the normal minute refresh remains a fallback.

## Switch the application server

Run one operator command at a time:

```sh
bash ha.sh failover-server
```

This checks both spare servers' health, stops the original pair, persists the standby selection, restarts the standby core with its workers enabled, and recreates gateway routing. Sessions survive in PostgreSQL; clients may see a brief outage and reconnect. Auth checks, identity stripping, request limits and CORS remain in the HA gateway config. There is no automatic switchback.

## Promote the database

Inspect replication before a planned switch. `status` shows receive/replay LSNs and last replay time. On the primary, inspect `pg_stat_replication` and `pg_replication_slots` for connection state, lag and retained WAL. Last transaction time alone does not measure lag on an idle database.

```sh
bash ha.sh failover-database
```

The command writes a durable startup fence for the original primary, disables its restart policy, stops it and verifies that its process is no longer running **before** calling `pg_promote()` on the standby. An unreachable Docker daemon or a primary that cannot be stopped aborts promotion. It then persists the new database target, recreates the gateway and restarts running service pools. The original primary refuses any subsequent startup while its fence exists. Do not remove that fence or bypass its entry point.

Replication is asynchronous: a crash can lose transactions the standby has not received/replayed. The local smoke test waits for its synthetic sentinel to replicate before killing the primary; that result does not imply zero RPO in deployment. The slot's retained WAL is capped at 1 GB; a standby that falls behind beyond available WAL needs a new base backup. Backups and restoration drills remain necessary.

The named `ha-state` volume stores both routing selections and the fence. Preserve it with the database volumes. If a command is interrupted, inspect container roles and state before continuing; never guess which copy is writable. If promotion succeeded before routing state was recorded, keep the old primary stopped/fenced, verify `pg_is_in_recovery() = false` on the promoted node, record `promote-database` through the control helper, and recreate the gateway/pools. A promoted standby refuses startup if its persisted routing state disagrees, so this case fails closed.

## Restore redundancy after a promotion

Do not run bootstrap again or start the old data directory as a primary. `ha.sh up` refuses bootstrap after a recorded database promotion.

1. Keep the former primary fenced and take an operator-managed backup of both data volumes and HA state. Inspect any unreplicated transactions before deciding how to recover them.
2. Provision a **new empty** standby volume and a new replication slot on the promoted writer, using the same PostgreSQL image/version and secured replication credentials. The standby script deliberately refuses to overwrite a nonempty volume.
3. Take a fresh `pg_basebackup --wal-method=stream --write-recovery-conf` from the promoted writer, with that slot and a password file. Update the standby connection host/slot and Compose service mapping to the new writer. The supplied bootstrap script targets the original `postgres` service and is not a failback tool.
4. Verify read-only recovery, streaming state and replay of a fresh synthetic sentinel. Only after those checks should an operator retire/archive the old copy and establish a new failover plan. This profile performs no volume deletion, rewind or automatic failback.

See PostgreSQL's [standby setup](https://www.postgresql.org/docs/16/warm-standby.html), [base backup](https://www.postgresql.org/docs/16/app-pgbasebackup.html) and [failover requirements](https://www.postgresql.org/docs/16/warm-standby-failover.html). The HA gateway uses Traefik's [file provider](https://doc.traefik.io/traefik/v3.6/reference/routing-configuration/other-providers/file/).

## Repeatable local verification

```sh
bash ha-smoke.sh
```

This refuses an existing `wasla-kan63-smoke` project or its volumes, uses only fake credentials/local requests, creates a fresh cluster, checks read-only replication, opts the passive core out of work, registers a synthetic patient, switches servers, kills the original database, promotes the standby and verifies the existing session plus Clinical/AI data and new writes. It attempts a restart of the fenced primary and requires refusal, then verifies that forged identity headers still receive 401. The exit trap deletes only this dedicated test project's containers/volumes. The test never enables push, calls an AI provider or changes a deployed system.
