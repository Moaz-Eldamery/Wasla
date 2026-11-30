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

/** Marking a no-show (KAN-26) or moving a patient to the front of their doctor's line (KAN-55). */
export type PatientAction = 'noShow' | 'moveUp'

export interface PatientReasonTarget {
  kind: PatientAction
  appointmentId: string
  patientName: string
  doctorName: string
}

interface PatientReasonDialogProps {
  target: PatientReasonTarget | null
  pending: boolean
  /** The server's refusal, shown inside the dialog so the reason isn't lost. */
  error?: string | null
  onClose(): void
  onConfirm(reason: string): void
}

const TEXT: Record<PatientAction, { title: string; hint: string; confirm: string; color: 'error' | 'primary' }> = {
  noShow: { title: 'noShow.title', hint: 'noShow.hint', confirm: 'noShow.confirm', color: 'error' },
  moveUp: { title: 'moveUp.title', hint: 'moveUp.hint', confirm: 'moveUp.confirm', color: 'primary' },
}

/** Asks the receptionist why, before an action on a waiting patient that the audit log keeps. */
export function PatientReasonDialog({ target, pending, error, onClose, onConfirm }: PatientReasonDialogProps) {
  return (
    <Dialog open={Boolean(target)} onClose={onClose} maxWidth="xs" fullWidth aria-labelledby="patient-reason-title">
      {target && (
        <ReasonForm
          key={target.appointmentId + target.kind}
          target={target}
          pending={pending}
          error={error}
          onClose={onClose}
          onConfirm={onConfirm}
        />
      )}
    </Dialog>
  )
}

function ReasonForm({ target, pending, error, onClose, onConfirm }: PatientReasonDialogProps & { target: PatientReasonTarget }) {
  const { t } = useTranslation()
  const [reason, setReason] = useState('')
  const [touched, setTouched] = useState(false)
  const empty = reason.trim().length === 0
  const text = TEXT[target.kind]

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (!empty) onConfirm(reason.trim())
  }

  return (
    <Box component="form" onSubmit={submit} noValidate>
      <DialogTitle id="patient-reason-title">{t(text.title)}</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2 }}>
        <Typography>
          <bdi>{target.patientName}</bdi> · <bdi>{target.doctorName}</bdi>
        </Typography>
        <Typography variant="body2">{t(text.hint)}</Typography>
        {error && <Alert severity="error">{error}</Alert>}
        <TextField
          label={t('common.reason')}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          error={touched && empty}
          helperText={touched && empty ? t('common.reasonRequired') : ' '}
          multiline
          minRows={2}
          autoFocus
          required
          slotProps={{ htmlInput: { maxLength: 300 } }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button type="submit" variant="contained" color={text.color} disabled={pending}>
          {t(text.confirm)}
        </Button>
      </DialogActions>
    </Box>
  )
}
