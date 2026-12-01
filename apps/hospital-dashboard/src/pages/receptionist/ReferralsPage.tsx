import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import FormControlLabel from '@mui/material/FormControlLabel'
import MenuItem from '@mui/material/MenuItem'
import Paper from '@mui/material/Paper'
import Radio from '@mui/material/Radio'
import RadioGroup from '@mui/material/RadioGroup'
import Skeleton from '@mui/material/Skeleton'
import Snackbar from '@mui/material/Snackbar'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AppShell } from '../../components/AppShell.tsx'
import { ReferralStatusChip } from '../physician/ReferralsSection.tsx'
import { bookReferral, listClinicSlots, listPendingReferrals, type Clinic, type Referral } from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { cairoDate, formatShortDay, formatTime } from '../../time.ts'
import { currentLanguage, errorMessage, localized } from '../../translations/i18n.ts'
import { useNow } from '../../useNow.ts'
import { ReceptionTabs, useReceptionClinic } from './ReceptionFrame.tsx'
import { addDays } from './schedule.ts'

/** How far ahead the booking dialog looks for free slots. */
const BOOK_DAYS = 14

/**
 * Referrals to book (KAN-58): patients other departments' doctors referred to
 * the departments of this receptionist's clinics, oldest first. No reason is
 * shown (no medical details at the desk). Book gives the patient one of the
 * department's free slots in a clinic the receptionist works in.
 */
export function ReferralsPage() {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const { clinics, clinic, controls } = useReceptionClinic()
  const referrals = useQuery({ queryKey: ['referrals', 'pending'], queryFn: listPendingReferrals, enabled: Boolean(clinic) })
  const [booking, setBooking] = useState<Referral | null>(null)
  const [toast, setToast] = useState<{ message: string; error: boolean } | null>(null)

  return (
    <AppShell controls={controls}>
      {clinics.isPending ? (
        <Box sx={{ p: 3 }}>
          <Skeleton variant="rounded" height={320} />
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
          <ReceptionTabs />
          <Box sx={{ p: { xs: 2, md: 3 } }}>
            <Paper component="section" aria-labelledby="referrals-title" sx={{ p: { xs: 2, md: 3 } }}>
              <Typography id="referrals-title" variant="h1" component="h1">
                {t('referrals.toBookTitle')}
              </Typography>
              <Typography sx={{ color: color.muted, mt: 0.5, mb: 2 }}>{t('referrals.toBookIntro')}</Typography>
              {referrals.isPending ? (
                <Skeleton variant="rounded" height={120} />
              ) : referrals.isError ? (
                <Alert severity="error" action={<Button color="inherit" onClick={() => void referrals.refetch()}>{t('common.retry')}</Button>}>
                  {errorMessage(referrals.error)}
                </Alert>
              ) : referrals.data.length === 0 ? (
                <Typography>{t('referrals.noneToBook')}</Typography>
              ) : (
                <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1 }}>
                  {referrals.data.map((r) => (
                    <Box
                      component="li"
                      key={r.id}
                      sx={{ border: `1px solid ${color.rule}`, borderRadius: 1, p: 1.5, display: 'grid', gridTemplateColumns: '1fr auto', gap: 1, alignItems: 'center' }}
                    >
                      <Box sx={{ minWidth: 0 }}>
                        <Typography sx={{ fontWeight: 600 }}>
                          <bdi>{r.patient.name}</bdi> → {localized(r.toDepartment.name)}
                        </Typography>
                        {r.status === 'PATIENT_CANCELLED' && <ReferralStatusChip status={r.status} />}
                        <Typography variant="body2" sx={{ color: color.muted }}>
                          {t('referrals.from', { doctor: r.fromDoctor.name, department: localized(r.fromDepartment) })} ·{' '}
                          {formatShortDay(cairoDate(new Date(r.createdAt)), lang)}
                        </Typography>
                      </Box>
                      <Button variant="contained" onClick={() => setBooking(r)} aria-label={t('referrals.bookNamed', { name: r.patient.name })}>
                        {t('referrals.book')}
                      </Button>
                    </Box>
                  ))}
                </Box>
              )}
            </Paper>
          </Box>
        </>
      )}
      {booking && (
        <BookReferralDialog
          referral={booking}
          clinics={(clinics.data ?? []).filter((c) => c.departmentId === booking.toDepartment.id)}
          onClose={() => setBooking(null)}
          onBooked={(message) => {
            setBooking(null)
            setToast({ message, error: false })
          }}
          onError={(message) => setToast({ message, error: true })}
        />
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

function BookReferralDialog({
  referral,
  clinics,
  onClose,
  onBooked,
  onError,
}: {
  referral: Referral
  clinics: Clinic[]
  onClose(): void
  onBooked(message: string): void
  onError(message: string): void
}) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const queryClient = useQueryClient()
  const now = useNow()
  const from = cairoDate(now)
  const to = addDays(from, BOOK_DAYS - 1)
  const [clinicId, setClinicId] = useState(clinics[0]?.id ?? '')
  const [slotId, setSlotId] = useState('')

  const slots = useQuery({
    queryKey: ['clinic', clinicId, 'slots', from, to],
    queryFn: () => listClinicSlots(clinicId, { from, to }),
    enabled: Boolean(clinicId),
    select: (all) => all.filter((s) => s.status === 'OPEN' && !s.appointment && new Date(s.startsAt) > now),
  })

  const book = useMutation({
    mutationFn: () => bookReferral(referral.id, slotId),
    onSuccess: (appointment) => {
      void queryClient.invalidateQueries({ queryKey: ['referrals'] })
      void queryClient.invalidateQueries({ queryKey: ['clinic'] })
      onBooked(
        t('referrals.booked', {
          name: referral.patient.name,
          when: `${formatShortDay(cairoDate(new Date(appointment.startsAt)), lang)} ${formatTime(appointment.startsAt, lang)}`,
        }),
      )
    },
    onError: (error) => {
      void slots.refetch()
      onError(errorMessage(error))
    },
  })

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{t('referrals.bookTitle', { name: referral.patient.name })}</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2 }}>
        {clinics.length === 0 ? (
          <Alert severity="info">{t('referrals.noClinicHere')}</Alert>
        ) : (
          <>
            {clinics.length > 1 && (
              <TextField select label={t('shell.clinic')} value={clinicId} onChange={(e) => { setClinicId(e.target.value); setSlotId('') }} sx={{ mt: 1 }}>
                {clinics.map((c) => (
                  <MenuItem key={c.id} value={c.id}>
                    {localized(c.name)}
                  </MenuItem>
                ))}
              </TextField>
            )}
            {slots.isPending ? (
              <Skeleton variant="rounded" height={120} />
            ) : slots.isError ? (
              <Alert severity="error">{errorMessage(slots.error)}</Alert>
            ) : slots.data.length === 0 ? (
              <Typography>{t('referrals.noFreeSlots', { count: BOOK_DAYS })}</Typography>
            ) : (
              <RadioGroup aria-label={t('referrals.chooseSlot')} value={slotId} onChange={(e) => setSlotId(e.target.value)} sx={{ maxHeight: 320, overflowY: 'auto', flexWrap: 'nowrap' }}>
                {slots.data.map((s) => (
                  <FormControlLabel
                    key={s.id}
                    value={s.id}
                    control={<Radio />}
                    label={`${formatShortDay(cairoDate(new Date(s.startsAt)), lang)} · ${formatTime(s.startsAt, lang)} · ${s.doctor.name}`}
                  />
                ))}
              </RadioGroup>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="contained" onClick={() => book.mutate()} disabled={!slotId || book.isPending}>
          {book.isPending ? t('common.saving') : t('referrals.confirmBook')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
