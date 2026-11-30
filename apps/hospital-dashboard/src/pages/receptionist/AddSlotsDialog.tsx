import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Checkbox from '@mui/material/Checkbox'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import FormControl from '@mui/material/FormControl'
import FormControlLabel from '@mui/material/FormControlLabel'
import FormGroup from '@mui/material/FormGroup'
import FormLabel from '@mui/material/FormLabel'
import MenuItem from '@mui/material/MenuItem'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useMutation } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { createClinicSlots, type Clinic, type Doctor } from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { currentLanguage, errorMessage } from '../../translations/i18n.ts'
import { formatShortDay } from '../../time.ts'
import { slotsPerDay } from './schedule.ts'

const LENGTHS = [10, 15, 20, 30, 45, 60]
const MAX_SLOTS = 200

interface AddSlotsDialogProps {
  open: boolean
  clinic: Clinic
  doctors: Doctor[]
  /** The week on screen; days before `today` can't be picked. */
  days: string[]
  today: string
  onClose(): void
  onCreated(created: number, skipped: number): void
}

/** Adds a run of slots for one doctor: the same times on each ticked day of the week on screen. */
export function AddSlotsDialog(props: AddSlotsDialogProps) {
  return (
    <Dialog open={props.open} onClose={props.onClose} maxWidth="sm" fullWidth aria-labelledby="add-slots-title">
      {props.open && <AddSlotsForm {...props} />}
    </Dialog>
  )
}

function AddSlotsForm({ clinic, doctors, days, today, onClose, onCreated }: AddSlotsDialogProps) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const [doctorId, setDoctorId] = useState(doctors.length === 1 ? doctors[0].id : '')
  const [picked, setPicked] = useState<string[]>(() => days.filter((d) => d >= today))
  const [startTime, setStartTime] = useState('09:00')
  const [endTime, setEndTime] = useState('13:00')
  const [slotMinutes, setSlotMinutes] = useState(15)
  const [touched, setTouched] = useState(false)

  const perDay = slotsPerDay(startTime, endTime, slotMinutes)
  const total = perDay * picked.length
  const problems = {
    doctor: !doctorId,
    days: picked.length === 0,
    times: perDay === 0,
    tooMany: total > MAX_SLOTS,
  }
  const invalid = Object.values(problems).some(Boolean)
  const number = (n: number) => n.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB')

  const create = useMutation({
    mutationFn: () => createClinicSlots(clinic.id, { doctorId, days: picked, startTime, endTime, slotMinutes }),
    onSuccess: (result) => onCreated(result.created.length, result.skipped),
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (!invalid) create.mutate()
  }

  return (
    <Box component="form" onSubmit={submit} noValidate>
      <DialogTitle id="add-slots-title">{t('schedule.addTitle')}</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2.5, pt: '8px !important' }}>
        {doctors.length === 0 ? (
          <Alert severity="info">{t('schedule.noDoctors')}</Alert>
        ) : (
          <TextField
            select
            label={t('schedule.doctor')}
            value={doctorId}
            onChange={(e) => setDoctorId(e.target.value)}
            error={touched && problems.doctor}
            helperText={touched && problems.doctor ? t('schedule.doctorRequired') : ' '}
            required
          >
            {doctors.map((d) => (
              <MenuItem key={d.id} value={d.id}>
                {d.name}
              </MenuItem>
            ))}
          </TextField>
        )}

        <FormControl component="fieldset" error={touched && problems.days}>
          <FormLabel component="legend">{t('schedule.days')}</FormLabel>
          <FormGroup row>
            {days.map((day) => (
              <FormControlLabel
                key={day}
                disabled={day < today}
                control={
                  <Checkbox
                    checked={picked.includes(day)}
                    onChange={(e) => setPicked((p) => (e.target.checked ? [...p, day].sort() : p.filter((d) => d !== day)))}
                  />
                }
                label={formatShortDay(day, lang)}
              />
            ))}
          </FormGroup>
          {touched && problems.days && (
            <Typography variant="body2" sx={{ color: color.now }}>
              {t('schedule.daysRequired')}
            </Typography>
          )}
        </FormControl>

        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, 1fr)' }, gap: 2 }}>
          <TextField
            type="time"
            label={t('schedule.startTime')}
            value={startTime}
            onChange={(e) => setStartTime(e.target.value)}
            slotProps={{ inputLabel: { shrink: true }, htmlInput: { step: 300, dir: 'ltr' } }}
            required
          />
          <TextField
            type="time"
            label={t('schedule.endTime')}
            value={endTime}
            onChange={(e) => setEndTime(e.target.value)}
            error={touched && problems.times}
            slotProps={{ inputLabel: { shrink: true }, htmlInput: { step: 300, dir: 'ltr' } }}
            required
          />
          <TextField select label={t('schedule.slotLength')} value={slotMinutes} onChange={(e) => setSlotMinutes(Number(e.target.value))}>
            {LENGTHS.map((m) => (
              <MenuItem key={m} value={m}>
                {t('schedule.minutes', { count: m })}
              </MenuItem>
            ))}
          </TextField>
        </Box>

        <Alert severity={problems.times || problems.tooMany ? 'warning' : 'info'} aria-live="polite">
          {problems.times
            ? t('schedule.timesInvalid')
            : problems.tooMany
              ? t('schedule.tooMany', { max: number(MAX_SLOTS) })
              : t('schedule.preview', { perDay: number(perDay), total: number(total) })}
        </Alert>
        <Typography variant="body2" sx={{ color: color.muted }}>
          {t('schedule.skipNote')}
        </Typography>
        {create.isError && <Alert severity="error">{errorMessage(create.error)}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button type="submit" variant="contained" disabled={create.isPending || doctors.length === 0}>
          {create.isPending ? t('schedule.adding') : t('schedule.addConfirm')}
        </Button>
      </DialogActions>
    </Box>
  )
}
