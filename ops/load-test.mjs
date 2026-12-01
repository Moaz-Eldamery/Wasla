#!/usr/bin/env node
/**
 * KAN-34 / NFR-001: 100-user concurrent load test against the Wasla gateway.
 *
 * Keeps 100 virtual users concurrently active across realistic authenticated
 * endpoints and verifies that most requests (>= MIN_UNDER_THRESHOLD_PCT,
 * default 95%) and p95 latency stay under MAX_LATENCY_MS (default 2000 ms).
 *
 * Staggered ramp + think time keeps single-IP aggregate throughput beneath
 * Traefik's per-IP rate limit (average=20/s, burst=50) without weakening it.
 *
 * Usage:
 *   BASE_URL=http://localhost:8080 node ops/load-test.mjs
 */
import { performance } from 'node:perf_hooks';

const BASE_URL = (process.env.BASE_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const USERS = Number(process.env.USERS ?? 100);
const ROUNDS = Number(process.env.ROUNDS ?? 3);
const RAMP_MS = Number(process.env.RAMP_MS ?? 6000);
const THINK_MS = Number(process.env.THINK_MS ?? 6000);
const MAX_LATENCY_MS = Number(process.env.MAX_LATENCY_MS ?? 2000);
const MIN_UNDER_THRESHOLD_PCT = Number(process.env.MIN_UNDER_THRESHOLD_PCT ?? 95);
const DEMO_PHONE = process.env.DEMO_PHONE ?? '+201000000006';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'demo-password';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

async function getPatientToken() {
  const login = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: DEMO_PHONE, password: DEMO_PASSWORD }),
  });
  if (login.ok) {
    const data = await login.json();
    if (data?.token) return data.token;
  }

  // Fall back to registering a synthetic patient if demo seed isn't loaded.
  const phone = `+2012${String(Date.now()).slice(-8)}`;
  const password = 'load-test-password-1';
  const reg = await fetch(`${BASE_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Load Test Patient', phone, password }),
  });
  if (!reg.ok) {
    throw new Error(`Failed to register load-test patient: HTTP ${reg.status}`);
  }
  const { simulatedCode } = await reg.json();
  const verify = await fetch(`${BASE_URL}/auth/verify-phone`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, code: simulatedCode }),
  });
  if (!verify.ok) {
    throw new Error(`Failed to verify load-test patient: HTTP ${verify.status}`);
  }
  const retry = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, password }),
  });
  if (!retry.ok) {
    throw new Error(`Failed to log in load-test patient: HTTP ${retry.status}`);
  }
  const data = await retry.json();
  return data.token;
}

const ENDPOINTS = ['/departments?kind=CLINICAL', '/me/appointments', '/auth/me'];

async function runUser(userIndex, token, results) {
  // Stagger user start across RAMP_MS so all USERS overlap without a single-IP spike.
  const initialDelay = Math.floor((userIndex / USERS) * RAMP_MS);
  await sleep(initialDelay);

  for (let round = 0; round < ROUNDS; round++) {
    const path = ENDPOINTS[(userIndex + round) % ENDPOINTS.length];
    const start = performance.now();
    try {
      const res = await fetch(`${BASE_URL}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      await res.arrayBuffer();
      const elapsed = performance.now() - start;
      results.latencies.push(elapsed);
      if (res.status >= 200 && res.status < 300) {
        results.ok += 1;
      } else if (res.status === 429) {
        results.rateLimited += 1;
      } else {
        results.errors += 1;
      }
    } catch {
      const elapsed = performance.now() - start;
      results.latencies.push(elapsed);
      results.errors += 1;
    }

    if (round < ROUNDS - 1) {
      await sleep(THINK_MS);
    }
  }
}

async function main() {
  console.log(
    `Starting load test: ${USERS} concurrent users x ${ROUNDS} rounds against ${BASE_URL} (threshold: < ${MAX_LATENCY_MS} ms)`,
  );
  const token = await getPatientToken();
  const results = { ok: 0, rateLimited: 0, errors: 0, latencies: [] };

  const wallStart = performance.now();
  await Promise.all(Array.from({ length: USERS }, (_, i) => runUser(i, token, results)));
  const wallMs = performance.now() - wallStart;

  const sorted = [...results.latencies].sort((a, b) => a - b);
  const total = sorted.length;
  const underThreshold = sorted.filter((ms) => ms < MAX_LATENCY_MS).length;
  const underPct = total > 0 ? (underThreshold / total) * 100 : 0;

  const summary = {
    users: USERS,
    roundsPerUser: ROUNDS,
    totalRequests: total,
    ok: results.ok,
    rateLimited429: results.rateLimited,
    errors: results.errors,
    wallTimeSeconds: Number((wallMs / 1000).toFixed(2)),
    p50Ms: Number(percentile(sorted, 50).toFixed(1)),
    p90Ms: Number(percentile(sorted, 90).toFixed(1)),
    p95Ms: Number(percentile(sorted, 95).toFixed(1)),
    p99Ms: Number(percentile(sorted, 99).toFixed(1)),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(1)),
    underThresholdPct: Number(underPct.toFixed(2)),
  };

  console.log('Load test summary:', JSON.stringify(summary, null, 2));

  if (results.errors > 0 || results.rateLimited > 0) {
    console.error(
      `Load test FAILED: ${results.errors} errors, ${results.rateLimited} rate-limited (429) responses.`,
    );
    process.exit(1);
  }
  if (underPct < MIN_UNDER_THRESHOLD_PCT || summary.p95Ms >= MAX_LATENCY_MS) {
    console.error(
      `Load test FAILED: ${underPct.toFixed(2)}% under ${MAX_LATENCY_MS} ms (min ${MIN_UNDER_THRESHOLD_PCT}%), p95=${summary.p95Ms} ms.`,
    );
    process.exit(1);
  }

  console.log(
    `Load test PASSED: ${underPct.toFixed(2)}% of requests completed under ${MAX_LATENCY_MS} ms (p95=${summary.p95Ms} ms).`,
  );
}

main().catch((err) => {
  console.error('Load test FAILED:', err);
  process.exit(1);
});
