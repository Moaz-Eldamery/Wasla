import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { ScheduleSlot } from '../../lib/api.ts'
import { cairoDate, formatShortDay, formatTime } from '../../time.ts'
import { currentLanguage } from '../../translations/i18n.ts'

export type SlotAction = 'block' | 'cancel'

interface SlotReasonDialogProps {
  action: { kind: SlotAction; slot: ScheduleSlot } | null
  pending: boolean
  onClose(): void
  onConfirm(reason: string): void
}

/** Asks why a slot is being blocked or cancelled. Cancelling a booked slot warns that the patient is told. */
export function SlotReasonDialog({ action, pending, onClose, onConfirm }: SlotReasonDialogProps) {
  return (
    <Dialog open={Boolean(action)} onClose={onClose} maxWidth="xs" fullWidth aria-labelledby="slot-reason-title">
      {action && <ReasonForm key={action.slot.id + action.kind} action={action} pending={pending} onClose={onClose} onConfirm={onConfirm} />}
    </Dialog>
  )
}

function ReasonForm({ action, pending, onClose, onConfirm }: SlotReasonDialogProps & { action: { kind: SlotAction; slot: ScheduleSlot } }) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const [reason, setReason] = useState('')
  const [touched, setTouched] = useState(false)
  const { kind, slot } = action
  const empty = reason.trim().length === 0
  const when = `${formatShortDay(cairoDate(new Date(slot.startsAt)), lang)} · ${formatTime(slot.startsAt, lang)}`

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (!empty) onConfirm(reason.trim())
  }

  return (
    <Box component="form" onSubmit={submit} noValidate>
      <DialogTitle id="slot-reason-title">{t(kind === 'block' ? 'schedule.blockTitle' : 'schedule.cancelTitle')}</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2 }}>
        <Typography className="tabular">
          {when} · <bdi>{slot.doctor.name}</bdi>
        </Typography>
        {kind === 'cancel' && slot.appointment && (
          <Alert severity="warning">{t('schedule.cancelBooked', { name: slot.appointment.patient.name })}</Alert>
        )}
        <TextField
          label={t('schedule.reason')}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          error={touched && empty}
          helperText={touched && empty ? t('schedule.reasonRequired') : kind === 'cancel' && slot.appointment ? t('schedule.reasonShown') : ' '}
          multiline
          minRows={2}
          autoFocus
          required
          slotProps={{ htmlInput: { maxLength: 300 } }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button type="submit" variant="contained" color={kind === 'cancel' ? 'error' : 'primary'} disabled={pending}>
          {t(kind === 'block' ? 'schedule.block' : 'schedule.cancel')}
        </Button>
      </DialogActions>
    </Box>
  )
}
