import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import MenuItem from '@mui/material/MenuItem'
import Skeleton from '@mui/material/Skeleton'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  cancelReferral,
  createReferral,
  getVisitReferrals,
  listDepartments,
  type Appointment,
  type Referral,
  type ReferralStatus,
} from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { cairoDate, formatShortDay, formatTime } from '../../time.ts'
import { currentLanguage, errorMessage, localized } from '../../translations/i18n.ts'

type Toast = (message: string, error?: boolean) => void

const STATUS_COLOR: Record<ReferralStatus, 'default' | 'info' | 'success' | 'warning'> = {
  PENDING: 'warning',
  BOOKED: 'info',
  COMPLETED: 'success',
  CANCELLED: 'default',
  PATIENT_CANCELLED: 'warning',
}

export function ReferralStatusChip({ status }: { status: ReferralStatus }) {
  const { t } = useTranslation()
  return <Chip size="small" color={STATUS_COLOR[status]} label={t(`referrals.status.${status}`)} />
}

/** The visit a referral was booked into, as "Tue 1 Dec · 10:30 with Dr. X". */
export function bookedLabel(referral: Referral, lang: 'en' | 'ar'): string | null {
  const booked = referral.bookedAppointment
  if (!booked) return null
  return `${formatShortDay(cairoDate(new Date(booked.startsAt)), lang)} · ${formatTime(booked.startsAt, lang)} · ${booked.doctorName}`
}

/**
 * The Referrals tab (KAN-58): refer the patient to another clinical
 * department with a reason, and follow each referral's status. A pending one
 * can be cancelled.
 */
export function ReferralsSection({ appointment, onToast }: { appointment: Appointment; onToast: Toast }) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const queryClient = useQueryClient()
  const key = ['referrals', appointment.id]
  const referrals = useQuery({ queryKey: key, queryFn: () => getVisitReferrals(appointment.id) })
  const canRefer = appointment.status === 'IN_CONSULTATION' || appointment.status === 'COMPLETED'

  const cancel = useMutation({
    mutationFn: (r: Referral) => cancelReferral(r.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: key })
      onToast(t('referrals.cancelled'))
    },
    onError: (error) => onToast(errorMessage(error), true),
  })

  return (
    <Box sx={{ display: 'grid', gap: 3 }}>
      {canRefer ? <ReferForm appointment={appointment} onToast={onToast} /> : <Alert severity="info">{t('referrals.notYet')}</Alert>}

      <Box component="section" aria-labelledby="referrals-made">
        <Typography id="referrals-made" variant="h3" component="h3" sx={{ mb: 1 }}>
          {t('referrals.madeTitle')}
        </Typography>
        {referrals.isPending ? (
          <Skeleton variant="rounded" height={64} />
        ) : referrals.isError ? (
          <Alert severity="error" action={<Button color="inherit" onClick={() => void referrals.refetch()}>{t('common.retry')}</Button>}>
            {errorMessage(referrals.error)}
          </Alert>
        ) : referrals.data.made.length === 0 ? (
          <Typography sx={{ color: color.muted }}>{t('referrals.none')}</Typography>
        ) : (
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1 }}>
            {referrals.data.made.map((r) => (
              <Box component="li" key={r.id} sx={{ border: `1px solid ${color.rule}`, borderRadius: 1, p: 1.5, display: 'grid', gap: 0.5 }}>
                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                  <Typography sx={{ fontWeight: 600 }}>{localized(r.toDepartment.name)}</Typography>
                  <ReferralStatusChip status={r.status} />
                </Box>
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{r.reason}</Typography>
                {bookedLabel(r, lang) && (
                  <Typography variant="body2" sx={{ color: color.muted }}>
                    {t('referrals.bookedFor', { when: bookedLabel(r, lang) })}
                  </Typography>
                )}
                {(r.status === 'PENDING' || r.status === 'PATIENT_CANCELLED') && (
                  <Box>
                    <Button size="small" color="error" onClick={() => cancel.mutate(r)} disabled={cancel.isPending}
                      aria-label={t('referrals.cancelNamed', { department: localized(r.toDepartment.name) })}>
                      {t('referrals.cancel')}
                    </Button>
                  </Box>
                )}
              </Box>
            ))}
          </Box>
        )}
      </Box>
    </Box>
  )
}

function ReferForm({ appointment, onToast }: { appointment: Appointment; onToast: Toast }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const departments = useQuery({ queryKey: ['departments'], queryFn: listDepartments, staleTime: 10 * 60_000 })
  const [departmentId, setDepartmentId] = useState('')
  const [reason, setReason] = useState('')
  const [tried, setTried] = useState(false)

  const options = (departments.data ?? []).filter((d) => d.kind === 'CLINICAL' && d.id !== appointment.clinic.departmentId)

  const refer = useMutation({
    mutationFn: () => createReferral(appointment.id, { departmentId, reason: reason.trim() }),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ['referrals', appointment.id] })
      onToast(t('referrals.referred', { name: appointment.patient.name, department: localized(r.toDepartment.name) }))
      setDepartmentId('')
      setReason('')
      setTried(false)
    },
    onError: (error) => onToast(errorMessage(error), true),
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTried(true)
    if (departmentId && reason.trim()) refer.mutate()
  }

  return (
    <Box component="form" onSubmit={submit} noValidate sx={{ display: 'grid', gap: 2 }} aria-labelledby="refer-title">
      <Typography id="refer-title" variant="h3" component="h3">
        {t('referrals.referTitle')}
      </Typography>
      <Typography variant="body2" sx={{ color: color.muted }}>
        {t('referrals.intro')}
      </Typography>
      <TextField
        select
        label={t('referrals.department')}
        value={departmentId}
        onChange={(e) => setDepartmentId(e.target.value)}
        required
        error={tried && !departmentId}
        helperText={tried && !departmentId ? t('referrals.chooseDepartment') : undefined}
      >
        {options.map((d) => (
          <MenuItem key={d.id} value={d.id}>
            {localized(d.name)}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        label={t('referrals.reason')}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        required
        multiline
        minRows={3}
        error={tried && !reason.trim()}
        helperText={tried && !reason.trim() ? t('common.reasonRequired') : t('referrals.reasonHint')}
        slotProps={{ htmlInput: { maxLength: 500 } }}
      />
      <Box>
        <Button type="submit" variant="contained" disabled={refer.isPending}>
          {refer.isPending ? t('common.saving') : t('referrals.refer')}
        </Button>
      </Box>
    </Box>
  )
}
