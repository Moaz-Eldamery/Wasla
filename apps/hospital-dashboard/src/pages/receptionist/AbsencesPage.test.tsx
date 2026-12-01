import { QueryClient } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App.tsx'
import { session, type ClinicAbsences } from '../../lib/api.ts'
import { Providers } from '../../Providers.tsx'
import { appointment, clinic, fakeGateway, NOW, receptionist } from '../../test-fixtures.ts'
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

const rania = { id: 'doctor-1', name: 'Dr. Rania Mostafa', clinics: [clinic] }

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

describe('Receptionist: doctor away (KAN-54)', () => {
  it('marks a doctor away with a reason', async () => {
    const calls = fakeGateway({
      'GET /auth/me': () => ({ body: receptionist }),
      'GET /me/clinics': () => ({ body: [clinic] }),
      [`GET /departments/${clinic.departmentId}/doctors`]: () => ({ body: [rania] }),
      'GET /clinics/clinic-3/absences': () => ({ body: { absences: [], toMove: [] } }),
      'POST /clinics/clinic-3/absences': (_url, init) => {
        const body = JSON.parse(String(init.body)) as { from: string; to: string; reason: string }
        return { status: 201, body: { absence: { id: 'abs-1', doctor: { id: rania.id, name: rania.name }, ...body, createdAt: NOW.toISOString() }, blocked: 6 } }
      },
    })
    renderAt('/reception/absences')
    const user = userEvent.setup()

    expect(await screen.findByRole('heading', { name: 'Doctor away' })).toBeInTheDocument()
    expect(await screen.findByText('No booked patients to move.')).toBeInTheDocument()
    await user.click(screen.getByRole('combobox', { name: /Doctor/ }))
    await user.click(await screen.findByRole('option', { name: 'Dr. Rania Mostafa' }))
    fireEvent.change(screen.getByLabelText('To (included)'), { target: { value: '2026-11-08' } })
    await user.type(screen.getByRole('textbox', { name: /Reason/ }), 'Conference abroad')
    await user.click(screen.getByRole('button', { name: 'Mark away' }))

    expect(await screen.findByText('Dr. Rania Mostafa is marked away; 6 free slots blocked.')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST')
    expect(JSON.parse(String(post!.init.body))).toEqual({ doctorId: 'doctor-1', from: '2026-11-06', to: '2026-11-08', reason: 'Conference abroad' })
  })

  it('moves a booked patient to a suggested slot with one click', async () => {
    const mona = appointment('11:30', 'Mona Adel')
    let moved = false
    const absences = (): ClinicAbsences => ({
      absences: [{ id: 'abs-1', doctor: { id: rania.id, name: rania.name }, from: '2026-11-06', to: '2026-11-06', reason: 'Sick today', createdAt: NOW.toISOString() }],
      toMove: moved
        ? []
        : [{
            appointment: mona,
            absenceId: 'abs-1',
            reason: 'Sick today',
            suggestions: [
              { slotId: 'slot-karim', startsAt: '2026-11-06T09:45:00Z', doctor: { id: 'doctor-2', name: 'Dr. Karim Hassan' }, clinic, kind: 'OTHER_DOCTOR' },
              { slotId: 'slot-back', startsAt: '2026-11-09T09:30:00Z', doctor: { id: rania.id, name: rania.name }, clinic, kind: 'SAME_DOCTOR_LATER' },
            ],
          }],
    })
    const calls = fakeGateway({
      'GET /auth/me': () => ({ body: receptionist }),
      'GET /me/clinics': () => ({ body: [clinic] }),
      [`GET /departments/${clinic.departmentId}/doctors`]: () => ({ body: [rania] }),
      'GET /clinics/clinic-3/absences': () => ({ body: absences() }),
      [`POST /appointments/${mona.id}/reassign`]: () => {
        moved = true
        return { body: { ...mona, rescheduleReason: 'Sick today' } }
      },
    })
    renderAt('/reception/absences')
    const user = userEvent.setup()

    const list = await screen.findByRole('list', { name: 'Doctors away' })
    expect(within(list).getByText(/Dr. Rania Mostafa away .*: Sick today/)).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Move Mona Adel to Dr. Karim Hassan, Fri 6 Nov · 11:45' }))

    expect(await screen.findByText('Mona Adel moved to Dr. Karim Hassan, Fri 6 Nov · 11:45.')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST')
    expect(JSON.parse(String(post!.init.body))).toEqual({ slotId: 'slot-karim' })
    await waitFor(() => expect(screen.getByText('No booked patients to move.')).toBeInTheDocument())
  })
})
