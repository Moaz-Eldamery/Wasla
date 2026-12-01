import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import CircularProgress from '@mui/material/CircularProgress'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Navigate, Route, Routes } from 'react-router'
import { AppShell } from './components/AppShell.tsx'
import { NotAllowed } from './components/NotAllowed.tsx'
import type { StaffRole } from './lib/api.ts'
import { LoginPage } from './LoginPage.tsx'
import { AdminLayout } from './pages/admin/AdminLayout.tsx'
import { ApprovalsPage } from './pages/admin/ApprovalsPage.tsx'
import { KnowledgePage } from './pages/admin/KnowledgePage.tsx'
import { KnowledgeReviewPage } from './pages/physician/KnowledgeReview.tsx'
import { AuditPage } from './pages/admin/AuditPage.tsx'
import { ChatPage } from './pages/admin/ChatPage.tsx'
import { HospitalPage } from './pages/admin/HospitalPage.tsx'
import { StaffPage } from './pages/admin/StaffPage.tsx'
import { StatisticsPage } from './pages/admin/StatisticsPage.tsx'
import { LabPage } from './pages/lab/LabPage.tsx'
import { DoctorPage } from './pages/physician/DoctorPage.tsx'
import { AbsencesPage } from './pages/receptionist/AbsencesPage.tsx'
import { ReferralsPage } from './pages/receptionist/ReferralsPage.tsx'
import { SchedulePage } from './pages/receptionist/SchedulePage.tsx'
import { TodayPage } from './pages/receptionist/TodayPage.tsx'
import { AdminPage } from './pages/admin/AdminPage.tsx'
import { homePathFor } from './roles.ts'
import { useSession } from './session.tsx'

/**
 * Shows `children` only to a signed-in staff member with `role`. Signed-out
 * visitors go to login; staff without the role see "not allowed".
 */
function RequireRole({ role, children }: { role?: StaffRole; children: ReactNode }) {
  const { state } = useSession()
  if (state.status === 'loading') return <FullPageSpinner />
  if (state.status === 'signed-out' || state.user.type !== 'STAFF') return <Navigate to="/login" replace />
  if (role && !state.user.roles.includes(role)) return <NotAllowed role={role} />
  return <>{children}</>
}

/** `/` sends staff to their first role's screen. */
function Home() {
  const { t } = useTranslation()
  const { state } = useSession()
  if (state.status !== 'signed-in') return null
  const path = homePathFor(state.user)
  if (path) return <Navigate to={path} replace />
  return (
    <AppShell>
      <Box sx={{ p: 3, maxWidth: 640 }}>
        <Alert severity="info">{t('shell.noRoleScreens')}</Alert>
      </Box>
    </AppShell>
  )
}

function FullPageSpinner() {
  const { t } = useTranslation()
  return (
    <Box sx={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }} role="status" aria-label={t('shell.loading')}>
      <CircularProgress />
    </Box>
  )
}

export default function App() {
  const { state } = useSession()
  return (
    <Routes>
      <Route
        path="/login"
        element={
          state.status === 'signed-in' && state.user.type === 'STAFF' ? <Navigate to="/" replace /> : <LoginPage />
        }
      />
      <Route
        path="/reception"
        element={
          <RequireRole role="RECEPTIONIST">
            <TodayPage />
          </RequireRole>
        }
      />
      <Route
        path="/reception/schedule"
        element={
          <RequireRole role="RECEPTIONIST">
            <SchedulePage />
          </RequireRole>
        }
      />
      <Route
        path="/reception/absences"
        element={
          <RequireRole role="RECEPTIONIST">
            <AbsencesPage />
          </RequireRole>
        }
      />
      <Route
        path="/reception/referrals"
        element={
          <RequireRole role="RECEPTIONIST">
            <ReferralsPage />
          </RequireRole>
        }
      />
      <Route
        path="/doctor"
        element={
          <RequireRole role="DOCTOR">
            <DoctorPage />
          </RequireRole>
        }
      />
      <Route
        path="/doctor/knowledge-review"
        element={
          <RequireRole role="DOCTOR">
            <KnowledgeReviewPage />
          </RequireRole>
        }
      />
      <Route
        path="/lab"
        element={
          <RequireRole role="LAB">
            <LabPage />
          </RequireRole>
        }
      />
      <Route
        path="/admin"
        element={
          <RequireRole role="ADMIN">
            <AdminLayout />
          </RequireRole>
        }
      >
        <Route index element={<Navigate to="statistics" replace />} />
        <Route path="statistics" element={<StatisticsPage />} />
        <Route path="assistant" element={<ChatPage />} />
        <Route path="staff" element={<StaffPage />} />
        <Route path="hospital" element={<HospitalPage />} />
        <Route path="audit" element={<AuditPage />} />
        <Route path="approvals" element={<ApprovalsPage />} />
        <Route path="knowledge" element={<KnowledgePage />} />
        <Route path="*" element={<Navigate to="statistics" replace />} />
      </Route>
      <Route
        path="/admin-chatbot"
        element={
          <RequireRole role="ADMIN">
            <AdminPage />
          </RequireRole>
        }
      />
      <Route
        path="/"
        element={
          <RequireRole>
            <Home />
          </RequireRole>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
