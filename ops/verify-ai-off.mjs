#!/usr/bin/env node
/**
 * KAN-34: Verifies that the main clinical flows keep working through the
 * Traefik gateway when the AI service is stopped/unreachable, and that AI
 * endpoints degrade gracefully (503 AI_UNAVAILABLE) without affecting core.
 *
 * Usage:
 *   BASE_URL=http://localhost:8080 node ops/verify-ai-off.mjs
 */
import assert from 'node:assert/strict';

const BASE_URL = (process.env.BASE_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'demo-password';

async function api(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json };
}

function expectStatus(res, expected, label) {
  assert.equal(
    res.status,
    expected,
    `${label}: expected HTTP ${expected}, got ${res.status} (${JSON.stringify(res.body)})`,
  );
}

function cairoDay(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const byType = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

async function main() {
  console.log(`Verifying main flows with AI service stopped against ${BASE_URL} ...`);

  // 1. Auth health
  expectStatus(await api('/auth/health'), 200, 'GET /auth/health');

  // 2. Patient registers, verifies phone (simulated SMS), logs in
  const suffix = String(Date.now()).slice(-8);
  const phone = `+2011${suffix}`;
  const reg = await api('/auth/register', {
    method: 'POST',
    body: { name: 'AI-Off Test Patient', phone, password: 'ai-off-password-1' },
  });
  expectStatus(reg, 201, 'POST /auth/register');
  assert.ok(reg.body?.simulatedCode, 'register should return simulatedCode');

  expectStatus(
    await api('/auth/verify-phone', {
      method: 'POST',
      body: { phone, code: reg.body.simulatedCode },
    }),
    204,
    'POST /auth/verify-phone',
  );

  const patientLogin = await api('/auth/login', {
    method: 'POST',
    body: { phone, password: 'ai-off-password-1' },
  });
  expectStatus(patientLogin, 200, 'POST /auth/login');
  const patientToken = patientLogin.body.token;
  assert.ok(patientToken, 'patient login must return token');

  // 3. Staff logins (demo accounts from seed)
  const recLogin = await api('/auth/staff/login', {
    method: 'POST',
    body: { email: 'receptionist@wasla.test', password: DEMO_PASSWORD },
  });
  expectStatus(recLogin, 200, 'receptionist login');
  const recToken = recLogin.body.token;

  const docLogin = await api('/auth/staff/login', {
    method: 'POST',
    body: { email: 'doctor@wasla.test', password: DEMO_PASSWORD },
  });
  expectStatus(docLogin, 200, 'doctor login');
  const docToken = docLogin.body.token;
  const doctorId = docLogin.body.user.id;

  const adminLogin = await api('/auth/staff/login', {
    method: 'POST',
    body: { email: 'admin@wasla.test', password: DEMO_PASSWORD },
  });
  expectStatus(adminLogin, 200, 'admin login');
  const adminToken = adminLogin.body.token;

  // 4. Patient browses departments -> doctors -> free slots
  const departments = await api('/departments?kind=CLINICAL', { token: patientToken });
  expectStatus(departments, 200, 'GET /departments?kind=CLINICAL');
  assert.ok(Array.isArray(departments.body) && departments.body.length > 0, 'clinical departments exist');

  const docClinics = await api('/me/clinics', { token: docToken });
  expectStatus(docClinics, 200, 'doctor GET /me/clinics');
  assert.ok(Array.isArray(docClinics.body) && docClinics.body.length > 0, 'doctor has assigned clinic');
  const clinicId = docClinics.body[0].id;

  const slots = await api(`/doctors/${doctorId}/slots`, { token: patientToken });
  expectStatus(slots, 200, 'GET /doctors/:doctorId/slots');
  assert.ok(Array.isArray(slots.body) && slots.body.length > 0, 'doctor has open slots');

  // Prefer a slot on today's Cairo day so check-in -> call-next -> complete runs end-to-end.
  const today = cairoDay(new Date());
  const todaySlot = slots.body.find(
    (s) => (s.clinicId === clinicId || s.clinic?.id === clinicId) && cairoDay(new Date(s.startsAt)) === today,
  );
  const chosenSlot = todaySlot ?? slots.body[0];

  // 5. Patient books appointment & views appointments + journey
  const booked = await api('/appointments', {
    method: 'POST',
    token: patientToken,
    body: { slotId: chosenSlot.id },
  });
  expectStatus(booked, 201, 'POST /appointments');
  const appointmentId = booked.body.id;

  const myAppts = await api('/me/appointments', { token: patientToken });
  expectStatus(myAppts, 200, 'GET /me/appointments');
  assert.ok(
    Array.isArray(myAppts.body) && myAppts.body.some((a) => a.id === appointmentId),
    'booked appointment appears in upcoming list',
  );

  const journeyBooked = await api(`/appointments/${appointmentId}/journey`, { token: patientToken });
  expectStatus(journeyBooked, 200, 'GET /appointments/:id/journey (BOOKED)');
  assert.equal(journeyBooked.body.stage, 'BOOKED');

  // 6. If the slot is on today's Cairo day, run check-in -> queue -> call-next -> notes -> complete
  if (todaySlot) {
    const checkedIn = await api(`/appointments/${appointmentId}/check-in`, {
      method: 'POST',
      token: recToken,
    });
    expectStatus(checkedIn, 200, 'POST /appointments/:id/check-in');

    const queuePos = await api(`/appointments/${appointmentId}/queue-position`, {
      token: patientToken,
    });
    expectStatus(queuePos, 200, 'GET /appointments/:id/queue-position');

    const clinicQueue = await api(`/clinics/${clinicId}/queue`, { token: docToken });
    expectStatus(clinicQueue, 200, 'GET /clinics/:clinicId/queue');

    // Finish any previously in-consultation visit for this doctor before calling next.
    const activeVisit = (clinicQueue.body?.inConsultation ?? []).find(
      (item) => item.doctorId === doctorId,
    );
    if (activeVisit) {
      expectStatus(
        await api(`/appointments/${activeVisit.appointmentId}/complete`, {
          method: 'POST',
          token: docToken,
        }),
        200,
        'complete prior active visit',
      );
    }

    const called = await api('/doctors/me/queue/call-next', {
      method: 'POST',
      token: docToken,
      body: { clinicId },
    });
    expectStatus(called, 200, 'POST /doctors/me/queue/call-next');
    const calledId = called.body.id;

    expectStatus(
      await api(`/appointments/${calledId}/notes`, {
        method: 'PUT',
        token: docToken,
        body: {
          baseVersion: 0,
          clinicalNotes: 'Routine follow-up completed while AI service is disabled.',
          patientSummary: 'Your visit is complete. Follow standard care instructions.',
        },
      }),
      200,
      'PUT /appointments/:id/notes',
    );

    expectStatus(
      await api(`/appointments/${calledId}/complete`, {
        method: 'POST',
        token: docToken,
      }),
      200,
      'POST /appointments/:id/complete',
    );

    if (calledId === appointmentId) {
      const summary = await api(`/appointments/${appointmentId}/summary`, { token: patientToken });
      expectStatus(summary, 200, 'GET /appointments/:id/summary');
      assert.ok(summary.body.summary, 'patient summary available after completion');

      const journeyDone = await api(`/appointments/${appointmentId}/journey`, { token: patientToken });
      expectStatus(journeyDone, 200, 'GET /appointments/:id/journey (DONE)');
      assert.equal(journeyDone.body.stage, 'DONE');
    }
    console.log('Full visit lifecycle (book -> check-in -> call-next -> notes -> complete) passed with AI off.');
  } else {
    console.log('No remaining today-Cairo slots; verified booking, appointments, and journey with AI off.');
  }

  // 7. Admin endpoints work, and AI chatbot degrades gracefully with 503 AI_UNAVAILABLE
  expectStatus(await api('/admin/departments', { token: adminToken }), 200, 'GET /admin/departments');

  const chatbot = await api('/admin/chatbot/messages', {
    method: 'POST',
    token: adminToken,
    body: { question: 'What are the hospital visiting hours?' },
  });
  expectStatus(chatbot, 503, 'POST /admin/chatbot/messages while AI is stopped');
  assert.equal(chatbot.body?.error?.code, 'AI_UNAVAILABLE');

  // 8. Core stays healthy after AI failure
  expectStatus(await api('/me/appointments', { token: patientToken }), 200, 'core still responsive');

  console.log('AI-off degradation verification PASSED.');
}

main().catch((err) => {
  console.error('AI-off degradation verification FAILED:', err);
  process.exit(1);
});
