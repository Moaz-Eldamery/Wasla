import { QueryClient } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App.tsx'
import { session, type ScheduleSlot } from '../../lib/api.ts'
import { Providers } from '../../Providers.tsx'
import { clinic, emptyQueue, fakeGateway, NOW, receptionist } from '../../test-fixtures.ts'
import { setLanguage } from '../../translations/i18n.ts'

const rania = { id: 'doctor-1', name: 'Dr. Rania Mostafa' }
const doctors = [{ ...rania, clinics: [clinic] }]

/** A slot on `day` (Cairo) at `time` (Cairo, winter: UTC+2), 15 minutes long. */
function slot(id: string, day: string, time: string, overrides: Partial<ScheduleSlot> = {}): ScheduleSlot {
  const [h, m] = time.split(':').map(Number)
  const [y, mo, d] = day.split('-').map(Number)
  const start = new Date(Date.UTC(y, mo - 1, d, h - 2, m))
  return {
    id,
    clinicId: clinic.id,
    doctor: rania,
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + 15 * 60_000).toISOString(),
    status: 'OPEN',
    reason: null,
    appointment: null,
    ...overrides,
  }
}

function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Providers queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <App />
      </Providers>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  Element.prototype.scrollIntoView = vi.fn()
  session.token = 'receptionist-token'
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await setLanguage('en')
})

describe('Receptionist: doctor schedules', () => {
  it("shows the week's slots and cancels a booked one with a reason the patient sees", async () => {
    const booked = slot('slot-booked', '2026-11-07', '10:30', {
      appointment: { id: 'appt-1', status: 'BOOKED', patient: { id: 'p-1', name: 'Mona Adel' } },
    })
    const week = [slot('slot-free', '2026-11-06', '11:00'), slot('slot-blocked', '2026-11-06', '11:15', { status: 'BLOCKED', reason: 'Staff meeting' }), booked]
    const calls = fakeGateway({
      'GET /auth/me': () => ({ body: receptionist }),
      'GET /me/clinics': () => ({ body: [clinic] }),
      'GET /departments/cardiology/doctors': () => ({ body: doctors }),
      'GET /clinics/clinic-3/slots': (url) => {
        expect(url.searchParams.get('from')).toBe('2026-11-06')
        expect(url.searchParams.get('to')).toBe('2026-11-12')
        return { body: week }
      },
      'POST /slots/slot-booked/cancel': () => ({ body: { ...booked, status: 'CANCELLED', reason: 'Doctor is away', appointment: null } }),
    })

    renderAt('/reception/schedule')

    expect(await screen.findByRole('heading', { name: 'Doctor schedules' })).toBeInTheDocument()
    expect(await screen.findByText('Mona Adel')).toBeInTheDocument()
    expect(screen.getByText('Staff meeting')).toBeInTheDocument()
    expect(screen.getByText('1 free · 1 booked this week')).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Change slot 10:30–10:45 with Dr. Rania Mostafa' }))
    expect(screen.queryByRole('menuitem', { name: 'Block slot' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: 'Cancel slot' }))

    const dialog = await screen.findByRole('dialog', { name: 'Cancel this slot?' })
    expect(within(dialog).getByText(/Mona Adel has booked this slot/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Cancel slot' }))
    expect(within(dialog).getByText('Give a reason.')).toBeInTheDocument()
    await user.type(within(dialog).getByRole('textbox', { name: 'Reason' }), 'Doctor is away')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel slot' }))

    expect(await screen.findByText('The slot is cancelled.')).toBeInTheDocument()
    const cancel = calls.find((c) => c.method === 'POST' && c.path === '/slots/slot-booked/cancel')
    expect(JSON.parse(cancel!.init.body as string)).toEqual({ reason: 'Doctor is away' })
  })

  it('adds a run of slots for the clinic doctor on the days of the week on screen', async () => {
    const calls = fakeGateway({
      'GET /auth/me': () => ({ body: receptionist }),
      'GET /me/clinics': () => ({ body: [clinic] }),
      'GET /departments/cardiology/doctors': () => ({ body: doctors }),
      'GET /clinics/clinic-3/slots': () => ({ body: [] }),
      'POST /clinics/clinic-3/slots': () => ({ status: 201, body: { created: [slot('new', '2026-11-07', '09:00')], skipped: 2 } }),
    })

    renderAt('/reception/schedule')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Add slots' }))

    const dialog = await screen.findByRole('dialog', { name: 'Add slots' })
    // The only doctor of the clinic is picked already; every day of the week is ticked.
    expect(within(dialog).getByText('16 slots a day, 112 in all.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('checkbox', { name: /Fri 6 Nov/ }))
    expect(within(dialog).getByText('16 slots a day, 96 in all.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Add slots' }))

    expect(await screen.findByText('Slots added: 1. Left out (past or overlapping): 2.')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST' && c.path === '/clinics/clinic-3/slots')
    expect(JSON.parse(post!.init.body as string)).toEqual({
      doctorId: 'doctor-1',
      days: ['2026-11-07', '2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12'],
      startTime: '09:00',
      endTime: '13:00',
      slotMinutes: 15,
    })
  })
})

describe('Receptionist: walk-in patient', () => {
  it('registers the patient, books a free time today, checks them in and shows the ticket', async () => {
    const free = slot('slot-now', '2026-11-06', '10:15')
    const today = [
      slot('slot-over', '2026-11-06', '09:00'),
      free,
      slot('slot-taken', '2026-11-06', '11:00', { appointment: { id: 'x', status: 'BOOKED', patient: { id: 'p', name: 'Someone' } } }),
    ]
    const calls = fakeGateway({
      'GET /auth/me': () => ({ body: receptionist }),
      'GET /me/clinics': () => ({ body: [clinic] }),
      'GET /clinics/clinic-3/appointments': () => ({ body: [] }),
      'GET /clinics/clinic-3/queue': () => ({ body: emptyQueue }),
      'POST /auth/walk-in-patients': () => ({ status: 201, body: { patient: { id: 'patient-new', name: 'Samir Fouad', phone: '+201012345678' }, existing: false } }),
      'GET /clinics/clinic-3/slots': () => ({ body: today }),
      'POST /clinics/clinic-3/walk-ins': () => ({
        status: 201,
        body: {
          appointment: {
            id: 'appt-new',
            status: 'CHECKED_IN',
            startsAt: free.startsAt,
            endsAt: free.endsAt,
            patient: { id: 'patient-new', name: 'Samir Fouad' },
            doctor: rania,
            clinic,
            bookedAt: NOW.toISOString(),
            checkedInAt: NOW.toISOString(),
          },
          queueNumber: 3,
          peopleAhead: 2,
        },
      }),
    })
    const print = vi.fn()
    vi.stubGlobal('print', print)

    renderAt('/reception')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Walk-in patient' }))

    const dialog = await screen.findByRole('dialog', { name: 'Walk-in patient' })
    await user.type(within(dialog).getByRole('textbox', { name: 'Full name' }), 'Samir Fouad')
    await user.type(within(dialog).getByRole('textbox', { name: 'Mobile number' }), '0101234567')
    await user.click(within(dialog).getByRole('button', { name: 'Next' }))
    expect(within(dialog).getByText(/Enter an Egyptian mobile number/)).toBeInTheDocument()
    await user.type(within(dialog).getByRole('textbox', { name: 'Mobile number' }), '8')
    await user.click(within(dialog).getByRole('button', { name: 'Next' }))

    expect(await within(dialog).findByText(/Samir Fouad is registered/)).toBeInTheDocument()
    const register = calls.find((c) => c.path === '/auth/walk-in-patients')
    expect(JSON.parse(register!.init.body as string)).toEqual({ name: 'Samir Fouad', phone: '+201012345678' })

    // Only the slot that has started but not ended, and that nobody holds, is offered.
    const times = await within(dialog).findAllByRole('button', { name: /–/ })
    expect(times.map((b) => b.textContent)).toEqual(['10:15–10:30'])
    await user.click(times[0])
    await user.click(within(dialog).getByRole('button', { name: 'Book and check in' }))

    expect(await within(dialog).findByText('People ahead of you: 2')).toBeInTheDocument()
    expect(screen.getByText('Samir Fouad is booked and checked in.')).toBeInTheDocument()
    expect(within(dialog).getByText('3', { selector: 'p.tabular' })).toBeInTheDocument()
    const book = calls.find((c) => c.path === '/clinics/clinic-3/walk-ins')
    expect(JSON.parse(book!.init.body as string)).toEqual({ patientId: 'patient-new', slotId: 'slot-now' })

    await user.click(within(dialog).getByRole('button', { name: 'Print ticket' }))
    expect(print).toHaveBeenCalled()
  })
})
