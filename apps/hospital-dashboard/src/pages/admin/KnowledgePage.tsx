import AddRounded from '@mui/icons-material/AddRounded'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import MenuItem from '@mui/material/MenuItem'
import Paper from '@mui/material/Paper'
import Skeleton from '@mui/material/Skeleton'
import Snackbar from '@mui/material/Snackbar'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  createKnowledgeEntry,
  getKnowledgeEntry,
  listKnowledgeEntries,
  setKnowledgeEntryActive,
  updateKnowledgeEntry,
  type KnowledgeCategory,
  type KnowledgeEntry,
  type KnowledgeEntryInput,
} from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { cairoDate, formatShortDay, formatTime } from '../../time.ts'
import { currentLanguage, errorMessage, localized } from '../../translations/i18n.ts'
import { PageBody, PageHeader } from './AdminLayout.tsx'

const CATEGORIES: KnowledgeCategory[] = [
  'opening-hours',
  'departments',
  'locations',
  'booking-rules',
  'what-to-bring',
  'visiting-hours',
  'referrals',
]
const EMPTY: KnowledgeEntryInput = { category: 'opening-hours', title: { en: '', ar: '' }, content: { en: '', ar: '' } }

/** Where an entry stands: in use, waiting for a doctor, or switched off. */
function status(entry: KnowledgeEntry): 'live' | 'new' | 'pending' | 'off' {
  if (entry.publishedVersion === null) return 'new'
  if (!entry.active) return 'off'
  return entry.pending ? 'pending' : 'live'
}

/**
 * `/admin/knowledge`: what the chatbot answers from. Admins add, edit and switch
 * entries off (never delete). Hospital information is used at once; a change to
 * a `referrals` entry (which department treats what) waits for a doctor.
 */
export function KnowledgePage() {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const queryClient = useQueryClient()
  const [category, setCategory] = useState<KnowledgeCategory | 'all'>('all')
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<{ entryId: string | null; value: KnowledgeEntryInput } | null>(null)
  const [historyOf, setHistoryOf] = useState<string | null>(null)
  const [toast, setToast] = useState<{ message: string; error: boolean } | null>(null)
  const entries = useQuery({ queryKey: ['admin', 'knowledge'], queryFn: listKnowledgeEntries })
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['admin', 'knowledge'] })

  const save = useMutation({
    mutationFn: ({ entryId, value }: { entryId: string | null; value: KnowledgeEntryInput }) =>
      entryId ? updateKnowledgeEntry(entryId, value) : createKnowledgeEntry(value),
    onSuccess: (entry) => {
      setEditing(null)
      setToast({ message: t(entry.pending || entry.publishedVersion === null ? 'knowledge.savedForReview' : 'knowledge.savedLive'), error: false })
      refresh()
    },
    onError: (error) => setToast({ message: errorMessage(error), error: true }),
  })
  const toggle = useMutation({
    mutationFn: (entry: KnowledgeEntry) => setKnowledgeEntryActive(entry.id, !entry.active),
    onSuccess: (entry) => {
      setToast({ message: t(entry.active ? 'knowledge.reactivated' : 'knowledge.deactivated'), error: false })
      refresh()
    },
    onError: (error) => setToast({ message: errorMessage(error), error: true }),
  })

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return (entries.data ?? []).filter(
      (e) =>
        (category === 'all' || e.category === category) &&
        (!needle || [e.title.en, e.title.ar, e.content.en, e.content.ar].some((s) => s.toLowerCase().includes(needle))),
    )
  }, [entries.data, category, search])

  return (
    <PageBody>
      <PageHeader
        title={t('knowledge.title')}
        intro={t('knowledge.intro')}
        actions={
          <Button variant="contained" startIcon={<AddRounded />} onClick={() => setEditing({ entryId: null, value: EMPTY })}>
            {t('knowledge.add')}
          </Button>
        }
      />
      <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', mb: 2 }}>
        <TextField select size="small" label={t('knowledge.category')} value={category} onChange={(e) => setCategory(e.target.value as KnowledgeCategory | 'all')} sx={{ minWidth: 220 }}>
          <MenuItem value="all">{t('knowledge.allCategories')}</MenuItem>
          {CATEGORIES.map((c) => (
            <MenuItem key={c} value={c}>{t(`knowledge.categories.${c}`)}</MenuItem>
          ))}
        </TextField>
        <TextField size="small" label={t('knowledge.search')} value={search} onChange={(e) => setSearch(e.target.value)} sx={{ minWidth: 260 }} slotProps={{ htmlInput: { dir: 'auto' } }} />
      </Box>

      {entries.isPending ? (
        <Skeleton variant="rounded" height={200} />
      ) : entries.isError ? (
        <Alert severity="error" action={<Button color="inherit" onClick={() => void entries.refetch()}>{t('common.retry')}</Button>}>
          {errorMessage(entries.error)}
        </Alert>
      ) : shown.length === 0 ? (
        <Typography>{t('knowledge.none')}</Typography>
      ) : (
        <Box component="ul" aria-label={t('knowledge.title')} sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1.5 }}>
          {shown.map((entry) => {
            const state = status(entry)
            return (
              <Paper component="li" key={entry.id} data-status={state} sx={{ p: 2, display: 'grid', gap: 1, opacity: state === 'off' ? 0.7 : 1 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                  <Typography sx={{ fontWeight: 600, flex: 1, minWidth: 0 }} dir="auto">{localized(entry.title, lang)}</Typography>
                  <Chip size="small" label={t(`knowledge.categories.${entry.category}`)} />
                  <Chip
                    size="small"
                    color={state === 'live' ? 'success' : state === 'off' ? 'default' : 'warning'}
                    label={t(`knowledge.status.${state}`)}
                  />
                </Box>
                <Typography variant="body2" dir="auto" sx={{ color: color.inkSoft, whiteSpace: 'pre-wrap' }}>
                  {localized(entry.content, lang)}
                </Typography>
                {entry.pending && (
                  <Alert severity="warning" sx={{ py: 0 }}>
                    {t('knowledge.pendingNote', {
                      who: entry.pending.changedByName ?? '—',
                      when: `${formatShortDay(cairoDate(new Date(entry.pending.changedAt)), lang)} · ${formatTime(entry.pending.changedAt, lang)}`,
                    })}
                  </Alert>
                )}
                <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                  <Button size="small" variant="outlined" onClick={() => setEditing({ entryId: entry.id, value: entry.pending ? { category: entry.pending.category, title: entry.pending.title, content: entry.pending.content } : { category: entry.category, title: entry.title, content: entry.content } })}>
                    {t('knowledge.edit')}
                  </Button>
                  {state !== 'new' && (
                    <Button size="small" color={entry.active ? 'error' : 'primary'} disabled={toggle.isPending} onClick={() => toggle.mutate(entry)}>
                      {t(entry.active ? 'knowledge.deactivate' : 'knowledge.reactivate')}
                    </Button>
                  )}
                  <Button size="small" onClick={() => setHistoryOf(entry.id)}>{t('knowledge.history')}</Button>
                </Box>
              </Paper>
            )
          })}
        </Box>
      )}

      {editing && (
        <EntryDialog
          entryId={editing.entryId}
          initial={editing.value}
          saving={save.isPending}
          onCancel={() => setEditing(null)}
          onSave={(value) => save.mutate({ entryId: editing.entryId, value })}
        />
      )}
      {historyOf && <HistoryDialog entryId={historyOf} onClose={() => setHistoryOf(null)} />}
      <Snackbar open={Boolean(toast)} autoHideDuration={5000} onClose={() => setToast(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity={toast?.error ? 'error' : 'success'} onClose={() => setToast(null)}>{toast?.message}</Alert>
      </Snackbar>
    </PageBody>
  )
}

function EntryDialog({ entryId, initial, saving, onCancel, onSave }: { entryId: string | null; initial: KnowledgeEntryInput; saving: boolean; onCancel(): void; onSave(value: KnowledgeEntryInput): void }) {
  const { t } = useTranslation()
  const [value, setValue] = useState(initial)
  const valid = [value.title.en, value.title.ar, value.content.en, value.content.ar].every((s) => s.trim())
  const reviewed = value.category === 'referrals' || initial.category === 'referrals'
  return (
    <Dialog open onClose={onCancel} maxWidth="md" fullWidth aria-labelledby="knowledge-dialog-title">
      <DialogTitle id="knowledge-dialog-title">{t(entryId ? 'knowledge.editTitle' : 'knowledge.addTitle')}</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2, pt: '8px !important' }}>
        <TextField select label={t('knowledge.category')} value={value.category} onChange={(e) => setValue({ ...value, category: e.target.value as KnowledgeCategory })}>
          {CATEGORIES.map((c) => (
            <MenuItem key={c} value={c}>{t(`knowledge.categories.${c}`)}</MenuItem>
          ))}
        </TextField>
        {reviewed && <Alert severity="info">{t('knowledge.reviewNote')}</Alert>}
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 2 }}>
          <TextField label={t('knowledge.titleEn')} value={value.title.en} onChange={(e) => setValue({ ...value, title: { ...value.title, en: e.target.value } })} slotProps={{ htmlInput: { dir: 'ltr', lang: 'en', maxLength: 200 } }} />
          <TextField label={t('knowledge.titleAr')} value={value.title.ar} onChange={(e) => setValue({ ...value, title: { ...value.title, ar: e.target.value } })} slotProps={{ htmlInput: { dir: 'rtl', lang: 'ar', maxLength: 200 } }} />
          <TextField label={t('knowledge.contentEn')} value={value.content.en} onChange={(e) => setValue({ ...value, content: { ...value.content, en: e.target.value } })} multiline minRows={5} slotProps={{ htmlInput: { dir: 'ltr', lang: 'en', maxLength: 4000 } }} />
          <TextField label={t('knowledge.contentAr')} value={value.content.ar} onChange={(e) => setValue({ ...value, content: { ...value.content, ar: e.target.value } })} multiline minRows={5} slotProps={{ htmlInput: { dir: 'rtl', lang: 'ar', maxLength: 4000 } }} />
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} disabled={saving}>{t('visit.cancel')}</Button>
        <Button variant="contained" disabled={!valid || saving} onClick={() => onSave(value)}>
          {saving ? t('knowledge.saving') : t(reviewed ? 'knowledge.sendForReview' : 'knowledge.save')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}

function HistoryDialog({ entryId, onClose }: { entryId: string; onClose(): void }) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const detail = useQuery({ queryKey: ['admin', 'knowledge', entryId], queryFn: () => getKnowledgeEntry(entryId) })
  return (
    <Dialog open onClose={onClose} maxWidth="md" fullWidth aria-labelledby="knowledge-history-title">
      <DialogTitle id="knowledge-history-title">{t('knowledge.historyTitle')}</DialogTitle>
      <DialogContent>
        {detail.isPending ? (
          <Skeleton variant="rounded" height={160} />
        ) : detail.isError ? (
          <Alert severity="error">{errorMessage(detail.error)}</Alert>
        ) : (
          <Box component="ol" sx={{ m: 0, pl: 2.5, display: 'grid', gap: 1.5 }}>
            {detail.data.versions.map((v) => (
              <li key={v.id}>
                <Typography variant="body2" sx={{ color: color.muted }}>
                  {t('knowledge.versionLine', {
                    version: v.version,
                    status: t(`knowledge.versionStatus.${v.status}`),
                    who: v.changedByName ?? t('knowledge.seedFile'),
                    when: `${formatShortDay(cairoDate(new Date(v.changedAt)), lang)} · ${formatTime(v.changedAt, lang)}`,
                  })}
                  {v.reviewedByName && ` · ${t('knowledge.reviewedBy', { who: v.reviewedByName })}`}
                </Typography>
                <Typography dir="auto" sx={{ fontWeight: 600 }}>{localized(v.title, lang)}</Typography>
                <Typography variant="body2" dir="auto" sx={{ whiteSpace: 'pre-wrap' }}>{localized(v.content, lang)}</Typography>
                {v.reviewComment && <Typography variant="body2" sx={{ color: color.muted }}>“{v.reviewComment}”</Typography>}
              </li>
            ))}
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('explanation.close')}</Button>
      </DialogActions>
    </Dialog>
  )
}
