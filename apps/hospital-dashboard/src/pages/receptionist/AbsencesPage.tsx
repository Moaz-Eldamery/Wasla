import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import MenuItem from '@mui/material/MenuItem'
import Paper from '@mui/material/Paper'
import Skeleton from '@mui/material/Skeleton'
import Snackbar from '@mui/material/Snackbar'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { AppShell } from '../../components/AppShell.tsx'
import { getClinicAbsences, markDoctorAway, reassignAppointment, type Clinic, type SlotSuggestion } from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { cairoDate, formatShortDay, formatTime } from '../../time.ts'
import { currentLanguage, errorMessage, localized } from '../../translations/i18n.ts'
import { useNow } from '../../useNow.ts'
import { ReceptionTabs, useClinicDoctors, useReceptionClinic } from './ReceptionFrame.tsx'

/**
 * Doctor away (KAN-54): mark one of the clinic's doctors away for some days
 * (their free slots are blocked), then move each patient booked in those days
 * with one click to a suggested slot: other doctors of the department first,
 * then the same doctor once they're back.
 */
export function AbsencesPage() {
  const { t } = useTranslation()
  const { clinics, clinic, controls } = useReceptionClinic()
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
          <Box sx={{ p: { xs: 2, md: 3 }, display: 'grid', gap: 2, gridTemplateColumns: { lg: 'minmax(320px, 400px) 1fr' }, alignItems: 'start' }}>
            <MarkAwayForm clinic={clinic} onToast={(message, error) => setToast({ message, error })} />
            <ToMove clinic={clinic} onToast={(message, error) => setToast({ message, error })} />
          </Box>
        </>
      )}
      <Snackbar open={Boolean(toast)} autoHideDuration={toast?.error ? 8000 : 4000} onClose={() => setToast(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity={toast?.error ? 'error' : 'success'} variant="filled" onClose={() => setToast(null)} sx={{ minWidth: 320 }}>
          {toast?.message}
        </Alert>
      </Snackbar>
    </AppShell>
  )
}

function MarkAwayForm({ clinic, onToast }: { clinic: Clinic; onToast(message: string, error: boolean): void }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const today = cairoDate(useNow())
  const doctors = useClinicDoctors(clinic)
  const [doctorId, setDoctorId] = useState('')
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(today)
  const [reason, setReason] = useState('')
  const [tried, setTried] = useState(false)

  const mark = useMutation({
    mutationFn: () => markDoctorAway(clinic.id, { doctorId, from, to, reason: reason.trim() }),
    onSuccess: ({ absence, blocked }) => {
      void queryClient.invalidateQueries({ queryKey: ['clinic', clinic.id] })
      onToast(t('absence.marked', { name: absence.doctor.name, count: blocked }), false)
      setReason('')
      setTried(false)
    },
    onError: (error) => onToast(errorMessage(error), true),
  })

  const backwards = to < from
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTried(true)
    if (doctorId && reason.trim() && !backwards) mark.mutate()
  }

  return (
    <Paper component="form" onSubmit={submit} noValidate sx={{ p: { xs: 2, md: 3 }, display: 'grid', gap: 2 }} aria-labelledby="mark-away-title">
      <Typography id="mark-away-title" variant="h1" component="h1">
        {t('absence.title')}
      </Typography>
      <Typography variant="body2" sx={{ color: color.muted }}>
        {t('absence.intro')}
      </Typography>
      <TextField
        select
        label={t('absence.doctor')}
        value={doctorId}
        onChange={(e) => setDoctorId(e.target.value)}
        required
        error={tried && !doctorId}
        helperText={tried && !doctorId ? t('absence.chooseDoctor') : undefined}
      >
        {(doctors.data ?? []).map((d) => (
          <MenuItem key={d.id} value={d.id}>
            {d.name}
          </MenuItem>
        ))}
      </TextField>
      <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2 }}>
        <TextField type="date" label={t('absence.from')} value={from} onChange={(e) => setFrom(e.target.value)} slotProps={{ inputLabel: { shrink: true }, htmlInput: { min: today } }} />
        <TextField
          type="date"
          label={t('absence.to')}
          value={to}
          onChange={(e) => setTo(e.target.value)}
          error={backwards}
          helperText={backwards ? t('absence.backwards') : undefined}
          slotProps={{ inputLabel: { shrink: true }, htmlInput: { min: from } }}
        />
      </Box>
      <TextField
        label={t('common.reason')}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        required
        error={tried && !reason.trim()}
        helperText={tried && !reason.trim() ? t('common.reasonRequired') : t('absence.reasonHint')}
        slotProps={{ htmlInput: { maxLength: 300 } }}
      />
      <Box>
        <Button type="submit" variant="contained" disabled={mark.isPending}>
          {mark.isPending ? t('common.saving') : t('absence.mark')}
        </Button>
      </Box>
    </Paper>
  )
}

function ToMove({ clinic, onToast }: { clinic: Clinic; onToast(message: string, error: boolean): void }) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const queryClient = useQueryClient()
  const data = useQuery({ queryKey: ['clinic', clinic.id, 'absences'], queryFn: () => getClinicAbsences(clinic.id) })
  const when = (iso: string) => `${formatShortDay(cairoDate(new Date(iso)), lang)} · ${formatTime(iso, lang)}`

  const move = useMutation({
    mutationFn: ({ appointmentId, slot }: { appointmentId: string; slot: SlotSuggestion; name: string }) => reassignAppointment(appointmentId, slot.slotId),
    onSuccess: (_moved, { slot, name }) => {
      void queryClient.invalidateQueries({ queryKey: ['clinic'] })
      onToast(t('absence.moved', { name, doctor: slot.doctor.name, when: when(slot.startsAt) }), false)
    },
    onError: (error) => {
      void data.refetch()
      onToast(errorMessage(error), true)
    },
  })

  return (
    <Paper component="section" aria-labelledby="to-move-title" sx={{ p: { xs: 2, md: 3 }, display: 'grid', gap: 2 }}>
      <Typography id="to-move-title" variant="h2" component="h2">
        {t('absence.toMoveTitle')}
      </Typography>
      {data.isPending ? (
        <Skeleton variant="rounded" height={160} />
      ) : data.isError ? (
        <Alert severity="error" action={<Button color="inherit" onClick={() => void data.refetch()}>{t('common.retry')}</Button>}>
          {errorMessage(data.error)}
        </Alert>
      ) : (
        <>
          {data.data.absences.length > 0 && (
            <Box component="ul" sx={{ m: 0, pl: 2.5, color: color.muted }} aria-label={t('absence.listLabel')}>
              {data.data.absences.map((a) => (
                <Typography component="li" variant="body2" key={a.id}>
                  {t('absence.away', { name: a.doctor.name, from: formatShortDay(a.from, lang), to: formatShortDay(a.to, lang), reason: a.reason })}
                </Typography>
              ))}
            </Box>
          )}
          {data.data.toMove.length === 0 ? (
            <Typography>{t('absence.nothingToMove')}</Typography>
          ) : (
            <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1.5 }}>
              {data.data.toMove.map(({ appointment, suggestions }) => (
                <Box component="li" key={appointment.id} sx={{ border: `1px solid ${color.rule}`, borderRadius: 1, p: 1.5, display: 'grid', gap: 1 }}>
                  <Typography sx={{ fontWeight: 600 }}>
                    <bdi>{appointment.patient.name}</bdi> · {when(appointment.startsAt)} · {appointment.doctor.name}
                  </Typography>
                  {suggestions.length === 0 ? (
                    <Typography variant="body2" sx={{ color: color.muted }}>
                      {t('absence.noSuggestions')}
                    </Typography>
                  ) : (
                    <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                      {suggestions.map((s) => (
                        <Button
                          key={s.slotId}
                          size="small"
                          variant={s.kind === 'OTHER_DOCTOR' ? 'outlined' : 'text'}
                          disabled={move.isPending}
                          onClick={() => move.mutate({ appointmentId: appointment.id, slot: s, name: appointment.patient.name })}
                          aria-label={t('absence.moveTo', { name: appointment.patient.name, doctor: s.doctor.name, when: when(s.startsAt) })}
                        >
                          {s.doctor.name} · {when(s.startsAt)}
                          {s.clinic.id !== clinic.id ? ` · ${localized(s.clinic.name)}` : ''}
                        </Button>
                      ))}
                    </Box>
                  )}
                </Box>
              ))}
            </Box>
          )}
        </>
      )}
    </Paper>
  )
}
