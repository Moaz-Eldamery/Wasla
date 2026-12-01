import { QueryClient } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../App.tsx'
import { session, type KnowledgeEntry, type User } from '../../lib/api.ts'
import { Providers } from '../../Providers.tsx'
import { fakeGateway } from '../../test-fixtures.ts'

const admin: User = { id: 'admin-1', type: 'STAFF', name: 'Demo Admin', phone: null, email: 'admin@wasla.test', roles: ['ADMIN'] }
const doctor: User = { id: 'doc-1', type: 'STAFF', name: 'Dr. Rania', phone: null, email: 'doctor@wasla.test', roles: ['DOCTOR'] }

const hours: KnowledgeEntry = {
  id: 'e1', sourceId: 'KB-001', category: 'opening-hours',
  title: { en: 'Main Reception Hours', ar: 'مواعيد الاستقبال' },
  content: { en: 'Open daily from 8 AM to 8 PM.', ar: 'مفتوح يوميًا.' },
  active: true, publishedVersion: 1, updatedAt: '2026-12-01T08:00:00Z', pending: null,
}
const referral: KnowledgeEntry = {
  id: 'e2', sourceId: 'KB-037', category: 'referrals',
  title: { en: 'Internal Medicine: Conditions Treated', ar: 'الباطنة' },
  content: { en: 'Diabetes, high blood pressure.', ar: 'السكري.' },
  active: true, publishedVersion: 1, updatedAt: '2026-12-01T08:00:00Z',
  pending: {
    id: 'v9', version: 2, category: 'referrals',
    title: { en: 'Internal Medicine: Conditions Treated', ar: 'الباطنة' },
    content: { en: 'Diabetes, high blood pressure, anemia.', ar: 'السكري والأنيميا.' },
    status: 'PENDING_REVIEW', changedByName: 'Demo Admin', changedAt: '2026-12-01T09:00:00Z',
    reviewedByName: null, reviewedAt: null, reviewComment: null,
  },
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Providers queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <App />
      </Providers>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  session.token = 'token'
})

afterEach(() => vi.unstubAllGlobals())

describe('Admin: chatbot knowledge base', () => {
  it('lists entries with their status, and a referral change waiting for a doctor', async () => {
    fakeGateway({ 'GET /auth/me': () => ({ body: admin }), 'GET /admin/knowledge-base': () => ({ body: [hours, referral] }) })
    renderAt('/admin/knowledge')

    const list = await screen.findByRole('list', { name: 'Chatbot knowledge base' })
    const items = within(list).getAllByRole('listitem')
    expect(within(items[0]).getByText('In use')).toBeInTheDocument()
    expect(within(items[1]).getByText('Change waiting for a doctor')).toBeInTheDocument()
    expect(within(items[1]).getByText(/A change by Demo Admin .* is waiting for a doctor's review/)).toBeInTheDocument()
  })

  it('saves hospital information live, and tells the admin a referral goes to a doctor', async () => {
    let saved: unknown
    const calls = fakeGateway({
      'GET /auth/me': () => ({ body: admin }),
      'GET /admin/knowledge-base': () => ({ body: [hours] }),
      'PUT /admin/knowledge-base/e1': (_url, init) => {
        saved = JSON.parse(String(init.body))
        return { body: { ...hours, content: { en: 'Open 9 to 5.', ar: 'مفتوح.' }, versions: [] } }
      },
    })
    renderAt('/admin/knowledge')
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit entry' })
    expect(within(dialog).queryByText(/A doctor must approve/)).toBeNull()
    const english = within(dialog).getByRole('textbox', { name: 'Text (English)' })
    await user.clear(english)
    await user.type(english, 'Open 9 to 5.')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Saved. The assistant uses it now.')).toBeInTheDocument()
    expect(saved).toMatchObject({ category: 'opening-hours', content: { en: 'Open 9 to 5.' } })
    expect(calls.some((c) => c.method === 'PUT')).toBe(true)
  })

  it('warns that a referral entry needs a doctor before it is used', async () => {
    fakeGateway({ 'GET /auth/me': () => ({ body: admin }), 'GET /admin/knowledge-base': () => ({ body: [] }) })
    renderAt('/admin/knowledge')
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Add entry' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add an entry' })
    await user.click(within(dialog).getByRole('combobox', { name: 'Category' }))
    await user.click(await screen.findByRole('option', { name: 'Referrals (which department treats what)' }))

    expect(within(dialog).getByText(/A doctor must approve the change/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Send for doctor review' })).toBeDisabled()
  })
})

describe('Doctor: knowledge base reviews', () => {
  const review = {
    versionId: 'v9', entryId: 'e2', sourceId: 'KB-037', version: 2,
    proposed: { category: 'referrals', title: referral.pending!.title, content: referral.pending!.content },
    current: { category: 'referrals', title: referral.title, content: referral.content },
    changedByName: 'Demo Admin', changedAt: '2026-12-01T09:00:00Z',
  }

  it('shows the change beside the text in use, and rejecting needs a reason', async () => {
    let decided: unknown
    fakeGateway({
      'GET /auth/me': () => ({ body: doctor }),
      'GET /knowledge-base/reviews': () => ({ body: decided ? [] : [review] }),
      'POST /knowledge-base/reviews/v9/reject': (_url, init) => {
        decided = JSON.parse(String(init.body))
        return { body: { versionId: 'v9', decision: 'REJECTED' } }
      },
    })
    renderAt('/doctor/knowledge-review')
    const user = userEvent.setup()

    expect(await screen.findByText('Diabetes, high blood pressure, anemia.')).toBeInTheDocument()
    expect(screen.getByText('Diabetes, high blood pressure.')).toBeInTheDocument()
    const reject = screen.getByRole('button', { name: 'Reject' })
    expect(reject).toBeDisabled()
    await user.type(screen.getByRole('textbox', { name: 'Comment (needed to reject)' }), 'Anemia is not ours.')
    await user.click(reject)

    expect(await screen.findByText('Rejected. The approved text stays in use.')).toBeInTheDocument()
    expect(decided).toEqual({ comment: 'Anemia is not ours.' })
  })
})
