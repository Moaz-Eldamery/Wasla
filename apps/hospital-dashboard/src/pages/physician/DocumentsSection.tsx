import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import MenuItem from '@mui/material/MenuItem'
import Skeleton from '@mui/material/Skeleton'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  createDocumentTemplate,
  deleteDocumentTemplate,
  issueVisitDocument,
  listDocumentTemplates,
  listVisitDocuments,
  updateDocumentTemplate,
  type Appointment,
  type DocumentKind,
  type DocumentTemplate,
  type IssuedDocument,
} from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { cairoDate, formatShortDay, formatTime } from '../../time.ts'
import { currentLanguage, errorMessage } from '../../translations/i18n.ts'

const KINDS: DocumentKind[] = ['PRESCRIPTION', 'MEDICAL_REPORT', 'SICK_NOTE']
const TEMPLATES_KEY = ['documentTemplates']

type Toast = (message: string, error?: boolean) => void

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/**
 * Opens the document on its own page and asks the browser to print it. Every
 * value is escaped: the text is the doctor's, but it must never become markup.
 */
export function printDocument(doc: IssuedDocument, patientName: string, labels: { kind: string; patient: string; date: string; doctor: string; signature: string }, lang: 'en' | 'ar'): void {
  const win = window.open('', '_blank')
  if (!win) return
  const issued = `${formatShortDay(cairoDate(new Date(doc.issuedAt)), lang)} · ${formatTime(doc.issuedAt, lang)}`
  win.document.write(`<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title>${escapeHtml(doc.title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:2rem auto;color:#111;line-height:1.5}h1{font-size:1.4rem;margin:0 0 .25rem}.meta{color:#444;margin:0 0 1.5rem}.body{white-space:pre-wrap}.sign{margin-top:3rem;border-top:1px solid #999;width:16rem;padding-top:.25rem}</style></head>
<body><p class="meta">${escapeHtml(labels.kind)}</p><h1>${escapeHtml(doc.title)}</h1>
<p class="meta">${escapeHtml(labels.patient)}: ${escapeHtml(patientName)}<br>${escapeHtml(labels.date)}: ${escapeHtml(issued)}<br>${escapeHtml(labels.doctor)}: ${escapeHtml(doc.issuedBy.name)}</p>
<div class="body">${escapeHtml(doc.body)}</div><p class="sign">${escapeHtml(labels.signature)}</p></body></html>`)
  win.document.close()
  win.focus()
  win.print()
}

/**
 * The Documents tab (KAN-57): issue a prescription, medical report or sick
 * note from one of the doctor's own templates (editable before issuing),
 * print what was issued, and manage the templates.
 */
export function DocumentsSection({ appointment, onToast }: { appointment: Appointment; onToast: Toast }) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const documents = useQuery({ queryKey: ['documents', appointment.id], queryFn: () => listVisitDocuments(appointment.id) })
  const templates = useQuery({ queryKey: TEMPLATES_KEY, queryFn: listDocumentTemplates })
  const [managing, setManaging] = useState(false)
  const canIssue = appointment.status === 'IN_CONSULTATION' || appointment.status === 'COMPLETED'

  const print = (doc: IssuedDocument) =>
    printDocument(
      doc,
      appointment.patient.name,
      {
        kind: t(`documents.kind.${doc.kind}`),
        patient: t('documents.printPatient'),
        date: t('documents.printDate'),
        doctor: t('documents.printDoctor'),
        signature: t('documents.printSignature'),
      },
      lang,
    )

  return (
    <Box sx={{ display: 'grid', gap: 3 }}>
      {canIssue ? (
        templates.isPending ? (
          <Skeleton variant="rounded" height={200} />
        ) : (
          <IssueForm appointment={appointment} templates={templates.data ?? []} onToast={onToast} onIssued={print} />
        )
      ) : (
        <Alert severity="info">{t('documents.notYet')}</Alert>
      )}
      <Box>
        <Button onClick={() => setManaging(true)}>{t('documents.manage')}</Button>
      </Box>

      <Box component="section" aria-labelledby="issued-documents">
        <Typography id="issued-documents" variant="h3" component="h3" sx={{ mb: 1 }}>
          {t('documents.issuedTitle')}
        </Typography>
        {documents.isPending ? (
          <Skeleton variant="rounded" height={64} />
        ) : documents.isError ? (
          <Alert severity="error" action={<Button color="inherit" onClick={() => void documents.refetch()}>{t('common.retry')}</Button>}>
            {errorMessage(documents.error)}
          </Alert>
        ) : documents.data.length === 0 ? (
          <Typography sx={{ color: color.muted }}>{t('documents.none')}</Typography>
        ) : (
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1 }}>
            {documents.data.map((doc) => (
              <Box
                component="li"
                key={doc.id}
                sx={{ border: `1px solid ${color.rule}`, borderRadius: 1, p: 1.5, display: 'grid', gridTemplateColumns: '1fr auto', gap: 1, alignItems: 'center' }}
              >
                <Box sx={{ minWidth: 0 }}>
                  <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{doc.title}</Typography>
                  <Typography variant="body2" sx={{ color: color.muted }}>
                    {t(`documents.kind.${doc.kind}`)} · {formatShortDay(cairoDate(new Date(doc.issuedAt)), lang)} {formatTime(doc.issuedAt, lang)}
                  </Typography>
                </Box>
                <Button variant="outlined" size="small" onClick={() => print(doc)} aria-label={t('documents.printNamed', { title: doc.title })}>
                  {t('documents.print')}
                </Button>
              </Box>
            ))}
          </Box>
        )}
      </Box>

      <TemplatesDialog open={managing} onClose={() => setManaging(false)} templates={templates.data ?? []} onToast={onToast} />
    </Box>
  )
}

function IssueForm({
  appointment,
  templates,
  onToast,
  onIssued,
}: {
  appointment: Appointment
  templates: DocumentTemplate[]
  onToast: Toast
  onIssued(doc: IssuedDocument): void
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [kind, setKind] = useState<DocumentKind>('PRESCRIPTION')
  const [templateId, setTemplateId] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [tried, setTried] = useState(false)

  const ofKind = templates.filter((tpl) => tpl.kind === kind)
  const choose = (id: string) => {
    setTemplateId(id)
    const tpl = templates.find((x) => x.id === id)
    if (tpl) {
      setTitle(tpl.title)
      setBody(tpl.body)
    }
  }

  const issue = useMutation({
    mutationFn: () =>
      issueVisitDocument(appointment.id, { kind, title: title.trim(), body: body.trim(), ...(templateId && { templateId }) }),
    onSuccess: (doc) => {
      void queryClient.invalidateQueries({ queryKey: ['documents', appointment.id] })
      onToast(t('documents.issued', { title: doc.title, name: appointment.patient.name }))
      setTemplateId('')
      setTitle('')
      setBody('')
      setTried(false)
      onIssued(doc)
    },
    onError: (error) => onToast(errorMessage(error), true),
  })

  const saveTemplate = useMutation({
    mutationFn: () => createDocumentTemplate({ kind, title: title.trim(), body: body.trim() }),
    onSuccess: (tpl) => {
      void queryClient.invalidateQueries({ queryKey: TEMPLATES_KEY })
      setTemplateId(tpl.id)
      onToast(t('documents.templateSaved', { title: tpl.title }))
    },
    onError: (error) => onToast(errorMessage(error), true),
  })

  const missing = !title.trim() || !body.trim()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTried(true)
    if (!missing) issue.mutate()
  }

  return (
    <Box component="form" onSubmit={submit} noValidate sx={{ display: 'grid', gap: 2 }} aria-labelledby="issue-document">
      <Typography id="issue-document" variant="h3" component="h3">
        {t('documents.issueTitle')}
      </Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: { sm: '1fr 1fr' }, gap: 2 }}>
        <TextField
          select
          label={t('documents.kindLabel')}
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as DocumentKind)
            setTemplateId('')
          }}
        >
          {KINDS.map((k) => (
            <MenuItem key={k} value={k}>
              {t(`documents.kind.${k}`)}
            </MenuItem>
          ))}
        </TextField>
        <TextField
          select
          label={t('documents.template')}
          value={templateId}
          onChange={(e) => choose(e.target.value)}
          helperText={ofKind.length === 0 ? t('documents.noTemplates') : undefined}
        >
          <MenuItem value="">{t('documents.blank')}</MenuItem>
          {ofKind.map((tpl) => (
            <MenuItem key={tpl.id} value={tpl.id}>
              {tpl.title}
            </MenuItem>
          ))}
        </TextField>
      </Box>
      <TextField
        label={t('documents.title')}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        required
        error={tried && !title.trim()}
        helperText={tried && !title.trim() ? t('documents.required') : undefined}
        slotProps={{ htmlInput: { maxLength: 120 } }}
      />
      <TextField
        label={t('documents.body')}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        required
        multiline
        minRows={6}
        error={tried && !body.trim()}
        helperText={tried && !body.trim() ? t('documents.required') : t('documents.bodyHint')}
        slotProps={{ htmlInput: { maxLength: 10000 } }}
      />
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        <Button type="submit" variant="contained" disabled={issue.isPending}>
          {issue.isPending ? t('documents.issuing') : t('documents.issueAndPrint')}
        </Button>
        <Button onClick={() => saveTemplate.mutate()} disabled={missing || saveTemplate.isPending}>
          {t('documents.saveAsTemplate')}
        </Button>
      </Box>
    </Box>
  )
}

/** The doctor's own templates: add, change and delete. */
function TemplatesDialog({ open, onClose, templates, onToast }: { open: boolean; onClose(): void; templates: DocumentTemplate[]; onToast: Toast }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<DocumentTemplate | 'new' | null>(null)
  const [kind, setKind] = useState<DocumentKind>('PRESCRIPTION')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')

  const start = (tpl: DocumentTemplate | 'new') => {
    setEditing(tpl)
    setKind(tpl === 'new' ? 'PRESCRIPTION' : tpl.kind)
    setTitle(tpl === 'new' ? '' : tpl.title)
    setBody(tpl === 'new' ? '' : tpl.body)
  }
  const done = () => void queryClient.invalidateQueries({ queryKey: TEMPLATES_KEY })

  const save = useMutation({
    mutationFn: () => {
      const input = { kind, title: title.trim(), body: body.trim() }
      return editing && editing !== 'new' ? updateDocumentTemplate(editing.id, input) : createDocumentTemplate(input)
    },
    onSuccess: (tpl) => {
      done()
      setEditing(null)
      onToast(t('documents.templateSaved', { title: tpl.title }))
    },
    onError: (error) => onToast(errorMessage(error), true),
  })
  const remove = useMutation({
    mutationFn: (tpl: DocumentTemplate) => deleteDocumentTemplate(tpl.id),
    onSuccess: (_v, tpl) => {
      done()
      onToast(t('documents.templateDeleted', { title: tpl.title }))
    },
    onError: (error) => onToast(errorMessage(error), true),
  })

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{t('documents.manageTitle')}</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2 }}>
        <Typography variant="body2" sx={{ color: color.muted }}>
          {t('documents.manageIntro')}
        </Typography>
        {editing ? (
          <Box sx={{ display: 'grid', gap: 2, pt: 1 }}>
            <TextField select label={t('documents.kindLabel')} value={kind} onChange={(e) => setKind(e.target.value as DocumentKind)}>
              {KINDS.map((k) => (
                <MenuItem key={k} value={k}>
                  {t(`documents.kind.${k}`)}
                </MenuItem>
              ))}
            </TextField>
            <TextField label={t('documents.title')} value={title} onChange={(e) => setTitle(e.target.value)} required slotProps={{ htmlInput: { maxLength: 120 } }} />
            <TextField label={t('documents.body')} value={body} onChange={(e) => setBody(e.target.value)} required multiline minRows={5} slotProps={{ htmlInput: { maxLength: 10000 } }} />
            <Box sx={{ display: 'flex', gap: 1 }}>
              <Button variant="contained" onClick={() => save.mutate()} disabled={!title.trim() || !body.trim() || save.isPending}>
                {save.isPending ? t('common.saving') : t('documents.saveTemplate')}
              </Button>
              <Button onClick={() => setEditing(null)}>{t('common.cancel')}</Button>
            </Box>
          </Box>
        ) : (
          <>
            {templates.length === 0 ? (
              <Typography>{t('documents.noTemplatesYet')}</Typography>
            ) : (
              <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1 }}>
                {templates.map((tpl) => (
                  <Box component="li" key={tpl.id} sx={{ display: 'flex', gap: 1, alignItems: 'center', borderBottom: `1px solid ${color.rule}`, py: 1 }}>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{tpl.title}</Typography>
                      <Typography variant="body2" sx={{ color: color.muted }}>
                        {t(`documents.kind.${tpl.kind}`)}
                      </Typography>
                    </Box>
                    <Button size="small" onClick={() => start(tpl)} aria-label={t('documents.editNamed', { title: tpl.title })}>
                      {t('documents.edit')}
                    </Button>
                    <Button
                      size="small"
                      color="error"
                      onClick={() => remove.mutate(tpl)}
                      disabled={remove.isPending}
                      aria-label={t('documents.deleteNamed', { title: tpl.title })}
                    >
                      {t('documents.delete')}
                    </Button>
                  </Box>
                ))}
              </Box>
            )}
            <Box>
              <Button variant="outlined" onClick={() => start('new')}>
                {t('documents.addTemplate')}
              </Button>
            </Box>
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('documents.close')}</Button>
      </DialogActions>
    </Dialog>
  )
}
