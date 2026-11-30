import { QueryClient } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App.tsx'
import { session, type ServiceApproval } from '../../lib/api.ts'
import { Providers } from '../../Providers.tsx'
import { adminUser, fakeGateway, NOW } from '../../test-fixtures.ts'

function renderApprovals() {
  render(
    <MemoryRouter initialEntries={['/admin/approvals']}>
      <Providers queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <App />
      </Providers>
    </MemoryRouter>,
  )
}

const mri: ServiceApproval = {
  id: 'apr-1',
  appointmentId: 'visit-1',
  service: 'MRI of the knee',
  reason: 'Suspected ligament tear after a fall',
  status: 'PENDING',
  doctor: { id: 'doc-1', name: 'Dr. Rania Mostafa' },
  department: { en: 'Orthopedics', ar: 'العظام' },
  createdAt: '2026-11-05T09:00:00Z',
  decidedBy: null,
  decidedAt: null,
  decisionComment: null,
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  session.token = 'admin-token'
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Admin: service approvals (KAN-59)', () => {
  it('approves a pending request', async () => {
    let pending = [mri]
    const calls = fakeGateway({
      'GET /auth/me': () => ({ body: adminUser }),
      'GET /admin/approvals': (url) => ({ body: url.searchParams.get('status') === 'PENDING' ? pending : [] }),
      'POST /admin/approvals/apr-1/decision': () => {
        pending = []
        return { body: { ...mri, status: 'APPROVED', decidedBy: { id: adminUser.id, name: adminUser.name }, decidedAt: NOW.toISOString() } }
      },
    })
    renderApprovals()
    const user = userEvent.setup()

    expect(await screen.findByRole('heading', { level: 1, name: 'Approvals' })).toBeInTheDocument()
    expect(await screen.findByText('Asked by Dr. Rania Mostafa · Orthopedics · Thu 5 Nov · 11:00')).toBeInTheDocument()
    expect(screen.getByText('Suspected ligament tear after a fall')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Approve MRI of the knee' }))
    const dialog = await screen.findByRole('dialog', { name: 'Approve “MRI of the knee”?' })
    await user.click(within(dialog).getByRole('button', { name: 'Approve' }))

    expect(await screen.findByText('“MRI of the knee” approved.')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST')
    expect(JSON.parse(String(post!.init.body))).toEqual({ decision: 'APPROVED' })
    await waitFor(() => expect(screen.getByText('Nothing is waiting for a decision.')).toBeInTheDocument())
  })

  it('needs a reason to reject, and sends it', async () => {
    const calls = fakeGateway({
      'GET /auth/me': () => ({ body: adminUser }),
      'GET /admin/approvals': () => ({ body: [mri] }),
      'POST /admin/approvals/apr-1/decision': () => ({ body: { ...mri, status: 'REJECTED' } }),
    })
    renderApprovals()
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Reject MRI of the knee' }))
    const dialog = await screen.findByRole('dialog', { name: 'Reject “MRI of the knee”?' })
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }))
    expect(within(dialog).getByText('Say why, so the doctor knows what to do next.')).toBeInTheDocument()
    expect(calls.some((c) => c.method === 'POST')).toBe(false)

    await user.type(within(dialog).getByRole('textbox', { name: /Why it’s rejected/ }), 'Try an X-ray first')
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }))

    expect(await screen.findByText('“MRI of the knee” rejected.')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST')
    expect(JSON.parse(String(post!.init.body))).toEqual({ decision: 'REJECTED', comment: 'Try an X-ray first' })
  })

  it('shows decided requests on their own tab', async () => {
    const decided = { ...mri, status: 'REJECTED' as const, decidedBy: { id: 'a1', name: 'Demo Admin' }, decidedAt: '2026-11-05T10:00:00Z', decisionComment: 'Try an X-ray first' }
    fakeGateway({
      'GET /auth/me': () => ({ body: adminUser }),
      'GET /admin/approvals': (url) => ({ body: url.searchParams.get('status') === 'REJECTED' ? [decided] : [] }),
    })
    renderApprovals()
    await userEvent.setup().click(await screen.findByRole('tab', { name: 'Rejected' }))
    expect(await screen.findByText(/Rejected by Demo Admin · Thu 5 Nov · 12:00 · Try an X-ray first/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Approve/ })).not.toBeInTheDocument()
  })
})
