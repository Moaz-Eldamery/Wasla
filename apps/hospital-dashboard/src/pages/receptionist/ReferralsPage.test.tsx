import { QueryClient } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App.tsx'
import { session, type Referral } from '../../lib/api.ts'
import { Providers } from '../../Providers.tsx'
import { clinic, fakeGateway, NOW, receptionist } from '../../test-fixtures.ts'
import { setLanguage } from '../../translations/i18n.ts'

function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Providers queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <App />
      </Providers>
    </MemoryRouter>,
  )
}

const referral: Referral = {
  id: 'ref-1',
  appointmentId: 'visit-im',
  patient: { id: 'p1', name: 'Mona Adel' },
  fromDoctor: { id: 'doc-im', name: 'Dr. Omar Said' },
  fromDepartment: { en: 'Internal Medicine', ar: 'الباطنة' },
  toDepartment: { id: clinic.departmentId, name: { en: 'Cardiology', ar: 'القلب' } },
  reason: null,
  status: 'PENDING',
  createdAt: '2026-11-05T09:00:00Z',
  bookedAppointment: null,
}

const slot = (id: string, startsAt: string, booked = false) => ({
  id,
  clinicId: clinic.id,
  doctor: { id: 'doctor-1', name: 'Dr. Rania Mostafa' },
  startsAt,
  endsAt: new Date(Date.parse(startsAt) + 15 * 60_000).toISOString(),
  status: 'OPEN',
  reason: null,
  appointment: booked ? { id: 'x', status: 'BOOKED', patient: { id: 'p9', name: 'Someone' } } : null,
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  session.token = 'receptionist-token'
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await setLanguage('en')
})

describe('Receptionist: referrals to book (KAN-58)', () => {
  it('lists a pending referral without its reason and books one of the free slots', async () => {
    let pending = [referral]
    const calls = fakeGateway({
      'GET /auth/me': () => ({ body: receptionist }),
      'GET /me/clinics': () => ({ body: [clinic] }),
      'GET /referrals': () => ({ body: pending }),
      'GET /clinics/clinic-3/slots': () => ({
        body: [
          slot('past', '2026-11-06T07:00:00Z'), // 09:00 today, already over
          slot('taken', '2026-11-07T08:00:00Z', true),
          slot('free', '2026-11-07T08:30:00Z'),
        ],
      }),
      'POST /referrals/ref-1/book': () => {
        pending = []
        return {
          status: 201,
          body: { id: 'new-appt', status: 'BOOKED', startsAt: '2026-11-07T08:30:00Z', endsAt: '2026-11-07T08:45:00Z', patient: referral.patient, doctor: { id: 'doctor-1', name: 'Dr. Rania Mostafa' }, clinic, bookedAt: NOW.toISOString(), checkedInAt: null, startedAt: null, completedAt: null, cancelReason: null, noShowReason: null },
        }
      },
    })
    renderAt('/reception/referrals')
    const user = userEvent.setup()

    expect(await screen.findByRole('heading', { name: 'Referrals to book' })).toBeInTheDocument()
    expect(await screen.findByText(/From Dr. Omar Said, Internal Medicine/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Book a visit for Mona Adel' }))
    const dialog = await screen.findByRole('dialog', { name: 'Book a visit for Mona Adel' })
    // Only the free, future slot is offered.
    const options = await within(dialog).findAllByRole('radio')
    expect(options).toHaveLength(1)
    await user.click(options[0])
    await user.click(within(dialog).getByRole('button', { name: 'Book this time' }))

    expect(await screen.findByText(/Mona Adel is booked for/)).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST' && c.path === '/referrals/ref-1/book')
    expect(JSON.parse(String(post!.init.body))).toEqual({ slotId: 'free' })
    await waitFor(() => expect(screen.getByText('No referrals are waiting.')).toBeInTheDocument())
  })

  it('is one of the reception tabs', async () => {
    fakeGateway({
      'GET /auth/me': () => ({ body: receptionist }),
      'GET /me/clinics': () => ({ body: [clinic] }),
      'GET /referrals': () => ({ body: [] }),
    })
    renderAt('/reception/referrals')
    const nav = await screen.findByRole('navigation', { name: 'Reception screens' })
    expect(within(nav).getByRole('link', { name: 'Referrals' })).toHaveAttribute('aria-current', 'page')
    expect(await screen.findByText('No referrals are waiting.')).toBeInTheDocument()
  })
})
