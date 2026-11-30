import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import Skeleton from '@mui/material/Skeleton'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { getVisitApprovals, requestApproval, type Appointment, type ApprovalStatus } from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { errorMessage } from '../../translations/i18n.ts'

type Toast = (message: string, error?: boolean) => void

const STATUS_COLOR: Record<ApprovalStatus, 'warning' | 'success' | 'error'> = { PENDING: 'warning', APPROVED: 'success', REJECTED: 'error' }

/**
 * The Approvals tab (KAN-59): ask the hospital's admins to approve a service
 * for this patient, and see each request's decision. Admins don't see who the
 * patient is, and the text mustn't hold clinical notes.
 */
export function ApprovalsSection({ appointment, onToast }: { appointment: Appointment; onToast: Toast }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const key = ['approvals', appointment.id]
  const approvals = useQuery({ queryKey: key, queryFn: () => getVisitApprovals(appointment.id) })
  const canAsk = appointment.status === 'IN_CONSULTATION' || appointment.status === 'COMPLETED'
  const [service, setService] = useState('')
  const [reason, setReason] = useState('')
  const [tried, setTried] = useState(false)

  const ask = useMutation({
    mutationFn: () => requestApproval(appointment.id, { service: service.trim(), reason: reason.trim() }),
    onSuccess: (a) => {
      void queryClient.invalidateQueries({ queryKey: key })
      onToast(t('approvals.asked', { service: a.service }))
      setService('')
      setReason('')
      setTried(false)
    },
    onError: (error) => onToast(errorMessage(error), true),
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTried(true)
    if (service.trim() && reason.trim()) ask.mutate()
  }

  return (
    <Box sx={{ display: 'grid', gap: 3 }}>
      {canAsk ? (
        <Box component="form" onSubmit={submit} noValidate sx={{ display: 'grid', gap: 2 }} aria-labelledby="ask-approval">
          <Typography id="ask-approval" variant="h3" component="h3">
            {t('approvals.askTitle')}
          </Typography>
          <Typography variant="body2" sx={{ color: color.muted }}>
            {t('approvals.askIntro')}
          </Typography>
          <TextField
            label={t('approvals.service')}
            value={service}
            onChange={(e) => setService(e.target.value)}
            required
            error={tried && !service.trim()}
            helperText={tried && !service.trim() ? t('approvals.serviceRequired') : undefined}
            slotProps={{ htmlInput: { maxLength: 200 } }}
          />
          <TextField
            label={t('approvals.reason')}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            required
            multiline
            minRows={3}
            error={tried && !reason.trim()}
            helperText={tried && !reason.trim() ? t('common.reasonRequired') : t('approvals.reasonHint')}
            slotProps={{ htmlInput: { maxLength: 1000 } }}
          />
          <Box>
            <Button type="submit" variant="contained" disabled={ask.isPending}>
              {ask.isPending ? t('common.saving') : t('approvals.ask')}
            </Button>
          </Box>
        </Box>
      ) : (
        <Alert severity="info">{t('approvals.notYet')}</Alert>
      )}

      <Box component="section" aria-labelledby="approvals-asked">
        <Typography id="approvals-asked" variant="h3" component="h3" sx={{ mb: 1 }}>
          {t('approvals.askedTitle')}
        </Typography>
        {approvals.isPending ? (
          <Skeleton variant="rounded" height={64} />
        ) : approvals.isError ? (
          <Alert severity="error" action={<Button color="inherit" onClick={() => void approvals.refetch()}>{t('common.retry')}</Button>}>
            {errorMessage(approvals.error)}
          </Alert>
        ) : approvals.data.length === 0 ? (
          <Typography sx={{ color: color.muted }}>{t('approvals.noneAsked')}</Typography>
        ) : (
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1 }}>
            {approvals.data.map((a) => (
              <Box component="li" key={a.id} sx={{ border: `1px solid ${color.rule}`, borderRadius: 1, p: 1.5, display: 'grid', gap: 0.5 }}>
                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                  <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{a.service}</Typography>
                  <Chip size="small" color={STATUS_COLOR[a.status]} label={t(`approvals.status.${a.status}`)} />
                </Box>
                {a.decisionComment && (
                  <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                    {t('approvals.comment', { comment: a.decisionComment })}
                  </Typography>
                )}
              </Box>
            ))}
          </Box>
        )}
      </Box>
    </Box>
  )
}
