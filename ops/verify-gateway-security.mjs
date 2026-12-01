#!/usr/bin/env node
/**
 * KAN-35: Live behavioral security tests against the running Traefik gateway.
 *
 * Attacks the live stack through BASE_URL (default http://localhost:8080) and
 * verifies:
 *   1. Unauthenticated spoofed X-User-* ADMIN headers are stripped & rejected (401).
 *   2. A logged-in PATIENT sending forged X-User-Type=STAFF / X-User-Roles=ADMIN
 *      headers cannot escalate privileges (Traefik strips forged headers, core
 *      returns 403 FORBIDDEN).
 *   3. Untrusted CORS Origin is not echoed in Access-Control-Allow-Origin.
 *   4. Oversized request bodies (> 11 MB) are rejected by Traefik body-limit (413).
 *
 * Usage:
 *   BASE_URL=http://localhost:8080 node ops/verify-gateway-security.mjs
 */
import assert from 'node:assert/strict';

const BASE_URL = (process.env.BASE_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const DEMO_PHONE = process.env.DEMO_PHONE ?? '+201000000006';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'demo-password';
const FAKE_ADMIN_UUID = '00000000-0000-4000-8000-000000000001';

async function main() {
  console.log(`Running live gateway behavioral security attacks against ${BASE_URL} ...`);

  // 1. Unauthenticated caller spoofing X-User-* ADMIN headers
  const spoofUnauth = await fetch(`${BASE_URL}/admin/departments`, {
    headers: {
      'X-User-Id': FAKE_ADMIN_UUID,
      'X-User-Type': 'STAFF',
      'X-User-Roles': 'ADMIN',
    },
  });
  assert.equal(
    spoofUnauth.status,
    401,
    `Spoofed unauthenticated ADMIN headers must return 401, got ${spoofUnauth.status}`,
  );
  console.log('PASS: Unauthenticated spoofed X-User-* ADMIN headers rejected with 401.');

  // 2. Authenticated PATIENT attempting header-injection privilege escalation to ADMIN
  const loginRes = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: DEMO_PHONE, password: DEMO_PASSWORD }),
  });
  assert.equal(loginRes.status, 200, `Patient login failed with HTTP ${loginRes.status}`);
  const { token: patientToken } = await loginRes.json();
  assert.ok(patientToken, 'Patient login must return a session token');

  const spoofPatient = await fetch(`${BASE_URL}/admin/departments`, {
    headers: {
      Authorization: `Bearer ${patientToken}`,
      'X-User-Id': FAKE_ADMIN_UUID,
      'X-User-Type': 'STAFF',
      'X-User-Roles': 'ADMIN',
    },
  });
  assert.equal(
    spoofPatient.status,
    403,
    `Patient with forged ADMIN headers must be refused with 403, got ${spoofPatient.status}`,
  );
  console.log('PASS: Authenticated patient forging X-User-Roles=ADMIN refused with 403.');

  // 3. Untrusted CORS origin is not allowed
  const evilOrigin = 'https://evil-attacker.example';
  const corsRes = await fetch(`${BASE_URL}/auth/health`, {
    headers: { Origin: evilOrigin },
  });
  assert.notEqual(
    corsRes.headers.get('access-control-allow-origin'),
    evilOrigin,
    'Gateway must not echo untrusted Origin in Access-Control-Allow-Origin',
  );
  console.log('PASS: Untrusted CORS origin rejected.');

  // 4. Oversized payload (> 11 MB Traefik body-limit) rejected with 413
  const oversized = Buffer.alloc(12 * 1024 * 1024, 'a');
  const dosRes = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: oversized,
  });
  assert.equal(
    dosRes.status,
    413,
    `Payload over 11 MB must be rejected with 413, got ${dosRes.status}`,
  );
  console.log('PASS: Oversized 12 MB payload rejected with 413.');

  console.log('Live gateway behavioral security verification PASSED.');
}

main().catch((err) => {
  console.error('Live gateway behavioral security verification FAILED:', err);
  process.exit(1);
});
