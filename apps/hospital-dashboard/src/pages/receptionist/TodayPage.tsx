import MyLocationRounded from '@mui/icons-material/MyLocationRounded'
import PersonAddAlt1Rounded from '@mui/icons-material/PersonAddAlt1Rounded'
import VerticalAlignTopRounded from '@mui/icons-material/VerticalAlignTopRounded'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Paper from '@mui/material/Paper'
import Skeleton from '@mui/material/Skeleton'
import Snackbar from '@mui/material/Snackbar'
import Typography from '@mui/material/Typography'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AppShell } from '../../components/AppShell.tsx'
import { DayBook } from '../../components/DayBook.tsx'
import { QueuePanel } from '../../components/QueuePanel.tsx'
import { UpdatedAt } from '../../components/UpdatedAt.tsx'
import { checkIn, getClinicQueue, listClinicAppointments, markNoShow, movePatientUp, type Appointment } from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { cairoDate, REFRESH_MS } from '../../time.ts'
import { useNow } from '../../useNow.ts'
import { currentLanguage, errorMessage, localized } from '../../translations/i18n.ts'
import { PatientReasonDialog, type PatientReasonTarget } from './PatientReasonDialog.tsx'
import { ReceptionTabs, useReceptionClinic } from './ReceptionFrame.tsx'
import { RepeatVisitsDialog } from './RepeatVisitsDialog.tsx'
import { WalkInDialog } from './WalkInDialog.tsx'

/**
 * The receptionist's day (KAN-17): today's appointments for one clinic on the
 * day book, one-click check-in, and the clinic's queue beside it. A checked-in
 * patient who isn't there when called is marked as a no-show (KAN-26), and a
 * waiting patient can be moved to the front of their doctor's line (KAN-55).
 */
export function TodayPage() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const now = useNow()
  const today = cairoDate(now)
  const nowRef = useRef<HTMLDivElement>(null)
  const [toast, setToast] = useState<{ message: string; error: boolean } | null>(null)
  const [repeatFor, setRepeatFor] = useState<Appointment | null>(null)
  const [walkInOpen, setWalkInOpen] = useState(false)
  const [reasonTarget, setReasonTarget] = useState<PatientReasonTarget | null>(null)

  const { clinics, clinic, controls } = useReceptionClinic()
  const clinicId = clinic?.id

  const appointments = useQuery({
    queryKey: ['clinic', clinicId, 'appointments', today],
    queryFn: () => listClinicAppointments(clinicId!, today),
    enabled: Boolean(clinicId),
    refetchInterval: REFRESH_MS,
  })
  const queue = useQuery({
    queryKey: ['clinic', clinicId, 'queue'],
    queryFn: () => getClinicQueue(clinicId!),
    enabled: Boolean(clinicId),
    refetchInterval: REFRESH_MS,
  })

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['clinic', clinicId] })
  }

  const checkInMutation = useMutation({
    mutationFn: (appointment: Appointment) => checkIn(appointment.id),
    onSuccess: (_updated, appointment) => {
      setToast({ message: t('reception.checkedIn', { name: appointment.patient.name }), error: false })
    },
    onError: (error) => setToast({ message: errorMessage(error), error: true }),
    onSettled: refreshAll,
  })

  const reasonMutation = useMutation({
    mutationFn: ({ target, reason }: { target: PatientReasonTarget; reason: string }) =>
      (target.kind === 'noShow' ? markNoShow : movePatientUp)(target.appointmentId, reason),
    onSuccess: (_updated, { target }) => {
      setReasonTarget(null)
      setToast({ message: t(target.kind === 'noShow' ? 'noShow.done' : 'moveUp.done', { name: target.patientName }), error: false })
    },
    onSettled: refreshAll,
  })
  const openReason = (target: PatientReasonTarget) => {
    reasonMutation.reset()
    setReasonTarget(target)
  }

  // Bring the "now" line into view once the day has loaded.
  const scrolledFor = useRef<string | null>(null)
  useEffect(() => {
    if (!appointments.data || scrolledFor.current === clinicId) return
    scrolledFor.current = clinicId ?? null
    nowRef.current?.scrollIntoView({ block: 'center' })
  }, [appointments.data, clinicId])

  const list = appointments.data ?? []
  const count = (status: Appointment['status']) =>
    list.filter((a) => a.status === status).length.toLocaleString(currentLanguage() === 'ar' ? 'ar-EG' : 'en-GB')
  const counts = {
    booked: count('BOOKED'),
    waiting: count('CHECKED_IN'),
    withDoctor: count('IN_CONSULTATION'),
    done: count('COMPLETED'),
  }
  const pendingId = checkInMutation.isPending ? checkInMutation.variables?.id : undefined

  return (
    <AppShell controls={controls}>
      {clinics.isPending ? (
        <Box sx={{ p: 3 }}>
          <Skeleton variant="rounded" height={420} />
        </Box>
      ) : clinics.isError ? (
        <Box sx={{ p: 3 }}>
          <Alert severity="error" action={<Button color="inherit" onClick={() => void clinics.refetch()}>{t('common.retry')}</Button>}>
            {errorMessage(clinics.error)}
          </Alert>
        </Box>
      ) : !clinic ? (
        <Box sx={{ p: 3, maxWidth: 640 }}>
          <Alert severity="info">{t('reception.noClinics')}</Alert>
        </Box>
      ) : (
        <>
        <ReceptionTabs
          actions={
            <Button variant="contained" startIcon={<PersonAddAlt1Rounded />} onClick={() => setWalkInOpen(true)}>
              {t('walkIn.open')}
            </Button>
          }
        />
        <Box
          sx={{
            flex: 1,
            display: 'grid',
            gridTemplateColumns: { xs: '1fr', lg: 'minmax(0,1fr) 400px' },
            gap: 3,
            p: { xs: 2, md: 3 },
            height: { lg: 'calc(100vh - 64px - 62px)' },
            minHeight: 0,
          }}
        >
          <Paper component="section" aria-labelledby="today-title" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                columnGap: 2,
                rowGap: 0.5,
                px: { xs: 2, md: 2.75 },
                py: 2,
                borderBottom: `1px solid ${color.rule}`,
              }}
            >
              <Box sx={{ minWidth: 0 }}>
                <Typography id="today-title" variant="h2" component="h1">
                  {t('reception.title')}
                </Typography>
                <Typography variant="body2" className="tabular" sx={{ color: color.muted }}>
                  {t('reception.summary', counts)}
                </Typography>
              </Box>
              <Box sx={{ flex: 1 }} />
              <Button size="small" startIcon={<MyLocationRounded />} onClick={() => nowRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })}>
                {t('daybook.jumpToNow')}
              </Button>
              <UpdatedAt at={appointments.dataUpdatedAt} refreshing={appointments.isFetching} onRefresh={refreshAll} />
            </Box>
            <Box sx={{ flex: 1, overflowY: { lg: 'auto' }, px: { xs: 1.5, md: 2.75 }, py: 1.5 }}>
              {appointments.isPending ? (
                <Box sx={{ display: 'grid', gap: 1.25 }} aria-busy>
                  {[0, 1, 2, 3, 4].map((i) => (
                    <Skeleton key={i} variant="rounded" height={58} />
                  ))}
                </Box>
              ) : appointments.isError ? (
                <Alert severity="error" action={<Button color="inherit" onClick={() => void appointments.refetch()}>{t('common.retry')}</Button>}>
                  {t('reception.loadFailed')} {errorMessage(appointments.error)}
                </Alert>
              ) : (
                <>
                  {list.length === 0 && (
                    <Alert severity="info" sx={{ mb: 1.5 }}>
                      {t('reception.noAppointments')}
                    </Alert>
                  )}
                  <DayBook
                    ref={nowRef}
                    appointments={list}
                    now={now}
                    showNow
                    renderAction={(appointment) =>
                      appointment.status === 'BOOKED' ? (
                        <Button
                          variant="contained"
                          fullWidth
                          sx={{ whiteSpace: 'nowrap' }}
                          disabled={Boolean(pendingId)}
                          onClick={() => checkInMutation.mutate(appointment)}
                          aria-label={t('reception.checkInFor', { name: appointment.patient.name })}
                        >
                          {pendingId === appointment.id ? t('reception.checkingIn') : t('reception.checkIn')}
                        </Button>
                      ) : appointment.status === 'CHECKED_IN' ? (
                        <Button
                          variant="outlined"
                          color="error"
                          fullWidth
                          sx={{ whiteSpace: 'nowrap' }}
                          onClick={() =>
                            openReason({
                              kind: 'noShow',
                              appointmentId: appointment.id,
                              patientName: appointment.patient.name,
                              doctorName: appointment.doctor.name,
                            })
                          }
                          aria-label={t('noShow.buttonFor', { name: appointment.patient.name })}
                        >
                          {t('noShow.button')}
                        </Button>
                      ) : appointment.status === 'IN_CONSULTATION' || appointment.status === 'COMPLETED' ? (
                        <Button
                          variant="outlined"
                          fullWidth
                          sx={{ whiteSpace: 'nowrap' }}
                          onClick={() => setRepeatFor(appointment)}
                          aria-label={t('series.buttonFor', { name: appointment.patient.name })}
                        >
                          {t('series.button')}
                        </Button>
                      ) : null
                    }
                  />
                </>
              )}
            </Box>
          </Paper>

          <Paper component="aside" aria-labelledby="queue-title" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
            <Box sx={{ display: 'flex', alignItems: 'center', px: 2.5, py: 2, borderBottom: `1px solid ${color.rule}` }}>
              <Box sx={{ flex: 1 }}>
                <Typography id="queue-title" variant="h2" component="h2">
                  {t('queue.title')}
                </Typography>
                <Typography variant="body2" sx={{ color: color.muted }}>
                  {localized(clinic.name, currentLanguage())} · {t('queue.location', { building: clinic.building, floor: clinic.floor })}
                </Typography>
              </Box>
              <UpdatedAt at={queue.dataUpdatedAt} refreshing={queue.isFetching} onRefresh={refreshAll} />
            </Box>
            <Box sx={{ flex: 1, overflowY: { lg: 'auto' } }}>
              <QueuePanel
                board={queue.data}
                loading={queue.isPending}
                error={queue.error}
                onRetry={() => void queue.refetch()}
                renderWaitingAction={(item, firstInLine) =>
                  firstInLine ? null : (
                    <Button
                      size="small"
                      variant="outlined"
                      startIcon={<VerticalAlignTopRounded />}
                      sx={{ whiteSpace: 'nowrap' }}
                      onClick={() =>
                        openReason({ kind: 'moveUp', appointmentId: item.appointmentId, patientName: item.patientName, doctorName: item.doctorName })
                      }
                      aria-label={t('moveUp.buttonFor', { name: item.patientName })}
                    >
                      {t('moveUp.button')}
                    </Button>
                  )
                }
              />
            </Box>
          </Paper>
        </Box>
        <PatientReasonDialog
          target={reasonTarget}
          pending={reasonMutation.isPending}
          error={reasonMutation.isError ? errorMessage(reasonMutation.error) : null}
          onClose={() => setReasonTarget(null)}
          onConfirm={(reason) => reasonTarget && reasonMutation.mutate({ target: reasonTarget, reason })}
        />
        {repeatFor && (
          <RepeatVisitsDialog
            appointment={repeatFor}
            onClose={() => setRepeatFor(null)}
            onToast={(message, error) => setToast({ message, error })}
          />
        )}
        <WalkInDialog
          open={walkInOpen}
          clinic={clinic}
          onClose={() => setWalkInOpen(false)}
          onDone={(ticket) => {
            setToast({ message: t('walkIn.done', { name: ticket.appointment.patient.name }), error: false })
            refreshAll()
          }}
        />
        </>
      )}
      <Snackbar
        open={Boolean(toast)}
        autoHideDuration={toast?.error ? 8000 : 4000}
        onClose={() => setToast(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity={toast?.error ? 'error' : 'success'} variant="filled" onClose={() => setToast(null)} sx={{ minWidth: 320 }}>
          {toast?.message}
        </Alert>
      </Snackbar>
    </AppShell>
  )
}
