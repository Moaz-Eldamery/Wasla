import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import ButtonBase from '@mui/material/ButtonBase'
import Skeleton from '@mui/material/Skeleton'
import Typography from '@mui/material/Typography'
import type { UseQueryResult } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { DoctorToDo } from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { cairoDate, formatShortDay, formatTime } from '../../time.ts'
import { currentLanguage, errorMessage } from '../../translations/i18n.ts'

/**
 * The doctor's to-do list (KAN-43): results to review, visits whose notes
 * aren't finished, and follow-ups the patient hasn't booked yet. Results and
 * notes open their visit beside the day.
 */
export function ToDoPanel({ todo, onOpenVisit }: { todo: UseQueryResult<DoctorToDo>; onOpenVisit(appointmentId: string): void }) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const when = (iso: string) => `${formatShortDay(cairoDate(new Date(iso)), lang)} · ${formatTime(iso, lang)}`

  if (todo.isPending) {
    return (
      <Box sx={{ display: 'grid', gap: 1.25, p: 2.5 }} aria-busy>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} variant="rounded" height={56} />
        ))}
      </Box>
    )
  }
  if (todo.isError) {
    return (
      <Box sx={{ p: 2.5 }}>
        <Alert severity="error" action={<Button color="inherit" onClick={() => void todo.refetch()}>{t('common.retry')}</Button>}>
          {errorMessage(todo.error)}
        </Alert>
      </Box>
    )
  }
  const { resultsToReview, notesToFinish, followUps } = todo.data
  if (resultsToReview.length + notesToFinish.length + followUps.length === 0) {
    return (
      <Box sx={{ p: 2.5 }}>
        <Alert severity="success">{t('todo.empty')}</Alert>
      </Box>
    )
  }

  return (
    <Box sx={{ display: 'grid', gap: 2.5, p: 2.5 }}>
      <Group title={t('todo.results')} count={resultsToReview.length}>
        {resultsToReview.map((r) => (
          <Item
            key={r.testId}
            onClick={() => onOpenVisit(r.appointmentId)}
            label={t('todo.openFor', { name: r.patientName })}
            primary={r.patientName}
            secondary={`${r.testName} · ${t('todo.visitOn', { when: when(r.visitStartsAt) })}`}
          />
        ))}
      </Group>
      <Group title={t('todo.notes')} count={notesToFinish.length}>
        {notesToFinish.map((n) => (
          <Item
            key={n.appointmentId}
            onClick={() => onOpenVisit(n.appointmentId)}
            label={t('todo.openFor', { name: n.patientName })}
            primary={n.patientName}
            secondary={`${t(`todo.missing.${n.missing}`)} · ${when(n.startsAt)}`}
          />
        ))}
      </Group>
      <Group title={t('todo.followUps')} count={followUps.length}>
        {followUps.map((f) => (
          <Item
            key={f.id}
            primary={f.patient.name}
            secondary={`${t('todo.dueBy', { day: formatShortDay(f.dueOn, lang) })}${f.note ? ` · ${f.note}` : ''}`}
          />
        ))}
      </Group>
    </Box>
  )
}

function Group({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  return (
    <Box component="section">
      <Typography variant="body2" component="h3" sx={{ fontWeight: 600, color: color.inkSoft, mb: 0.75 }}>
        {title} <span className="tabular">({count.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB')})</span>
      </Typography>
      {count === 0 ? (
        <Typography variant="body2" sx={{ color: color.muted }}>
          {t('todo.none')}
        </Typography>
      ) : (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.75 }}>
          {children}
        </Box>
      )}
    </Box>
  )
}

function Item({ primary, secondary, onClick, label }: { primary: string; secondary: string; onClick?: () => void; label?: string }) {
  const content = (
    <Box sx={{ width: '100%', textAlign: 'start' }}>
      <Typography sx={{ fontWeight: 600 }}>
        <bdi>{primary}</bdi>
      </Typography>
      <Typography variant="body2" sx={{ color: color.muted, overflowWrap: 'anywhere' }}>
        {secondary}
      </Typography>
    </Box>
  )
  const sx = { display: 'block', width: '100%', px: 1.5, py: 1.125, borderRadius: '8px', border: `1px solid ${color.rule}`, bgcolor: color.panel }
  return (
    <li>
      {onClick ? (
        <ButtonBase onClick={onClick} aria-label={label} sx={{ ...sx, '&:hover, &.Mui-focusVisible': { bgcolor: color.brandWash, borderColor: color.brand } }}>
          {content}
        </ButtonBase>
      ) : (
        <Box sx={sx}>{content}</Box>
      )}
    </li>
  )
}
