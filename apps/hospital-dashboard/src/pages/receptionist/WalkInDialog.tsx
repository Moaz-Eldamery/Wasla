import PrintRounded from '@mui/icons-material/PrintRounded'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import GlobalStyles from '@mui/material/GlobalStyles'
import Skeleton from '@mui/material/Skeleton'
import Step from '@mui/material/Step'
import StepLabel from '@mui/material/StepLabel'
import Stepper from '@mui/material/Stepper'
import TextField from '@mui/material/TextField'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ApiError,
  createWalkIn,
  listClinicSlots,
  registerWalkInPatient,
  type Clinic,
  type WalkInPatient,
  type WalkInTicket,
} from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { cairoDate, formatDay, formatTime } from '../../time.ts'
import { currentLanguage, errorMessage, localized } from '../../translations/i18n.ts'
import { useNow } from '../../useNow.ts'
import { normalizePhone, PHONE, walkInSlots } from './schedule.ts'

interface WalkInDialogProps {
  open: boolean
  clinic: Clinic
  onClose(): void
  onDone(ticket: WalkInTicket): void
}

/**
 * A walk-in at the desk (KAN-42): register the patient (or find them by
 * phone), pick one of today's free slots, then book and check them in at
 * once and print their ticket.
 */
export function WalkInDialog({ open, clinic, onClose, onDone }: WalkInDialogProps) {
  const { t } = useTranslation()
  const [patient, setPatient] = useState<WalkInPatient | null>(null)
  const [ticket, setTicket] = useState<WalkInTicket | null>(null)
  const step = ticket ? 2 : patient ? 1 : 0

  const close = () => {
    setPatient(null)
    setTicket(null)
    onClose()
  }

  return (
    <Dialog open={open} onClose={close} maxWidth="sm" fullWidth aria-labelledby="walk-in-title">
      <DialogTitle id="walk-in-title">{t('walkIn.title')}</DialogTitle>
      <Box sx={{ px: 3, pb: 1 }} className="wasla-no-print">
        <Stepper activeStep={step} alternativeLabel>
          {(['stepPatient', 'stepSlot', 'stepTicket'] as const).map((key) => (
            <Step key={key}>
              <StepLabel>{t(`walkIn.${key}`)}</StepLabel>
            </Step>
          ))}
        </Stepper>
      </Box>
      {step === 0 && <PatientStep onCancel={close} onFound={setPatient} />}
      {step === 1 && patient && (
        <SlotStep
          clinic={clinic}
          patient={patient}
          onBack={() => setPatient(null)}
          onBooked={(booked) => {
            setTicket(booked)
            onDone(booked)
          }}
        />
      )}
      {step === 2 && ticket && <TicketStep ticket={ticket} onClose={close} />}
    </Dialog>
  )
}

function PatientStep({ onCancel, onFound }: { onCancel(): void; onFound(patient: WalkInPatient): void }) {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [touched, setTouched] = useState(false)
  const normalized = normalizePhone(phone)
  const nameError = touched && name.trim().length < 2
  const phoneError = touched && !PHONE.test(normalized)

  const register = useMutation({
    mutationFn: () => registerWalkInPatient({ name: name.trim(), phone: normalized }),
    onSuccess: onFound,
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (name.trim().length < 2 || !PHONE.test(normalized)) return
    register.mutate()
  }

  return (
    <Box component="form" onSubmit={submit} noValidate>
      <DialogContent sx={{ display: 'grid', gap: 2, pt: 1 }}>
        <Typography variant="body2" sx={{ color: color.muted }}>
          {t('walkIn.patientIntro')}
        </Typography>
        <TextField
          label={t('walkIn.name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={nameError}
          helperText={nameError ? t('walkIn.nameRequired') : ' '}
          autoFocus
          required
          slotProps={{ htmlInput: { maxLength: 100 } }}
        />
        <TextField
          label={t('walkIn.phone')}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          error={phoneError}
          helperText={phoneError ? t('walkIn.phoneInvalid') : t('walkIn.phoneHint')}
          required
          slotProps={{ htmlInput: { inputMode: 'tel', dir: 'ltr' } }}
        />
        {register.isError && (
          <Alert severity="error">
            {register.error instanceof ApiError && register.error.code === 'PHONE_TAKEN'
              ? t('walkIn.phoneTaken')
              : errorMessage(register.error)}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel}>{t('common.cancel')}</Button>
        <Button type="submit" variant="contained" disabled={register.isPending}>
          {register.isPending ? t('walkIn.registering') : t('walkIn.next')}
        </Button>
      </DialogActions>
    </Box>
  )
}

function SlotStep({
  clinic,
  patient,
  onBack,
  onBooked,
}: {
  clinic: Clinic
  patient: WalkInPatient
  onBack(): void
  onBooked(ticket: WalkInTicket): void
}) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const now = useNow()
  const today = cairoDate(now)
  const [slotId, setSlotId] = useState<string | null>(null)

  const slots = useQuery({
    queryKey: ['clinic', clinic.id, 'slots', today, today],
    queryFn: () => listClinicSlots(clinic.id, { from: today, to: today }),
  })
  const free = walkInSlots(slots.data ?? [], now)
  const doctors = [...new Map(free.map((s) => [s.doctor.id, s.doctor])).values()].sort((a, b) => a.name.localeCompare(b.name))

  const book = useMutation({
    mutationFn: () => createWalkIn(clinic.id, { patientId: patient.patient.id, slotId: slotId! }),
    onSuccess: onBooked,
    onError: () => {
      setSlotId(null)
      void slots.refetch()
    },
  })

  return (
    <>
      <DialogContent sx={{ display: 'grid', gap: 2, pt: 1 }}>
        <Alert severity={patient.existing ? 'info' : 'success'}>
          {patient.existing
            ? t('walkIn.existing', { name: patient.patient.name })
            : t('walkIn.registered', { name: patient.patient.name })}
        </Alert>
        <Typography sx={{ fontWeight: 600 }}>{t('walkIn.pickSlot')}</Typography>
        {slots.isPending ? (
          <Skeleton variant="rounded" height={120} />
        ) : slots.isError ? (
          <Alert severity="error" action={<Button color="inherit" onClick={() => void slots.refetch()}>{t('common.retry')}</Button>}>
            {errorMessage(slots.error)}
          </Alert>
        ) : doctors.length === 0 ? (
          <Alert severity="warning">{t('walkIn.noSlots')}</Alert>
        ) : (
          doctors.map((doctor) => (
            <Box key={doctor.id}>
              <Typography variant="body2" sx={{ color: color.inkSoft, fontWeight: 600, mb: 0.75 }}>
                <bdi>{doctor.name}</bdi>
              </Typography>
              <ToggleButtonGroup
                exclusive
                value={slotId}
                onChange={(_e, value: string | null) => setSlotId(value)}
                aria-label={t('walkIn.slotsOf', { name: doctor.name })}
                sx={{ flexWrap: 'wrap', gap: 1, '& .MuiToggleButtonGroup-grouped': { border: `1px solid ${color.rule}`, borderRadius: '8px !important', m: 0 } }}
              >
                {free
                  .filter((s) => s.doctor.id === doctor.id)
                  .map((s) => (
                    <ToggleButton key={s.id} value={s.id} className="tabular" sx={{ px: 1.5, py: 0.75, fontWeight: 600 }}>
                      {formatTime(s.startsAt, lang)}–{formatTime(s.endsAt, lang)}
                    </ToggleButton>
                  ))}
              </ToggleButtonGroup>
            </Box>
          ))
        )}
        {book.isError && <Alert severity="error">{errorMessage(book.error)}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onBack} disabled={book.isPending}>
          {t('walkIn.back')}
        </Button>
        <Button variant="contained" disabled={!slotId || book.isPending} onClick={() => book.mutate()}>
          {book.isPending ? t('walkIn.booking') : t('walkIn.book')}
        </Button>
      </DialogActions>
    </>
  )
}

function TicketStep({ ticket, onClose }: { ticket: WalkInTicket; onClose(): void }) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const { appointment } = ticket
  const number = ticket.queueNumber.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB')
  return (
    <>
      {/* Printing shows the ticket only, not the page behind the dialog. */}
      <GlobalStyles
        styles={{
          '@media print': {
            'body *': { visibility: 'hidden' },
            '.wasla-ticket, .wasla-ticket *': { visibility: 'visible' },
            '.wasla-ticket': { position: 'fixed', insetInlineStart: 0, top: 0, width: '80mm' },
          },
        }}
      />
      <DialogContent sx={{ pt: 1 }}>
        <Box
          className="wasla-ticket"
          sx={{ border: `2px dashed ${color.rule}`, borderRadius: '12px', p: 3, textAlign: 'center', display: 'grid', gap: 1 }}
        >
          <Typography variant="body2" sx={{ color: color.muted, fontWeight: 600 }}>
            {t('app.name')} · {localized(appointment.clinic.name, lang)}
          </Typography>
          <Typography variant="body2" sx={{ color: color.muted }}>
            {t('walkIn.ticketNumber')}
          </Typography>
          <Typography component="p" className="tabular" sx={{ fontSize: '4rem', fontWeight: 700, lineHeight: 1, color: color.brand }}>
            {number}
          </Typography>
          <Typography sx={{ fontWeight: 600, fontSize: '1.125rem' }}>
            <bdi>{appointment.patient.name}</bdi>
          </Typography>
          <Typography>{t('walkIn.ticketDoctor', { name: appointment.doctor.name })}</Typography>
          <Typography className="tabular">
            {formatDay(new Date(appointment.startsAt), lang)} · {formatTime(appointment.startsAt, lang)}
          </Typography>
          <Typography variant="body2">
            {t('queue.location', { building: appointment.clinic.building, floor: appointment.clinic.floor })}
          </Typography>
          <Typography variant="body2" sx={{ color: color.muted }}>
            {localized(appointment.clinic.directions, lang)}
          </Typography>
          <Typography variant="body2" sx={{ color: color.inkSoft, fontWeight: 600 }}>
            {ticket.peopleAhead === 0
              ? t('walkIn.ticketNext')
              : t('walkIn.ticketAhead', { count: ticket.peopleAhead })}
          </Typography>
        </Box>
      </DialogContent>
      <DialogActions className="wasla-no-print">
        <Button onClick={onClose}>{t('walkIn.close')}</Button>
        <Button variant="contained" startIcon={<PrintRounded />} onClick={() => window.print()}>
          {t('walkIn.print')}
        </Button>
      </DialogActions>
    </>
  )
}
