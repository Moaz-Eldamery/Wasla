import AutoAwesomeRounded from '@mui/icons-material/AutoAwesomeRounded'
import EditRounded from '@mui/icons-material/EditRounded'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import CircularProgress from '@mui/material/CircularProgress'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Skeleton from '@mui/material/Skeleton'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Fragment, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  downloadTestResult,
  draftResultExplanation,
  getResultExplanation,
  reviewResultExplanation,
  writeResultExplanation,
  type ExplanationVersion,
  type LocalizedText,
  type ResultExplanation,
  type TestOrder,
} from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { formatTime } from '../../time.ts'
import { currentLanguage, errorMessage } from '../../translations/i18n.ts'

/**
 * KAN-44: the doctor reviews the plain-language explanation of a result, with
 * the result itself beside it. Ask the AI for a draft (PDFs only), edit or
 * write one (each save is a new version), approve or reject. Numbers the AI got
 * wrong are highlighted and block approval until fixed.
 */
export function ExplanationReview({ test, open, onClose, onToast }: { test: TestOrder; open: boolean; onClose(): void; onToast(message: string, error?: boolean): void }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const key = ['explanation', test.id]
  const explanation = useQuery({ queryKey: key, queryFn: () => getResultExplanation(test.id), enabled: open })
  const [editing, setEditing] = useState<LocalizedText | null>(null)
  const done = (data: ResultExplanation) => queryClient.setQueryData(key, data)

  const draft = useMutation({ mutationFn: () => draftResultExplanation(test.id), onSuccess: done, onError: (e) => onToast(errorMessage(e), true) })
  const save = useMutation({
    mutationFn: (text: LocalizedText) => writeResultExplanation(test.id, text),
    onSuccess: (data) => {
      done(data)
      setEditing(null)
      onToast(t('explanation.saved'))
    },
    onError: (e) => onToast(errorMessage(e), true),
  })
  const review = useMutation({
    mutationFn: ({ version, decision }: { version: number; decision: 'approve' | 'reject' }) => reviewResultExplanation(test.id, version, decision),
    onSuccess: (data, { decision }) => {
      done(data)
      onToast(t(decision === 'approve' ? 'explanation.approved' : 'explanation.rejected'))
    },
    onError: (e) => onToast(errorMessage(e), true),
  })

  const latest = explanation.data?.versions[0]
  const busy = draft.isPending || save.isPending || review.isPending

  return (
    <Dialog open={open} onClose={onClose} maxWidth="lg" fullWidth aria-labelledby="explanation-title">
      <DialogTitle id="explanation-title" dir="auto">{t('explanation.title', { test: test.testName })}</DialogTitle>
      <DialogContent sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 3, alignItems: 'start' }}>
        <ResultPreview test={test} open={open} />

        <Box sx={{ display: 'grid', gap: 2 }} aria-live="polite">
          <Typography variant="body2" sx={{ color: color.muted }}>{t('explanation.intro')}</Typography>
          {explanation.isPending ? (
            <Skeleton variant="rounded" height={160} />
          ) : explanation.isError ? (
            <Alert severity="error" action={<Button color="inherit" onClick={() => void explanation.refetch()}>{t('common.retry')}</Button>}>
              {errorMessage(explanation.error)}
            </Alert>
          ) : editing ? (
            <Editor value={editing} onChange={setEditing} onCancel={() => setEditing(null)} onSave={() => save.mutate(editing)} saving={save.isPending} />
          ) : (
            <>
              {latest ? (
                <VersionCard version={latest} />
              ) : (
                <Typography>{t('explanation.none')}</Typography>
              )}
              <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                {explanation.data.canDraft ? (
                  <Button variant={latest ? 'outlined' : 'contained'} startIcon={draft.isPending ? <CircularProgress size={16} /> : <AutoAwesomeRounded />} disabled={busy} onClick={() => draft.mutate()}>
                    {draft.isPending ? t('explanation.drafting') : t(latest ? 'explanation.redraft' : 'explanation.draft')}
                  </Button>
                ) : (
                  <Typography variant="body2" sx={{ color: color.muted, width: '100%' }}>{t('explanation.noDraftForImages')}</Typography>
                )}
                <Button variant="outlined" startIcon={<EditRounded />} disabled={busy} onClick={() => setEditing(latest ? { ...latest.text } : { en: '', ar: '' })}>
                  {t(latest ? 'explanation.edit' : 'explanation.write')}
                </Button>
                {latest?.status === 'DRAFT' && (
                  <>
                    <Button variant="contained" disabled={busy || latest.flaggedNumbers.length > 0} onClick={() => review.mutate({ version: latest.version, decision: 'approve' })}>
                      {t('explanation.approve')}
                    </Button>
                    <Button color="error" disabled={busy} onClick={() => review.mutate({ version: latest.version, decision: 'reject' })}>
                      {t('explanation.reject')}
                    </Button>
                  </>
                )}
              </Box>
              {explanation.data.versions.length > 1 && <History versions={explanation.data.versions.slice(1)} />}
            </>
          )}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('explanation.close')}</Button>
      </DialogActions>
    </Dialog>
  )
}

function ResultPreview({ test, open }: { test: TestOrder; open: boolean }) {
  const { t } = useTranslation()
  const file = useQuery({ queryKey: ['result-file', test.id], queryFn: () => downloadTestResult(test.id), enabled: open, staleTime: Infinity })
  const url = useMemo(() => (file.data ? URL.createObjectURL(file.data) : null), [file.data])
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url)
  }, [url])

  return (
    <Box sx={{ border: `1px solid ${color.rule}`, borderRadius: '10px', overflow: 'hidden', minHeight: 420, bgcolor: color.ground, display: 'grid' }}>
      {file.isError ? (
        <Alert severity="error" sx={{ m: 2 }}>{errorMessage(file.error)}</Alert>
      ) : !url ? (
        <Skeleton variant="rectangular" height={420} />
      ) : test.file?.contentType === 'application/pdf' ? (
        <Box component="iframe" src={url} title={t('explanation.result')} sx={{ border: 0, width: '100%', height: 560 }} />
      ) : (
        <Box component="img" src={url} alt={t('explanation.result')} sx={{ width: '100%', objectFit: 'contain', maxHeight: 560 }} />
      )}
    </Box>
  )
}

function VersionCard({ version }: { version: ExplanationVersion }) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const flagged = version.flaggedNumbers
  return (
    <Box sx={{ border: `1px solid ${flagged.length ? color.now : color.rule}`, borderRadius: '10px', p: 2, display: 'grid', gap: 1.5, bgcolor: color.panel }}>
      <Typography variant="body2" sx={{ color: color.muted }}>
        {t('explanation.versionLine', {
          version: version.version,
          status: t(`explanation.status.${version.status}`),
          source: t(`explanation.source.${version.source}`),
          time: formatTime(version.createdAt, lang),
        })}
      </Typography>
      {flagged.length > 0 && (
        <Alert severity="warning">
          {t('explanation.mismatches', { values: flagged.map((f) => `${f.value} (${t(`explanation.language.${f.language}`)})`).join(', ') })}
        </Alert>
      )}
      {version.status === 'APPROVED' && <Alert severity="success">{t('explanation.patientSees')}</Alert>}
      <Box>
        <Typography variant="h3" component="h3" sx={{ color: color.inkSoft, textTransform: 'uppercase', mb: 0.5 }}>English</Typography>
        <Typography lang="en" dir="ltr" sx={{ whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
          <Highlighted text={version.text.en} values={flagged.filter((f) => f.language === 'en').map((f) => f.value)} />
        </Typography>
      </Box>
      <Box>
        <Typography variant="h3" component="h3" sx={{ color: color.inkSoft, textTransform: 'uppercase', mb: 0.5 }}>العربية</Typography>
        <Typography lang="ar" dir="rtl" sx={{ whiteSpace: 'pre-wrap', lineHeight: 1.8 }}>
          <Highlighted text={version.text.ar} values={flagged.filter((f) => f.language === 'ar').map((f) => f.value)} />
        </Typography>
      </Box>
    </Box>
  )
}

/** Marks each flagged number in the text (the number part of "12.1 g/dl"). */
function Highlighted({ text, values }: { text: string; values: string[] }) {
  const numbers = [...new Set(values.map((v) => v.split(' ')[0]))].filter(Boolean)
  if (numbers.length === 0) return <>{text}</>
  const pattern = new RegExp(`(?<![\\d.])(${numbers.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\d])`, 'g')
  const parts = text.split(pattern)
  return (
    <>
      {parts.map((part, i) =>
        numbers.includes(part) ? (
          <Box component="mark" key={i} sx={{ bgcolor: color.nowTint, color: 'inherit', px: 0.25, borderRadius: '3px', fontWeight: 600 }}>{part}</Box>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  )
}

function Editor({ value, onChange, onCancel, onSave, saving }: { value: LocalizedText; onChange(v: LocalizedText): void; onCancel(): void; onSave(): void; saving: boolean }) {
  const { t } = useTranslation()
  const valid = value.en.trim() && value.ar.trim()
  return (
    <Box sx={{ display: 'grid', gap: 1.75 }}>
      <TextField label={t('explanation.english')} value={value.en} onChange={(e) => onChange({ ...value, en: e.target.value })} multiline minRows={5} slotProps={{ htmlInput: { dir: 'ltr', lang: 'en', maxLength: 4000 } }} />
      <TextField label={t('explanation.arabic')} value={value.ar} onChange={(e) => onChange({ ...value, ar: e.target.value })} multiline minRows={5} slotProps={{ htmlInput: { dir: 'rtl', lang: 'ar', maxLength: 4000 } }} />
      <Typography variant="body2" sx={{ color: color.muted }}>{t('explanation.editHint')}</Typography>
      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button variant="contained" disabled={!valid || saving} onClick={onSave}>{saving ? t('explanation.saving') : t('explanation.save')}</Button>
        <Button onClick={onCancel} disabled={saving}>{t('visit.cancel')}</Button>
      </Box>
    </Box>
  )
}

function History({ versions }: { versions: ExplanationVersion[] }) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  return (
    <Box component="details" sx={{ '& summary': { cursor: 'pointer', color: color.inkSoft, fontWeight: 600 } }}>
      <summary>{t('explanation.history', { count: versions.length })}</summary>
      <Box component="ul" sx={{ m: 0, mt: 1, pl: 2.5, display: 'grid', gap: 0.5 }}>
        {versions.map((v) => (
          <Typography component="li" variant="body2" key={v.version} sx={{ color: color.muted }}>
            {t('explanation.versionLine', { version: v.version, status: t(`explanation.status.${v.status}`), source: t(`explanation.source.${v.source}`), time: formatTime(v.createdAt, lang) })}
          </Typography>
        ))}
      </Box>
    </Box>
  )
}
