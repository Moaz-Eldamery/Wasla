import { QueryClient } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import { session, type TestOrder, type User } from './lib/api.ts'
import { Providers } from './Providers.tsx'
import {
  adminDepartments,
  appointment,
  auditEntry,
  clinic,
  fakeGateway,
  NOW,
  receptionist,
  staffList,
  statistics,
} from './test-fixtures.ts'
import { setLanguage } from './translations/i18n.ts'

// KAN-31: every screen, in English and in Arabic, checked with axe. Colour
// contrast needs a real browser to measure, so jsdom can't check it here.
const everyRole: User = { ...receptionist, id: 'staff-all', roles: ['RECEPTIONIST', 'DOCTOR', 'LAB', 'ADMIN'] }
const labClinic = { ...clinic, id: 'lab-c1', name: { en: 'Main Lab', ar: 'المختبر الرئيسي' } }

const SCREENS: { path: string; heading: RegExp }[] = [
  { path: '/reception', heading: /Today's appointments|مواعيد اليوم/ },
  { path: '/reception/schedule', heading: /Doctor schedules|جداول الأطباء/ },
  { path: '/reception/referrals', heading: /Referrals to book|تحويلات بانتظار الحجز/ },
  { path: '/reception/absences', heading: /Doctor away|طبيب غائب/ },
  { path: '/doctor', heading: /./ },
  { path: '/lab', heading: /Lab worklist|./ },
  { path: '/admin/statistics', heading: /./ },
  { path: '/admin/staff', heading: /./ },
  { path: '/admin/hospital', heading: /./ },
  { path: '/admin/audit', heading: /./ },
  { path: '/admin/assistant', heading: /./ },
  { path: '/admin/approvals', heading: /Approvals|الموافقات/ },
]

function gateway(user: User | null) {
  const karim = appointment('10:00', 'Karim Fathy', 'CHECKED_IN')
  const mona = appointment('10:30', 'Mona Adel')
  return fakeGateway({
    'GET /auth/me': () => (user ? { body: user } : { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'No session' } } }),
    'GET /me/clinics': () => ({ body: [clinic, labClinic] }),
    'GET /clinics/clinic-3/appointments': () => ({ body: [karim, mona] }),
    'GET /clinics/clinic-3/queue': () => ({
      body: {
        clinicId: clinic.id,
        inConsultation: [],
        waiting: [
          { appointmentId: karim.id, patientName: 'Karim Fathy', doctorId: 'doctor-1', doctorName: 'Dr. Rania Mostafa', checkedInAt: '2026-11-06T07:55:00Z', startedAt: null, movedUpAt: null, moveUpReason: null },
        ],
      },
    }),
    'GET /clinics/clinic-3/slots': () => ({ body: [] }),
    [`GET /departments/${clinic.departmentId}/doctors`]: () => ({ body: [{ id: 'doctor-1', name: 'Dr. Rania Mostafa', clinics: [clinic] }] }),
    'GET /departments': () => ({ body: [] }),
    'GET /doctors/me/appointments': () => ({ body: [karim] }),
    'GET /doctors/me/to-do': () => ({ body: { resultsToReview: [], notesToFinish: [], followUps: [] } }),
    'GET /lab/tests': () => ({ body: [] }),
    'GET /referrals': () => ({ body: [] }),
    'GET /admin/approvals': () => ({ body: [] }),
    'GET /clinics/clinic-3/absences': () => ({ body: { absences: [], toMove: [] } }),
    'GET /admin/departments': () => ({ body: adminDepartments() }),
    'GET /admin/statistics': () => ({ body: statistics() }),
    'GET /auth/staff': () => ({ body: staffList }),
    'GET /admin/audit-log': () => ({ body: { entries: [auditEntry('e1')], nextCursor: null } }),
  })
}

function renderAt(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Providers queryClient={queryClient}>
        <App />
      </Providers>
    </MemoryRouter>,
  )
}

/** Serious and critical axe findings, written so a failure says what and where. */
async function seriousViolations(): Promise<string[]> {
  const result = await axe.run(document.body, {
    rules: { 'color-contrast': { enabled: false } },
    resultTypes: ['violations'],
  })
  return result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await setLanguage('en')
})

describe('Accessibility (axe) and Arabic, every screen', () => {
  for (const lang of ['en', 'ar'] as const) {
    it(`the login page has no serious issues (${lang})`, async () => {
      await setLanguage(lang)
      session.token = null
      gateway(null)
      renderAt('/login')
      await screen.findAllByRole('heading')
      expect(await seriousViolations()).toEqual([])
      expect(document.documentElement.dir).toBe(lang === 'ar' ? 'rtl' : 'ltr')
    })

    for (const { path, heading } of SCREENS) {
      it(`${path} has no serious issues (${lang})`, async () => {
        await setLanguage(lang)
        session.token = 'token'
        gateway(everyRole)
        renderAt(path)
        await screen.findAllByRole('heading', { name: heading })
        // Let the page's requests settle before checking.
        await waitFor(() => expect(document.querySelector('[aria-busy="true"], .MuiSkeleton-root')).toBeNull())
        expect(await seriousViolations()).toEqual([])
        expect(document.documentElement.dir).toBe(lang === 'ar' ? 'rtl' : 'ltr')
      })
    }
  }
})

describe('Keyboard only (KAN-31)', () => {
  it("reaches the receptionist's actions with Tab", async () => {
    session.token = 'token'
    gateway(everyRole)
    renderAt('/reception')
    await screen.findByRole('button', { name: 'Check in Mona Adel' })
    const user = userEvent.setup()

    const reached = new Set<string>()
    for (let i = 0; i < 60; i++) {
      await user.tab()
      const el = document.activeElement as HTMLElement | null
      if (el) reached.add(el.getAttribute('aria-label') ?? el.textContent ?? '')
    }
    expect(reached).toContain('Check in Mona Adel')
    expect(reached).toContain('Mark Karim Fathy as a no-show')
    expect(reached).toContain('Walk-in patient')
  })

  it("opens the lab's file picker from the keyboard", async () => {
    const cbc: TestOrder = {
      id: 't1', appointmentId: 'a1', patientName: 'Mona Adel', testName: 'Complete blood count', clinic: labClinic,
      status: 'IN_PROGRESS', orderedByName: 'Dr. Rania Mostafa', orderedAt: NOW.toISOString(), urgent: false, urgentReason: null,
    }
    session.token = 'token'
    fakeGateway({
      'GET /auth/me': () => ({ body: everyRole }),
      'GET /me/clinics': () => ({ body: [labClinic] }),
      'GET /lab/tests': () => ({ body: [cbc] }),
    })
    const pick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    renderAt('/lab')
    const user = userEvent.setup()

    await user.click(await screen.findByRole('tab', { name: /In progress/ }))
    await user.click(screen.getByRole('button', { name: /Complete blood count/ }))
    const choose = await screen.findByRole('button', { name: 'choose a file' })
    choose.focus()
    await user.keyboard('{Enter}')
    expect(pick).toHaveBeenCalled()
    fireEvent.blur(choose)
  })
})
