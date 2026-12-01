#!/usr/bin/env node
/**
 * KAN-35: Automated repository & Compose security verification.
 *
 * Checks:
 *   1. No real .env files or secret/private-key patterns are tracked in git.
 *   2. Internal services (postgres, minio, auth, core, ai) publish zero host ports.
 *   3. Uptime Kuma binds strictly to 127.0.0.1 (localhost-only).
 *   4. Internal Docker networks (data, ai) have `internal: true`.
 *   5. Production Compose overlay enforces HTTP -> HTTPS redirect and TLS on all
 *      public routers.
 *
 * Usage:
 *   node ops/verify-security.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const INTERNAL_SERVICES = ['postgres', 'minio', 'auth', 'core', 'ai'];

const SECRET_PATTERNS = [
  { name: 'Anthropic API key', regex: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'Google API key', regex: /AIza[0-9A-Za-z_-]{35}/ },
  { name: 'GitHub PAT', regex: /ghp_[A-Za-z0-9]{36}/ },
  { name: 'AWS access key', regex: /AKIA[0-9A-Z]{16}/ },
  { name: 'Private key block', regex: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'Discord webhook URL', regex: /https:\/\/discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+/ },
];

function checkGitSecrets() {
  const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);

  for (const file of tracked) {
    const base = file.split('/').pop() ?? '';
    if ((base === '.env' || base.startsWith('.env.')) && base !== '.env.example') {
      assert.fail(`Tracked env file must not be in git: ${file}`);
    }
  }

  for (const file of tracked) {
    // Skip binary assets and this verifier's own regex definitions.
    if (file === 'ops/verify-security.mjs' || /\.(png|jpe?g|gif|ico|pdf|docx|woff2?)$/i.test(file)) {
      continue;
    }
    let content;
    try {
      content = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const { name, regex } of SECRET_PATTERNS) {
      if (regex.test(content)) {
        assert.fail(`Potential ${name} found in tracked file: ${file}`);
      }
    }
  }
  console.log(`Checked ${tracked.length} tracked git files: no committed .env or real secrets found.`);
}

function checkComposeIsolation() {
  const base = parse(readFileSync('docker-compose.yml', 'utf8'));
  const prod = parse(readFileSync('docker-compose.production.yml', 'utf8'));

  for (const svc of INTERNAL_SERVICES) {
    assert.equal(
      base.services?.[svc]?.ports,
      undefined,
      `docker-compose.yml must not publish ports for internal service "${svc}"`,
    );
    assert.equal(
      prod.services?.[svc]?.ports,
      undefined,
      `docker-compose.production.yml must not publish ports for internal service "${svc}"`,
    );
  }

  const kumaPorts = base.services?.['uptime-kuma']?.ports ?? [];
  assert.ok(kumaPorts.length > 0, 'uptime-kuma should declare localhost port binding');
  for (const binding of kumaPorts) {
    assert.ok(
      String(binding).startsWith('127.0.0.1:'),
      `uptime-kuma port must bind to 127.0.0.1 only, got: ${binding}`,
    );
  }

  assert.equal(base.networks?.data?.internal, true, 'network "data" must be internal: true');
  assert.equal(base.networks?.ai?.internal, true, 'network "ai" must be internal: true');

  const gwCmd = (prod.services?.gateway?.command ?? []).join(' ');
  assert.ok(
    gwCmd.includes('--entrypoints.web.http.redirections.entrypoint.to=websecure'),
    'production gateway must redirect HTTP to websecure',
  );
  assert.ok(
    gwCmd.includes('--entrypoints.web.http.redirections.entrypoint.scheme=https'),
    'production gateway must redirect HTTP to https scheme',
  );
  assert.ok(
    gwCmd.includes('--certificatesresolvers.wasla.acme.email='),
    'production gateway must configure ACME TLS certificate resolver',
  );

  for (const svc of ['auth', 'core', 'dashboard']) {
    const labels = (prod.services?.[svc]?.labels ?? []).join('\n');
    assert.ok(labels.includes('.tls=true'), `production ${svc} router must enable TLS`);
    assert.ok(
      labels.includes('.entrypoints=websecure'),
      `production ${svc} router must use websecure entrypoint`,
    );
  }

  console.log('Verified Compose port isolation, internal networks, and production HTTPS-only TLS.');
}

checkGitSecrets();
checkComposeIsolation();
console.log('Security verification PASSED.');
