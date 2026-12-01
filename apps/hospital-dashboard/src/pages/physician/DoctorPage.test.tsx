import { QueryClient } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App.tsx'
import { session, type Appointment, type TestOrder, type User } from '../../lib/api.ts'
import { Providers } from '../../Providers.tsx'
import { appointment, clinic, fakeGateway, NOW } from '../../test-fixtures.ts'
import { setLanguage } from '../../translations/i18n.ts'

const doctor: User = { id: 'doctor-1', type: 'STAFF', name: 'Dr. Rania Mostafa', phone: null, email: 'doctor@hospital.test', roles: ['DOCTOR'] }
const labClinic = { ...clinic, id: 'lab-1', departmentId: 'lab', name: { en: 'Main Lab', ar: 'المختبر الرئيسي' } }
const departments = [{ id: 'lab', kind: 'LAB', name: { en: 'Laboratory', ar: 'المختبر' }, clinics: [labClinic] }]

function renderDoctor() {
  render(
    <MemoryRouter initialEntries={['/doctor']}>
      <Providers queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <App />
      </Providers>
    </MemoryRouter>,
  )
}

/** A fake gateway for a doctor whose day is `day`; `routes` adds or overrides endpoints. */
function doctorGateway(day: Appointment[], routes: Parameters<typeof fakeGateway>[0] = {}) {
  const noNotes = () => ({ status: 404, body: { error: { code: 'NOT_FOUND', message: 'No notes yet' } } })
  return fakeGateway({
    'GET /auth/me': () => ({ body: doctor }),
    'GET /me/clinics': () => ({ body: [clinic] }),
    'GET /doctors/me/appointments': () => ({ body: day }),
    'GET /clinics/clinic-3/queue': () => ({ body: { clinicId: clinic.id, inConsultation: [], waiting: [] } }),
    'GET /departments': () => ({ body: departments }),
    ...Object.fromEntries(day.flatMap((a) => [[`GET /appointments/${a.id}/notes`, noNotes], [`GET /appointments/${a.id}/tests`, () => ({ body: [] })]])),
    ...routes,
  })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  Element.prototype.scrollIntoView = vi.fn()
  session.token = 'doctor-token'
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await setLanguage('en')
})

describe('Doctor: my patients today', () => {
  it('calls the next patient', async () => {
    const karim = appointment('10:30', 'Karim Fathy', 'CHECKED_IN')
    let called = false
    const calls = doctorGateway([karim], {
      'GET /doctors/me/appointments': () => ({ body: [{ ...karim, status: called ? 'IN_CONSULTATION' : 'CHECKED_IN' }] }),
      'POST /doctors/me/queue/call-next': () => {
        called = true
        return { body: { ...karim, status: 'IN_CONSULTATION' } }
      },
    })
    renderDoctor()

    await userEvent.setup().click(await screen.findByRole('button', { name: /Call next patient/ }))

    expect(await screen.findByText('Karim Fathy is with you now.')).toBeInTheDocument()
    const body = calls.find((c) => c.path === '/doctors/me/queue/call-next')!.init.body
    expect(JSON.parse(String(body))).toEqual({ clinicId: clinic.id })
    // The visit panel opens on the patient, and Call next waits until this visit is finished.
    const panel = await screen.findByRole('complementary', { name: 'Visit' })
    expect(within(panel).getByRole('heading', { name: 'Karim Fathy' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: /Call next patient/ })).toBeDisabled())
  })

  it('saves the first version of the notes', async () => {
    const mona = appointment('10:00', 'Mona Adel', 'IN_CONSULTATION')
    const v1 = { appointmentId: mona.id, version: 1, clinicalNotes: 'BP 120/80', patientSummary: null, authorName: doctor.name, createdAt: NOW.toISOString() }
    let saved = false
    const saveCalls = doctorGateway([mona], {
      [`GET /appointments/${mona.id}/notes`]: () => (saved ? { body: v1 } : { status: 404, body: { error: { code: 'NOT_FOUND', message: '' } } }),
      [`PUT /appointments/${mona.id}/notes`]: () => {
        saved = true
        return { body: v1 }
      },
    })
    renderDoctor()
    const user = userEvent.setup()

    await user.type(await screen.findByLabelText(/Clinical notes/), 'BP 120/80')
    await user.click(screen.getByRole('button', { name: 'Save notes' }))

    expect(await screen.findByText('Notes saved (version 1).')).toBeInTheDocument()
    const put = saveCalls.find((c) => c.method === 'PUT')!
    expect(JSON.parse(String(put.init.body))).toEqual({ baseVersion: 0, clinicalNotes: 'BP 120/80', patientSummary: null })
  })

  it('keeps the draft and loads the newer version when someone else saved first', async () => {
    const mona = appointment('10:00', 'Mona Adel', 'IN_CONSULTATION')
    const theirs = { appointmentId: mona.id, version: 2, clinicalNotes: 'Their notes', patientSummary: null, authorName: 'Dr. Other', createdAt: NOW.toISOString() }
    let conflicted = false
    doctorGateway([mona], {
      [`GET /appointments/${mona.id}/notes`]: () =>
        conflicted ? { body: theirs } : { body: { ...theirs, version: 1, clinicalNotes: 'Old', authorName: doctor.name } },
      [`PUT /appointments/${mona.id}/notes`]: () => {
        conflicted = true
        return { status: 409, body: { error: { code: 'VERSION_CONFLICT', message: 'Newer version' } } }
      },
    })
    renderDoctor()
    const user = userEvent.setup()

    const field = await screen.findByLabelText(/Clinical notes/)
    await user.clear(field)
    await user.type(field, 'My notes')
    await user.click(screen.getByRole('button', { name: 'Save notes' }))

    expect(await screen.findByText(/Someone saved these notes after you opened them/)).toBeInTheDocument()
    expect(screen.getByLabelText(/Clinical notes/)).toHaveValue('My notes')
    expect(screen.getByText('Their notes')).toBeInTheDocument()
  })

  it('orders a lab test during the visit', async () => {
    const mona = appointment('10:00', 'Mona Adel', 'IN_CONSULTATION')
    const ordered: TestOrder = {
      id: 't1', appointmentId: mona.id, patientName: mona.patient.name, testName: 'Complete blood count', clinic: labClinic,
      status: 'REQUESTED', orderedByName: doctor.name, orderedAt: NOW.toISOString(), urgent: false, urgentReason: null,
    }
    const orderCalls = doctorGateway([mona], {
      [`POST /appointments/${mona.id}/tests`]: () => ({ status: 201, body: ordered }),
    })
    renderDoctor()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('tab', { name: 'Tests and results' }))
    await user.click(await screen.findByLabelText(/Lab or radiology clinic/))
    await user.click(await screen.findByRole('option', { name: 'Laboratory · Main Lab' }))
    await user.type(screen.getByLabelText(/^Test/), 'Complete blood count')
    await user.click(screen.getByRole('button', { name: 'Order test' }))

    expect(await screen.findByText('Complete blood count ordered.')).toBeInTheDocument()
    const post = orderCalls.find((c) => c.method === 'POST' && c.path.endsWith('/tests'))!
    expect(JSON.parse(String(post.init.body))).toEqual({ clinicId: 'lab-1', testName: 'Complete blood count', instructions: null })
  })

  it('releases a result after confirming', async () => {
    const mona = appointment('09:30', 'Mona Adel', 'COMPLETED')
    let released = false
    const test: TestOrder = {
      id: 't9', appointmentId: mona.id, patientName: mona.patient.name, testName: 'Chest X-ray', clinic: labClinic,
      status: 'AWAITING_REVIEW', orderedByName: doctor.name, orderedAt: NOW.toISOString(), urgent: false, urgentReason: null,
      file: { fileName: 'xray.pdf', contentType: 'application/pdf', sizeBytes: 240_000, uploadedAt: NOW.toISOString() },
    }
    const calls = doctorGateway([mona], {
      [`GET /appointments/${mona.id}/tests`]: () => ({ body: [{ ...test, status: released ? 'RELEASED' : 'AWAITING_REVIEW' }] }),
      'POST /tests/t9/release': () => {
        released = true
        return { body: { ...test, status: 'RELEASED' } }
      },
    })
    renderDoctor()
    const user = userEvent.setup()

    // A finished visit opens from the day book.
    await user.click(await screen.findByRole('button', { name: 'Open the visit for Mona Adel' }))
    await user.click(await screen.findByRole('tab', { name: 'Tests and results' }))
    expect(await screen.findByText('Ready to review')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Release to patient' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Mona Adel will be able to see and download Chest X-ray/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Release' }))

    expect(await screen.findByText('Chest X-ray released to the patient.')).toBeInTheDocument()
    expect(calls.some((c) => c.method === 'POST' && c.path === '/tests/t9/release')).toBe(true)
    expect(await screen.findByText('Released')).toBeInTheDocument()
  })

  it('reviews the AI explanation: flagged numbers block approval until the doctor edits it', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:result')
    URL.revokeObjectURL = vi.fn()
    const mona = appointment('09:30', 'Mona Adel', 'COMPLETED')
    const test: TestOrder = {
      id: 't9', appointmentId: mona.id, patientName: mona.patient.name, testName: 'CBC', clinic: labClinic,
      status: 'AWAITING_REVIEW', orderedByName: doctor.name, orderedAt: NOW.toISOString(),
      urgent: false, urgentReason: null,
      file: { fileName: 'cbc.pdf', contentType: 'application/pdf', sizeBytes: 24_000, uploadedAt: NOW.toISOString() },
    }
    const version = (n: number, extra: object) => ({
      version: n, status: 'DRAFT', source: 'AI', createdAt: NOW.toISOString(), reviewedAt: null, flaggedNumbers: [],
      text: { en: 'Hemoglobin is 12.1 g/dL.', ar: 'الهيموجلوبين 12.1 g/dL.' }, ...extra,
    })
    let versions: object[] = []
    const calls = doctorGateway([mona], {
      [`GET /appointments/${mona.id}/tests`]: () => ({ body: [test] }),
      'GET /tests/t9/result/file': () => ({ body: {} }),
      'GET /tests/t9/explanation': () => ({ body: { testId: 't9', canDraft: true, versions } }),
      'POST /tests/t9/explanation/draft': () => {
        versions = [version(1, { flaggedNumbers: [{ value: '12.1 g/dl', language: 'en' }] })]
        return { body: { testId: 't9', canDraft: true, versions } }
      },
      'POST /tests/t9/explanation': (_url, init) => {
        const { text } = JSON.parse(String(init.body))
        versions = [version(2, { source: 'DOCTOR', text }), ...versions]
        return { body: { testId: 't9', canDraft: true, versions } }
      },
      'POST /tests/t9/explanation/2/approve': () => {
        versions = [version(2, { source: 'DOCTOR', status: 'APPROVED', text: { en: 'Hemoglobin is 11.2 g/dL.', ar: 'الهيموجلوبين 11.2 g/dL.' } }), ...versions.slice(1)]
        return { body: { testId: 't9', canDraft: true, versions } }
      },
    })
    renderDoctor()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Open the visit for Mona Adel' }))
    await user.click(await screen.findByRole('tab', { name: 'Tests and results' }))
    await user.click(await screen.findByRole('button', { name: 'Explanation for the patient' }))
    const dialog = await screen.findByRole('dialog', { name: 'Explanation of CBC' })
    expect(await within(dialog).findByText('No explanation yet.')).toBeInTheDocument()
    expect(within(dialog).getByTitle('The result')).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Draft with AI' }))
    expect(await within(dialog).findByText(/These numbers don't match the report: 12.1 g\/dl \(English\)/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Approve' })).toBeDisabled()

    await user.click(within(dialog).getByRole('button', { name: 'Edit' }))
    const english = within(dialog).getByRole('textbox', { name: 'English' })
    await user.clear(english)
    await user.type(english, 'Hemoglobin is 11.2 g/dL.')
    await user.click(within(dialog).getByRole('button', { name: 'Save as new version' }))
    const approve = await within(dialog).findByRole('button', { name: 'Approve' })
    expect(approve).toBeEnabled()
    await user.click(approve)

    expect(await within(dialog).findByText(/Approved. The patient sees this under the result/)).toBeInTheDocument()
    const saved = calls.find((c) => c.method === 'POST' && c.path === '/tests/t9/explanation')!
    expect(JSON.parse(String(saved.init.body)).text.en).toBe('Hemoglobin is 11.2 g/dL.')
  })

  it('warns before finishing a visit with no notes', async () => {
    const mona = appointment('10:00', 'Mona Adel', 'IN_CONSULTATION')
    const finishCalls = doctorGateway([mona], {
      [`POST /appointments/${mona.id}/complete`]: () => ({ body: { ...mona, status: 'COMPLETED' } }),
    })
    renderDoctor()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Finish visit' }))
    const dialog = await screen.findByRole('dialog', { name: 'Finish without notes?' })
    expect(finishCalls.some((c) => c.path.endsWith('/complete'))).toBe(false)
    await user.click(within(dialog).getByRole('button', { name: 'Finish anyway' }))

    expect(await screen.findByText('Visit with Mona Adel finished.')).toBeInTheDocument()
    expect(finishCalls.some((c) => c.method === 'POST' && c.path === `/appointments/${mona.id}/complete`)).toBe(true)
  })
})

describe('Doctor: to-do list and follow-ups', () => {
  it('opens a visit from another day from the to-do list and requests a follow-up', async () => {
    const old: Appointment = {
      ...appointment('09:00', 'Hoda Samir', 'COMPLETED'),
      id: 'appt-old',
      startsAt: '2026-11-04T07:00:00Z',
      endsAt: '2026-11-04T07:15:00Z',
    }
    const calls = doctorGateway([], {
      'GET /doctors/me/to-do': () => ({
        body: {
          resultsToReview: [
            { testId: 'test-2', testName: 'Potassium', appointmentId: 'appt-k', patientName: 'Sara Nabil', visitStartsAt: old.startsAt, uploadedAt: '2026-11-05T09:30:00Z', urgent: true, urgentReason: 'Potassium 6.8' },
            { testId: 'test-1', testName: 'Complete blood count', appointmentId: 'appt-old', patientName: 'Hoda Samir', visitStartsAt: old.startsAt, uploadedAt: '2026-11-05T09:00:00Z', urgent: false, urgentReason: null },
          ],
          notesToFinish: [{ appointmentId: 'appt-x', patientName: 'Adel Kamal', startsAt: '2026-11-05T08:00:00Z', status: 'COMPLETED', missing: 'SUMMARY' }],
          followUps: [],
        },
      }),
      'GET /appointments/appt-old': () => ({ body: old }),
      'GET /appointments/appt-old/notes': () => ({ status: 404, body: { error: { code: 'NOT_FOUND', message: 'No notes yet' } } }),
      'GET /appointments/appt-old/tests': () => ({ body: [] }),
      'GET /appointments/appt-old/follow-up': () => ({ status: 404, body: { error: { code: 'NOT_FOUND', message: 'None' } } }),
      'PUT /appointments/appt-old/follow-up': (_url, init) => {
        const body = JSON.parse(init.body as string) as { weeks: number; note?: string }
        return {
          body: {
            id: 'fu-1',
            appointmentId: 'appt-old',
            patient: { id: 'p', name: 'Hoda Samir' },
            doctor: { id: doctor.id, name: doctor.name },
            dueOn: '2026-12-02',
            note: body.note ?? null,
            createdAt: NOW.toISOString(),
            bookedAppointment: null,
          },
        }
      },
    })

    renderDoctor()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('tab', { name: 'To-do (3)' }))

    // The lab's urgent result is first, labelled in words (KAN-56).
    const urgent = await screen.findByRole('button', { name: 'Open the visit of Sara Nabil, urgent result' })
    expect(urgent).toHaveTextContent('Urgent')
    expect(urgent).toHaveTextContent('Potassium 6.8')
    expect(urgent.compareDocumentPosition(screen.getByRole('button', { name: 'Open the visit of Hoda Samir' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    expect(await screen.findByText('Complete blood count · visit Wed 4 Nov · 09:00')).toBeInTheDocument()
    expect(screen.getByText('No summary for the patient · Thu 5 Nov · 10:00')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Open the visit of Hoda Samir' }))

    expect(await screen.findByRole('heading', { name: 'Hoda Samir' })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Follow-up' }))
    await user.type(await screen.findByRole('textbox', { name: 'Note for the patient (optional)' }), 'Bring the scan')
    await user.click(screen.getByRole('button', { name: 'Request follow-up' }))

    expect(await screen.findByText('Follow-up requested for Hoda Samir.')).toBeInTheDocument()
    const put = calls.find((c) => c.method === 'PUT' && c.path === '/appointments/appt-old/follow-up')
    expect(JSON.parse(put!.init.body as string)).toEqual({ weeks: 4, note: 'Bring the scan' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Update follow-up' })).toBeInTheDocument())
  })

  it('issues a sick note from a template, edited for this patient, and prints it (KAN-57)', async () => {
    const mona = appointment('10:00', 'Mona Adel', 'IN_CONSULTATION')
    const template = { id: 'tpl-1', kind: 'SICK_NOTE', title: 'Rest at home', body: 'Rest for 2 days.', updatedAt: NOW.toISOString() }
    const issued: unknown[] = []
    const calls = doctorGateway([mona], {
      'GET /doctors/me/document-templates': () => ({ body: [template] }),
      [`GET /appointments/${mona.id}/documents`]: () => ({ body: issued }),
      [`POST /appointments/${mona.id}/documents`]: (_url, init) => {
        const body = JSON.parse(String(init.body)) as Record<string, string>
        const doc = { id: 'doc-1', appointmentId: mona.id, templateId: body.templateId ?? null, issuedBy: { id: doctor.id, name: doctor.name }, issuedAt: NOW.toISOString(), kind: body.kind, title: body.title, body: body.body }
        issued.unshift(doc)
        return { status: 201, body: doc }
      },
    })
    const printed = { write: vi.fn(), close: vi.fn() }
    const win = { document: printed, focus: vi.fn(), print: vi.fn() }
    vi.stubGlobal('open', vi.fn(() => win))
    renderDoctor()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('tab', { name: 'Documents' }))
    await user.click(await screen.findByRole('combobox', { name: 'Kind' }))
    await user.click(await screen.findByRole('option', { name: 'Sick note' }))
    await user.click(screen.getByRole('combobox', { name: 'Start from' }))
    await user.click(await screen.findByRole('option', { name: 'Rest at home' }))
    const text = screen.getByRole('textbox', { name: /^Text/ })
    expect(text).toHaveValue('Rest for 2 days.')
    await user.clear(text)
    await user.type(text, 'Rest for 3 days. <no markup>')
    await user.click(screen.getByRole('button', { name: 'Issue and print' }))

    expect(await screen.findByText('“Rest at home” issued for Mona Adel.')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST' && c.path === `/appointments/${mona.id}/documents`)
    expect(JSON.parse(String(post!.init.body))).toEqual({ kind: 'SICK_NOTE', title: 'Rest at home', body: 'Rest for 3 days. <no markup>', templateId: 'tpl-1' })
    // Printed on its own page, with the doctor's text escaped, never as markup.
    expect(win.print).toHaveBeenCalled()
    const html = String(printed.write.mock.calls[0][0])
    expect(html).toContain('Mona Adel')
    expect(html).toContain('Rest for 3 days. &lt;no markup&gt;')
    // It's listed under the visit and can be printed again.
    expect(await screen.findByRole('button', { name: 'Print Rest at home' })).toBeInTheDocument()
  })

  it('adds a template from the template manager (KAN-57)', async () => {
    const mona = appointment('10:00', 'Mona Adel', 'IN_CONSULTATION')
    const templates: unknown[] = []
    const calls = doctorGateway([mona], {
      'GET /doctors/me/document-templates': () => ({ body: templates }),
      [`GET /appointments/${mona.id}/documents`]: () => ({ body: [] }),
      'POST /doctors/me/document-templates': (_url, init) => {
        const tpl = { id: 'tpl-new', updatedAt: NOW.toISOString(), ...(JSON.parse(String(init.body)) as object) }
        templates.push(tpl)
        return { status: 201, body: tpl }
      },
    })
    renderDoctor()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('tab', { name: 'Documents' }))
    await user.click(await screen.findByRole('button', { name: 'Manage my templates' }))
    const dialog = await screen.findByRole('dialog', { name: 'My templates' })
    expect(within(dialog).getByText('You have no templates yet.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Add a template' }))
    await user.type(within(dialog).getByRole('textbox', { name: /^Title/ }), 'Paracetamol')
    await user.type(within(dialog).getByRole('textbox', { name: /^Text/ }), 'Paracetamol 500 mg, every 8 hours.')
    await user.click(within(dialog).getByRole('button', { name: 'Save template' }))

    expect(await screen.findByText('Template “Paracetamol” saved.')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST' && c.path === '/doctors/me/document-templates')
    expect(JSON.parse(String(post!.init.body))).toEqual({ kind: 'PRESCRIPTION', title: 'Paracetamol', body: 'Paracetamol 500 mg, every 8 hours.' })
    expect(await within(dialog).findByRole('button', { name: 'Edit Paracetamol' })).toBeInTheDocument()
  })

  it('refers the patient to another department, and the receiving doctor sees why (KAN-58)', async () => {
    const mona = appointment('10:00', 'Mona Adel', 'IN_CONSULTATION')
    const cardiology = { id: 'cardio', kind: 'CLINICAL', name: { en: 'Cardiology', ar: 'القلب' }, clinics: [] }
    const own = { id: clinic.departmentId, kind: 'CLINICAL', name: { en: 'Internal Medicine', ar: 'الباطنة' }, clinics: [clinic] }
    const made: unknown[] = []
    const calls = doctorGateway([mona], {
      'GET /departments': () => ({ body: [...departments, own, cardiology] }),
      [`GET /appointments/${mona.id}/referrals`]: () => ({
        body: {
          made,
          bookedFor: {
            id: 'ref-in', appointmentId: 'earlier', patient: { id: 'p1', name: 'Mona Adel' },
            fromDoctor: { id: 'd9', name: 'Dr. Omar Said' }, fromDepartment: { en: 'Neurology', ar: 'الأعصاب' },
            toDepartment: { id: own.id, name: own.name }, reason: 'Recurring headaches', status: 'BOOKED',
            createdAt: NOW.toISOString(), bookedAppointment: { id: mona.id, startsAt: mona.startsAt, doctorName: doctor.name },
          },
        },
      }),
      [`POST /appointments/${mona.id}/referrals`]: (_url, init) => {
        const body = JSON.parse(String(init.body)) as { departmentId: string; reason: string }
        const r = {
          id: 'ref-out', appointmentId: mona.id, patient: { id: 'p1', name: 'Mona Adel' }, fromDoctor: { id: doctor.id, name: doctor.name },
          fromDepartment: own.name, toDepartment: { id: body.departmentId, name: cardiology.name }, reason: body.reason,
          status: 'PENDING', createdAt: NOW.toISOString(), bookedAppointment: null,
        }
        made.unshift(r)
        return { status: 201, body: r }
      },
    })
    renderDoctor()
    const user = userEvent.setup()

    // This visit was booked for a referral: the banner says who referred and why.
    expect(await screen.findByText('Referred by Dr. Omar Said (Neurology):')).toBeInTheDocument()
    expect(screen.getByText('Recurring headaches')).toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: 'Referrals' }))
    await user.click(await screen.findByRole('combobox', { name: /Department/ }))
    // Only other clinical departments are offered.
    expect(screen.queryByRole('option', { name: 'Internal Medicine' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Laboratory' })).not.toBeInTheDocument()
    await user.click(await screen.findByRole('option', { name: 'Cardiology' }))
    await user.type(screen.getByRole('textbox', { name: /Reason for the referral/ }), 'Irregular heartbeat')
    await user.click(screen.getByRole('button', { name: 'Refer' }))

    expect(await screen.findByText('Mona Adel referred to Cardiology.')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST' && c.path === `/appointments/${mona.id}/referrals`)
    expect(JSON.parse(String(post!.init.body))).toEqual({ departmentId: 'cardio', reason: 'Irregular heartbeat' })
    expect(await screen.findByText('Waiting to be booked')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel the referral to Cardiology' })).toBeInTheDocument()
  })

  it('asks for approval of a service and sees the decision (KAN-59)', async () => {
    const mona = appointment('10:00', 'Mona Adel', 'IN_CONSULTATION')
    const asked: unknown[] = [
      {
        id: 'apr-0', appointmentId: mona.id, service: 'Physiotherapy', reason: 'After surgery', status: 'REJECTED',
        doctor: { id: doctor.id, name: doctor.name }, department: { en: 'Orthopedics', ar: 'العظام' }, createdAt: NOW.toISOString(),
        decidedBy: { id: 'a1', name: 'Demo Admin' }, decidedAt: NOW.toISOString(), decisionComment: 'Not covered',
      },
    ]
    const calls = doctorGateway([mona], {
      [`GET /appointments/${mona.id}/approvals`]: () => ({ body: asked }),
      [`POST /appointments/${mona.id}/approvals`]: (_url, init) => {
        const body = JSON.parse(String(init.body)) as { service: string; reason: string }
        const a = { ...(asked[0] as object), id: 'apr-1', ...body, status: 'PENDING', decidedBy: null, decidedAt: null, decisionComment: null }
        asked.unshift(a)
        return { status: 201, body: a }
      },
    })
    renderDoctor()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('tab', { name: 'Approvals' }))
    expect(await screen.findByText('Admin: Not covered')).toBeInTheDocument()
    await user.type(screen.getByRole('textbox', { name: /^Service/ }), 'MRI of the knee')
    await user.type(screen.getByRole('textbox', { name: /Why it’s needed/ }), 'Suspected ligament tear')
    await user.click(screen.getByRole('button', { name: 'Ask for approval' }))

    expect(await screen.findByText('Approval asked for “MRI of the knee”.')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST' && c.path === `/appointments/${mona.id}/approvals`)
    expect(JSON.parse(String(post!.init.body))).toEqual({ service: 'MRI of the knee', reason: 'Suspected ligament tear' })
    expect(await screen.findByText('Waiting')).toBeInTheDocument()
  })
})
