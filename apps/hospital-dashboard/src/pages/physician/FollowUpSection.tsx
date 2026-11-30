import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import MenuItem from '@mui/material/MenuItem'
import Skeleton from '@mui/material/Skeleton'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { getFollowUp, requestFollowUp, type Appointment, type FollowUp } from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { cairoDate, formatShortDay, formatTime } from '../../time.ts'
import { currentLanguage, errorMessage } from '../../translations/i18n.ts'

const WEEKS = [1, 2, 3, 4, 6, 8, 12, 26, 52]

/** Whole weeks between the visit's day and the follow-up's due day. */
function weeksOf(followUp: FollowUp, appointment: Appointment): number {
  const visitDay = cairoDate(new Date(appointment.startsAt))
  return Math.round((Date.parse(followUp.dueOn) - Date.parse(visitDay)) / (7 * 86_400_000))
}

/**
 * Request a follow-up from the visit (KAN-43): come back in about N weeks,
 * with an optional note for the patient. It can be changed until the patient
 * books it.
 */
export function FollowUpSection({ appointment, onToast }: { appointment: Appointment; onToast(message: string, error?: boolean): void }) {
  const { t } = useTranslation()
  const followUp = useQuery({ queryKey: ['followUp', appointment.id], queryFn: () => getFollowUp(appointment.id) })

  if (appointment.status !== 'IN_CONSULTATION' && appointment.status !== 'COMPLETED') {
    return <Alert severity="info">{t('followUp.notYet')}</Alert>
  }
  if (followUp.isPending) return <Skeleton variant="rounded" height={160} />
  if (followUp.isError) {
    return (
      <Alert severity="error" action={<Button color="inherit" onClick={() => void followUp.refetch()}>{t('common.retry')}</Button>}>
        {errorMessage(followUp.error)}
      </Alert>
    )
  }
  return <FollowUpForm key={followUp.data?.id ?? 'new'} appointment={appointment} current={followUp.data} onToast={onToast} />
}

function FollowUpForm({ appointment, current, onToast }: { appointment: Appointment; current: FollowUp | null; onToast(message: string, error?: boolean): void }) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const queryClient = useQueryClient()
  const [weeks, setWeeks] = useState(current ? weeksOf(current, appointment) : 4)
  const [note, setNote] = useState(current?.note ?? '')

  const save = useMutation({
    mutationFn: () => requestFollowUp(appointment.id, { weeks, note: note.trim() || undefined }),
    onSuccess: (saved) => {
      queryClient.setQueryData(['followUp', appointment.id], saved)
      void queryClient.invalidateQueries({ queryKey: ['doctor', 'todo'] })
      onToast(t(current ? 'followUp.updated' : 'followUp.requested', { name: appointment.patient.name }))
    },
    onError: (error) => onToast(errorMessage(error), true),
  })

  if (current?.bookedAppointment) {
    const when = `${formatShortDay(cairoDate(new Date(current.bookedAppointment.startsAt)), lang)} · ${formatTime(current.bookedAppointment.startsAt, lang)}`
    return <Alert severity="success">{t('followUp.booked', { when })}</Alert>
  }

  const weekOptions = WEEKS.includes(weeks) ? WEEKS : [...WEEKS, weeks].sort((a, b) => a - b)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    save.mutate()
  }

  return (
    <Box component="form" onSubmit={submit} sx={{ display: 'grid', gap: 2 }}>
      <Typography variant="body2" sx={{ color: color.muted }}>
        {t('followUp.intro')}
      </Typography>
      {current && (
        <Alert severity="info">{t('followUp.pending', { day: formatShortDay(current.dueOn, lang) })}</Alert>
      )}
      <TextField select label={t('followUp.weeks')} value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
        {weekOptions.map((w) => (
          <MenuItem key={w} value={w}>
            {t('followUp.inWeeks', { count: w })}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        label={t('followUp.note')}
        helperText={t('followUp.noteHint')}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        multiline
        minRows={2}
        slotProps={{ htmlInput: { maxLength: 500 } }}
      />
      <Box>
        <Button type="submit" variant="contained" disabled={save.isPending}>
          {save.isPending ? t('common.saving') : t(current ? 'followUp.update' : 'followUp.request')}
        </Button>
      </Box>
    </Box>
  )
}
