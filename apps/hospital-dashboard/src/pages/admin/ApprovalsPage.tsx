import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Paper from '@mui/material/Paper'
import Skeleton from '@mui/material/Skeleton'
import Snackbar from '@mui/material/Snackbar'
import Tab from '@mui/material/Tab'
import Tabs from '@mui/material/Tabs'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { decideApproval, listApprovals, type ApprovalStatus, type ServiceApproval } from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { cairoDate, formatShortDay, formatTime } from '../../time.ts'
import { currentLanguage, errorMessage, localized } from '../../translations/i18n.ts'
import { PageBody, PageHeader } from './AdminLayout.tsx'

type Decision = 'APPROVED' | 'REJECTED'

/**
 * `/admin/approvals` (KAN-59): doctors' requests for a service. Pending ones,
 * oldest first, to approve or reject with a comment; and the decided ones.
 * No patient is named: admins never see who the patient is.
 */
export function ApprovalsPage() {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const [status, setStatus] = useState<ApprovalStatus>('PENDING')
  const [deciding, setDeciding] = useState<{ approval: ServiceApproval; decision: Decision } | null>(null)
  const [toast, setToast] = useState<{ message: string; error: boolean } | null>(null)
  const approvals = useQuery({ queryKey: ['admin', 'approvals', status], queryFn: () => listApprovals(status) })

  const when = (iso: string) => `${formatShortDay(cairoDate(new Date(iso)), lang)} · ${formatTime(iso, lang)}`

  return (
    <PageBody>
      <PageHeader title={t('approvals.title')} intro={t('approvals.intro')} />
      <Tabs value={status} onChange={(_e, v: ApprovalStatus) => setStatus(v)} sx={{ mb: 2 }} aria-label={t('approvals.filter')}>
        <Tab value="PENDING" label={t('approvals.status.PENDING')} />
        <Tab value="APPROVED" label={t('approvals.status.APPROVED')} />
        <Tab value="REJECTED" label={t('approvals.status.REJECTED')} />
      </Tabs>
      {approvals.isPending ? (
        <Skeleton variant="rounded" height={160} />
      ) : approvals.isError ? (
        <Alert severity="error" action={<Button color="inherit" onClick={() => void approvals.refetch()}>{t('common.retry')}</Button>}>
          {errorMessage(approvals.error)}
        </Alert>
      ) : approvals.data.length === 0 ? (
        <Typography>{t(`approvals.empty.${status}`)}</Typography>
      ) : (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1.5 }}>
          {approvals.data.map((a) => (
            <Paper component="li" key={a.id} sx={{ p: 2, display: 'grid', gap: 0.75 }}>
              <Typography variant="h3" component="h2" sx={{ overflowWrap: 'anywhere' }}>
                {a.service}
              </Typography>
              <Typography variant="body2" sx={{ color: color.muted }}>
                {t('approvals.askedBy', { doctor: a.doctor.name, department: localized(a.department), when: when(a.createdAt) })}
              </Typography>
              <Typography sx={{ overflowWrap: 'anywhere' }}>{a.reason}</Typography>
              {a.status === 'PENDING' ? (
                <Box sx={{ display: 'flex', gap: 1, mt: 0.5 }}>
                  <Button variant="contained" onClick={() => setDeciding({ approval: a, decision: 'APPROVED' })}
                    aria-label={t('approvals.approveNamed', { service: a.service })}>
                    {t('approvals.approve')}
                  </Button>
                  <Button color="error" variant="outlined" onClick={() => setDeciding({ approval: a, decision: 'REJECTED' })}
                    aria-label={t('approvals.rejectNamed', { service: a.service })}>
                    {t('approvals.reject')}
                  </Button>
                </Box>
              ) : (
                <Typography variant="body2" sx={{ color: color.muted }}>
                  {t(`approvals.decided.${a.status}`, { name: a.decidedBy?.name ?? '', when: a.decidedAt ? when(a.decidedAt) : '' })}
                  {a.decisionComment ? ` · ${a.decisionComment}` : ''}
                </Typography>
              )}
            </Paper>
          ))}
        </Box>
      )}
      {deciding && (
        <DecisionDialog
          approval={deciding.approval}
          decision={deciding.decision}
          onClose={() => setDeciding(null)}
          onDone={(message, error) => {
            if (!error) setDeciding(null)
            setToast({ message, error })
          }}
        />
      )}
      <Snackbar open={Boolean(toast)} autoHideDuration={toast?.error ? 8000 : 4000} onClose={() => setToast(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity={toast?.error ? 'error' : 'success'} variant="filled" onClose={() => setToast(null)} sx={{ minWidth: 320 }}>
          {toast?.message}
        </Alert>
      </Snackbar>
    </PageBody>
  )
}

function DecisionDialog({
  approval,
  decision,
  onClose,
  onDone,
}: {
  approval: ServiceApproval
  decision: Decision
  onClose(): void
  onDone(message: string, error: boolean): void
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [comment, setComment] = useState('')
  const [tried, setTried] = useState(false)
  const needsComment = decision === 'REJECTED'

  const decide = useMutation({
    mutationFn: () => decideApproval(approval.id, { decision, ...(comment.trim() && { comment: comment.trim() }) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'approvals'] })
      onDone(t(`approvals.done.${decision}`, { service: approval.service }), false)
    },
    onError: (error) => onDone(errorMessage(error), true),
  })

  const submit = () => {
    setTried(true)
    if (needsComment && !comment.trim()) return
    decide.mutate()
  }

  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{t(`approvals.confirm.${decision}`, { service: approval.service })}</DialogTitle>
      <DialogContent>
        <TextField
          label={needsComment ? t('approvals.commentRequired') : t('approvals.commentOptional')}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          multiline
          minRows={2}
          fullWidth
          required={needsComment}
          error={tried && needsComment && !comment.trim()}
          helperText={tried && needsComment && !comment.trim() ? t('approvals.sayWhy') : t('approvals.commentHint')}
          slotProps={{ htmlInput: { maxLength: 500 } }}
          sx={{ mt: 1 }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="contained" color={decision === 'REJECTED' ? 'error' : 'primary'} onClick={submit} disabled={decide.isPending}>
          {t(`approvals.${decision === 'APPROVED' ? 'approve' : 'reject'}`)}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
