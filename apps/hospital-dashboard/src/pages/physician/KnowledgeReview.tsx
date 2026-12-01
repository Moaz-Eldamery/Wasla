import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Paper from '@mui/material/Paper'
import Skeleton from '@mui/material/Skeleton'
import Snackbar from '@mui/material/Snackbar'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link as RouterLink } from 'react-router'
import { AppShell } from '../../components/AppShell.tsx'
import { decideKnowledgeReview, listKnowledgeReviews, type KnowledgeReview } from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { cairoDate, formatShortDay, formatTime } from '../../time.ts'
import { currentLanguage, errorMessage, localized } from '../../translations/i18n.ts'

const REVIEWS = ['knowledge-reviews']

/** On the doctor's day: a link to the referral changes waiting for a doctor, only when there are some. */
export function KnowledgeReviewBanner() {
  const { t } = useTranslation()
  const reviews = useQuery({ queryKey: REVIEWS, queryFn: listKnowledgeReviews, refetchInterval: 60_000 })
  const count = reviews.data?.length ?? 0
  if (count === 0) return null
  return (
    <Box sx={{ px: { xs: 2, md: 3 }, pt: 2 }}>
      <Alert
        severity="info"
        action={
          <Button color="inherit" component={RouterLink} to="/doctor/knowledge-review">
            {t('knowledgeReview.open')}
          </Button>
        }
      >
        {t('knowledgeReview.banner', { count })}
      </Alert>
    </Box>
  )
}

/**
 * `/doctor/knowledge-review`: changes to the chatbot's referral entries (which
 * department treats which conditions) wait here for a doctor. Approving puts the
 * new text in use at once; rejecting keeps the last approved text.
 */
export function KnowledgeReviewPage() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [toast, setToast] = useState<{ message: string; error: boolean } | null>(null)
  const reviews = useQuery({ queryKey: REVIEWS, queryFn: listKnowledgeReviews })
  const decide = useMutation({
    mutationFn: ({ review, decision, comment }: { review: KnowledgeReview; decision: 'approve' | 'reject'; comment: string }) =>
      decideKnowledgeReview(review.versionId, decision, comment.trim() || undefined),
    onSuccess: (_data, { decision }) => {
      setToast({ message: t(decision === 'approve' ? 'knowledgeReview.approved' : 'knowledgeReview.rejected'), error: false })
      void queryClient.invalidateQueries({ queryKey: REVIEWS })
    },
    onError: (error) => setToast({ message: errorMessage(error), error: true }),
  })

  return (
    <AppShell>
      <Box sx={{ p: { xs: 2, md: 3 }, maxWidth: 1100, mx: 'auto', width: '100%' }}>
        <Button component={RouterLink} to="/doctor" startIcon={<ArrowBackRounded sx={{ transform: 'scaleX(var(--dir-flip, 1))' }} />} sx={{ mb: 1 }}>
          {t('knowledgeReview.back')}
        </Button>
        <Typography variant="h1">{t('knowledgeReview.title')}</Typography>
        <Typography sx={{ color: color.muted, mt: 1, mb: 3, maxWidth: '72ch' }}>{t('knowledgeReview.intro')}</Typography>
        {reviews.isPending ? (
          <Skeleton variant="rounded" height={200} />
        ) : reviews.isError ? (
          <Alert severity="error" action={<Button color="inherit" onClick={() => void reviews.refetch()}>{t('common.retry')}</Button>}>
            {errorMessage(reviews.error)}
          </Alert>
        ) : reviews.data.length === 0 ? (
          <Typography>{t('knowledgeReview.none')}</Typography>
        ) : (
          <Box component="ul" aria-label={t('knowledgeReview.title')} sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 2 }}>
            {reviews.data.map((review) => (
              <ReviewCard key={review.versionId} review={review} busy={decide.isPending} onDecide={(decision, comment) => decide.mutate({ review, decision, comment })} />
            ))}
          </Box>
        )}
      </Box>
      <Snackbar open={Boolean(toast)} autoHideDuration={5000} onClose={() => setToast(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity={toast?.error ? 'error' : 'success'} onClose={() => setToast(null)}>{toast?.message}</Alert>
      </Snackbar>
    </AppShell>
  )
}

function ReviewCard({ review, busy, onDecide }: { review: KnowledgeReview; busy: boolean; onDecide(decision: 'approve' | 'reject', comment: string): void }) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const [comment, setComment] = useState('')
  const when = `${formatShortDay(cairoDate(new Date(review.changedAt)), lang)} · ${formatTime(review.changedAt, lang)}`
  return (
    <Paper component="li" sx={{ p: 2.5, display: 'grid', gap: 1.5 }}>
      <Typography variant="body2" sx={{ color: color.muted }}>
        {t(review.current ? 'knowledgeReview.changedBy' : 'knowledgeReview.newBy', { who: review.changedByName ?? '—', when })}
      </Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: review.current ? '1fr 1fr' : '1fr' }, gap: 2 }}>
        {review.current && (
          <Box sx={{ border: `1px solid ${color.rule}`, borderRadius: '10px', p: 1.5 }}>
            <Typography variant="h3" component="h3" sx={{ color: color.inkSoft, textTransform: 'uppercase', mb: 0.75 }}>{t('knowledgeReview.current')}</Typography>
            <Text title={localized(review.current.title, lang)} content={review.current.content} />
          </Box>
        )}
        <Box sx={{ border: `1px solid ${color.consultEdge}`, bgcolor: color.consultTint, borderRadius: '10px', p: 1.5 }}>
          <Typography variant="h3" component="h3" sx={{ color: color.inkSoft, textTransform: 'uppercase', mb: 0.75 }}>{t('knowledgeReview.proposed')}</Typography>
          <Text title={localized(review.proposed.title, lang)} content={review.proposed.content} />
        </Box>
      </Box>
      <TextField size="small" label={t('knowledgeReview.comment')} value={comment} onChange={(e) => setComment(e.target.value)} slotProps={{ htmlInput: { dir: 'auto', maxLength: 500 } }} />
      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button variant="contained" disabled={busy} onClick={() => onDecide('approve', comment)}>{t('knowledgeReview.approve')}</Button>
        <Button color="error" disabled={busy || !comment.trim()} onClick={() => onDecide('reject', comment)}>{t('knowledgeReview.reject')}</Button>
      </Box>
    </Paper>
  )
}

function Text({ title, content }: { title: string; content: { en: string; ar: string } }) {
  return (
    <Box sx={{ display: 'grid', gap: 0.75 }}>
      <Typography dir="auto" sx={{ fontWeight: 600 }}>{title}</Typography>
      <Typography lang="en" dir="ltr" variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{content.en}</Typography>
      <Typography lang="ar" dir="rtl" variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{content.ar}</Typography>
    </Box>
  )
}
