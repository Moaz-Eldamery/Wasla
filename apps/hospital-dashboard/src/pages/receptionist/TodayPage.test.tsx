import { QueryClient } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App.tsx'
import { session } from '../../lib/api.ts'
import { Providers } from '../../Providers.tsx'
import { appointment, clinic, fakeGateway, live, NOW, receptionist } from '../../test-fixtures.ts'
import { setLanguage } from '../../translations/i18n.ts'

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

describe('Receptionist: today page', () => {
  it("shows the clinic's day with the now line and checks a patient in", async () => {
    const mona = appointment('10:30', 'Mona Adel')
    const day = [appointment('09:00', 'Omar Nabil', 'COMPLETED'), appointment('10:00', 'Karim Fathy', 'CHECKED_IN'), mona]
    let checkedIn = false
    const calls = fakeGateway({
      'GET /auth/me': () => ({ body: receptionist }),
      'GET /me/clinics': () => ({ body: [clinic] }),
      'GET /clinics/clinic-3/appointments': () => ({
        body: day.map((a) => (a.id === mona.id && checkedIn ? { ...a, status: 'CHECKED_IN' } : a)),
      }),
      'GET /clinics/clinic-3/queue': () => ({
        body: {
          clinicId: clinic.id,
          inConsultation: [],
          waiting: [{ appointmentId: day[1].id, patientName: 'Karim Fathy', doctorId: 'doctor-1', doctorName: 'Dr. Rania Mostafa', checkedInAt: '2026-11-06T07:55:00Z' }],
        },
      }),
      [`POST /appointments/${mona.id}/check-in`]: () => {
        checkedIn = true
        return { body: { ...mona, status: 'CHECKED_IN' } }
      },
    })

    renderAt('/reception')

    expect(await screen.findByRole('heading', { name: "Today's appointments" })).toBeInTheDocument()
    expect(await screen.findByText('Mona Adel')).toBeInTheDocument()
    // The now line sits at 10:24, between Karim (10:00) and Mona (10:30).
    const nowLine = screen.getByTestId('now-line')
    expect(nowLine).toHaveAccessibleName('Now, 10:24')
    expect(within(screen.getByRole('list', { name: 'Appointments by hour' })).getByText('Karim Fathy').compareDocumentPosition(nowLine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // Only the booked patient gets a Check in button.
    expect(screen.getAllByRole('button', { name: /^Check in/ })).toHaveLength(1)
    // The queue panel lists who is waiting.
    const queue = screen.getByRole('complementary')
    expect(within(queue).getByText('Karim Fathy')).toBeInTheDocument()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Check in Mona Adel' }))

    expect(await screen.findByText('Mona Adel is checked in.')).toBeInTheDocument()
    expect(calls.some((c) => c.method === 'POST' && c.path === `/appointments/${mona.id}/check-in`)).toBe(true)
    await waitFor(() => expect(screen.queryAllByRole('button', { name: /^Check in/ })).toHaveLength(0))
  })

  it('explains a refused check-in instead of failing silently', async () => {
    const mona = appointment('10:30', 'Mona Adel')
    fakeGateway({
      'GET /auth/me': () => ({ body: receptionist }),
      'GET /me/clinics': () => ({ body: [clinic] }),
      'GET /clinics/clinic-3/appointments': () => ({ body: [mona] }),
      'GET /clinics/clinic-3/queue': () => ({ body: { clinicId: clinic.id, waiting: [], inConsultation: [] } }),
      [`POST /appointments/${mona.id}/check-in`]: () => ({
        status: 409,
        body: { error: { code: 'INVALID_TRANSITION', message: 'Not booked' } },
      }),
    })

    renderAt('/reception')
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Check in Mona Adel' }))

    expect(await screen.findByText(/That step isn't possible any more/)).toBeInTheDocument()
  })

  it('marks a checked-in patient as a no-show, with a reason', async () => {
    const karim = appointment('10:00', 'Karim Fathy', 'CHECKED_IN')
    let noShow = false
    const calls = fakeGateway({
      'GET /auth/me': () => ({ body: receptionist }),
      'GET /me/clinics': () => ({ body: [clinic] }),
      'GET /clinics/clinic-3/appointments': () => ({ body: [noShow ? { ...karim, status: 'NO_SHOW' } : karim] }),
      'GET /clinics/clinic-3/queue': () => ({ body: { clinicId: clinic.id, waiting: [], inConsultation: [] } }),
      [`POST /appointments/${karim.id}/no-show`]: () => {
        noShow = true
        return { body: { ...karim, status: 'NO_SHOW', noShowReason: 'Not in the waiting area' } }
      },
    })
    const user = userEvent.setup()

    renderAt('/reception')
    await user.click(await screen.findByRole('button', { name: 'Mark Karim Fathy as a no-show' }))

    const dialog = await screen.findByRole('dialog', { name: 'Mark as a no-show' })
    // A reason is required.
    await user.click(within(dialog).getByRole('button', { name: 'Mark no-show' }))
    expect(within(dialog).getByText('Write a reason.')).toBeInTheDocument()

    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Not in the waiting area')
    await user.click(within(dialog).getByRole('button', { name: 'Mark no-show' }))

    expect(await screen.findByText('Karim Fathy is marked as a no-show.')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST' && c.path === `/appointments/${karim.id}/no-show`)
    expect(JSON.parse(post!.init.body as string)).toEqual({ reason: 'Not in the waiting area' })
    await waitFor(() => expect(screen.queryByRole('button', { name: /as a no-show$/ })).not.toBeInTheDocument())
  })

  it("moves a waiting patient to the front of their doctor's line, with a reason", async () => {
    const karim = appointment('10:00', 'Karim Fathy', 'CHECKED_IN')
    const mona = appointment('10:30', 'Mona Adel', 'CHECKED_IN')
    const waiter = (a: typeof karim, checkedInAt: string, movedUp = false) => ({
      appointmentId: a.id,
      patientName: a.patient.name,
      doctorId: 'doctor-1',
      doctorName: 'Dr. Rania Mostafa',
      checkedInAt,
      startedAt: null,
      movedUpAt: movedUp ? '2026-11-06T08:24:00Z' : null,
      moveUpReason: movedUp ? 'Feeling faint' : null,
    })
    let moved = false
    const calls = fakeGateway({
      'GET /auth/me': () => ({ body: receptionist }),
      'GET /me/clinics': () => ({ body: [clinic] }),
      'GET /clinics/clinic-3/appointments': () => ({ body: [karim, mona] }),
      'GET /clinics/clinic-3/queue': () => ({
        body: {
          clinicId: clinic.id,
          inConsultation: [],
          waiting: moved
            ? [waiter(mona, '2026-11-06T08:10:00Z', true), waiter(karim, '2026-11-06T07:55:00Z')]
            : [waiter(karim, '2026-11-06T07:55:00Z'), waiter(mona, '2026-11-06T08:10:00Z')],
        },
      }),
      [`POST /appointments/${mona.id}/move-up`]: () => {
        moved = true
        return { body: mona }
      },
    })
    const user = userEvent.setup()

    renderAt('/reception')
    const queue = await screen.findByRole('complementary')
    // Karim is already next for Dr. Rania, so only Mona can be moved up.
    expect(await within(queue).findByRole('button', { name: 'Move Mona Adel to the front of the line' })).toBeInTheDocument()
    expect(within(queue).queryByRole('button', { name: 'Move Karim Fathy to the front of the line' })).not.toBeInTheDocument()

    await user.click(within(queue).getByRole('button', { name: 'Move Mona Adel to the front of the line' }))
    const dialog = await screen.findByRole('dialog', { name: 'Move to the front of the line' })
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Feeling faint')
    await user.click(within(dialog).getByRole('button', { name: 'Move to front' }))

    expect(await screen.findByText('Mona Adel is next for their doctor.')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST' && c.path === `/appointments/${mona.id}/move-up`)
    expect(JSON.parse(post!.init.body as string)).toEqual({ reason: 'Feeling faint' })
    // The board shows she was moved up, and why.
    expect(await within(queue).findByText('Feeling faint')).toBeInTheDocument()
    expect(within(queue).getByText(/Moved to the front at 10:24/)).toBeInTheDocument()
  })

  it('updates the queue board live when something changes, and reloads after the connection comes back (KAN-27)', async () => {
    const karim = appointment('10:00', 'Karim Fathy', 'CHECKED_IN')
    const mona = appointment('10:30', 'Mona Adel')
    const waiter = (a: typeof karim) => ({
      appointmentId: a.id, patientName: a.patient.name, doctorId: 'doctor-1', doctorName: 'Dr. Rania Mostafa',
      checkedInAt: '2026-11-06T07:55:00Z', startedAt: null, movedUpAt: null, moveUpReason: null,
    })
    let waiting = [waiter(karim)]
    let day = [karim, mona]
    fakeGateway({
      'GET /auth/me': () => ({ body: receptionist }),
      'GET /me/clinics': () => ({ body: [clinic] }),
      'GET /clinics/clinic-3/appointments': () => ({ body: day }),
      'GET /clinics/clinic-3/queue': () => ({ body: { clinicId: clinic.id, inConsultation: [], waiting } }),
    })

    renderAt('/reception')
    const queue = await screen.findByRole('complementary')
    expect(await within(queue).findByText('Karim Fathy')).toBeInTheDocument()
    await waitFor(() => expect(live.open.size).toBe(1))

    // Another desk checks Mona in: the board shows her without anyone reloading.
    waiting = [waiter(karim), waiter(mona)]
    day = [karim, { ...mona, status: 'CHECKED_IN' }]
    live.send({ type: 'appointment.changed', appointmentId: mona.id })
    expect(await within(queue).findByText('Mona Adel')).toBeInTheDocument()

    // The connection drops; meanwhile the doctor calls Karim in. Coming back reloads everything.
    waiting = [waiter(mona)]
    live.reconnect()
    await waitFor(() => expect(within(queue).queryByText('Karim Fathy')).not.toBeInTheDocument())
  })

  it('books repeat visits from a finished visit, and shows the days with nothing free (KAN-60)', async () => {
    const omar = appointment('09:00', 'Omar Nabil', 'COMPLETED')
    const series: unknown[] = []
    const calls = fakeGateway({
      'GET /auth/me': () => ({ body: receptionist }),
      'GET /me/clinics': () => ({ body: [clinic] }),
      'GET /clinics/clinic-3/appointments': () => ({ body: [omar] }),
      'GET /clinics/clinic-3/queue': () => ({ body: { clinicId: clinic.id, waiting: [], inConsultation: [] } }),
      [`GET /appointments/${omar.id}/series`]: () => ({ body: series }),
      [`POST /appointments/${omar.id}/series`]: (_url, init) => {
        const body = JSON.parse(String(init.body)) as { everyWeeks: number; visits: number }
        const made = {
          id: 'series-1', sourceAppointmentId: omar.id, ...body, doctor: { id: 'doctor-1', name: 'Dr. Rania Mostafa' },
          clinicId: clinic.id, createdAt: NOW.toISOString(), cancelledAt: null, cancelReason: null,
          appointments: [
            { id: 'r1', startsAt: '2026-12-04T07:00:00Z', status: 'BOOKED' },
            { id: 'r3', startsAt: '2027-01-01T07:15:00Z', status: 'BOOKED' },
          ],
        }
        series.push(made)
        return { status: 201, body: { series: made, skipped: ['2026-12-18'] } }
      },
    })
    const user = userEvent.setup()
    renderAt('/reception')

    await user.click(await screen.findByRole('button', { name: 'Book repeat visits for Omar Nabil' }))
    const dialog = await screen.findByRole('dialog', { name: 'Repeat visits for Omar Nabil' })
    expect(within(dialog).getByText('None yet.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('combobox', { name: 'Every' }))
    await user.click(await screen.findByRole('option', { name: '2 weeks' }))
    await user.click(within(dialog).getByRole('button', { name: 'Book 3 visits' }))

    expect(await screen.findByText('2 visits booked for Omar Nabil.')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST' && c.path === `/appointments/${omar.id}/series`)
    expect(JSON.parse(String(post!.init.body))).toEqual({ everyWeeks: 2, visits: 3 })
    expect(within(dialog).getByText(/No free slot on Fri 18 Dec/)).toBeInTheDocument()
    expect(await within(dialog).findByText('Every 2 weeks · 2 visits')).toBeInTheDocument()
  })

  it('tells a receptionist with no clinic what to do', async () => {
    fakeGateway({
      'GET /auth/me': () => ({ body: receptionist }),
      'GET /me/clinics': () => ({ body: [] }),
    })

    renderAt('/reception')

    expect(await screen.findByText(/You aren't assigned to a clinic yet/)).toBeInTheDocument()
  })

  it('works in Arabic, right to left', async () => {
    await setLanguage('ar')
    fakeGateway({
      'GET /auth/me': () => ({ body: receptionist }),
      'GET /me/clinics': () => ({ body: [clinic] }),
      'GET /clinics/clinic-3/appointments': () => ({ body: [appointment('10:30', 'منى عادل')] }),
      'GET /clinics/clinic-3/queue': () => ({ body: { clinicId: clinic.id, waiting: [], inConsultation: [] } }),
    })

    renderAt('/reception')

    expect(await screen.findByRole('heading', { name: 'مواعيد اليوم' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'تسجيل حضور منى عادل' })).toBeInTheDocument()
    expect(document.documentElement.dir).toBe('rtl')
  })

  it('sends a signed-out visitor to the login page', async () => {
    session.token = null
    fakeGateway({})

    renderAt('/reception')

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument()
  })
})
