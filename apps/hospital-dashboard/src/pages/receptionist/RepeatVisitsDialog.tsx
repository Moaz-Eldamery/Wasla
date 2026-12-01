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
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { bookSeries, cancelSeries, listVisitSeries, type Appointment, type AppointmentSeries, type SeriesBooking } from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { cairoDate, formatShortDay, formatTime } from '../../time.ts'
import { currentLanguage, errorMessage } from '../../translations/i18n.ts'

const WEEKS = [1, 2, 3, 4, 6, 8, 12]
const VISITS = [2, 3, 4, 5, 6, 8, 10, 12]

/**
 * Repeat visits (KAN-60): from a visit, book the same doctor every N weeks,
 * K times, each at the free slot closest to this visit's time. Shows what was
 * booked and which days had nothing free, and the series already booked from
 * this visit, which can be cancelled as a whole with a reason.
 */
export function RepeatVisitsDialog({ appointment, onClose, onToast }: { appointment: Appointment; onClose(): void; onToast(message: string, error: boolean): void }) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const queryClient = useQueryClient()
  const key = ['series', appointment.id]
  const existing = useQuery({ queryKey: key, queryFn: () => listVisitSeries(appointment.id) })
  const [everyWeeks, setEveryWeeks] = useState(4)
  const [visits, setVisits] = useState(3)
  const [result, setResult] = useState<SeriesBooking | null>(null)
  const [cancelling, setCancelling] = useState<AppointmentSeries | null>(null)
  const [reason, setReason] = useState('')

  const when = (iso: string) => `${formatShortDay(cairoDate(new Date(iso)), lang)} · ${formatTime(iso, lang)}`
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: key })
    void queryClient.invalidateQueries({ queryKey: ['clinic'] })
  }

  const book = useMutation({
    mutationFn: () => bookSeries(appointment.id, { everyWeeks, visits }),
    onSuccess: (booking) => {
      refresh()
      setResult(booking)
      onToast(t('series.booked', { count: booking.series.appointments.length, name: appointment.patient.name }), false)
    },
    onError: (error) => onToast(errorMessage(error), true),
  })

  const cancel = useMutation({
    mutationFn: (s: AppointmentSeries) => cancelSeries(s.id, reason.trim()),
    onSuccess: () => {
      refresh()
      setCancelling(null)
      setReason('')
      onToast(t('series.cancelled'), false)
    },
    onError: (error) => onToast(errorMessage(error), true),
  })

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{t('series.title', { name: appointment.patient.name })}</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2.5 }}>
        <Typography variant="body2" sx={{ color: color.muted }}>
          {t('series.intro', { doctor: appointment.doctor.name, time: formatTime(appointment.startsAt, lang) })}
        </Typography>

        {result ? (
          <Box sx={{ display: 'grid', gap: 1 }} role="status">
            <Typography sx={{ fontWeight: 600 }}>{t('series.bookedTitle')}</Typography>
            <Box component="ul" sx={{ m: 0, pl: 3 }}>
              {result.series.appointments.map((a) => (
                <li key={a.id}>{when(a.startsAt)}</li>
              ))}
            </Box>
            {result.skipped.length > 0 && (
              <Alert severity="warning">
                {t('series.skipped', { days: result.skipped.map((d) => formatShortDay(d, lang)).join(', ') })}
              </Alert>
            )}
          </Box>
        ) : (
          <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2, pt: 1 }}>
            <TextField select label={t('series.every')} value={everyWeeks} onChange={(e) => setEveryWeeks(Number(e.target.value))}>
              {WEEKS.map((w) => (
                <MenuItem key={w} value={w}>
                  {t('series.weeks', { count: w })}
                </MenuItem>
              ))}
            </TextField>
            <TextField select label={t('series.visits')} value={visits} onChange={(e) => setVisits(Number(e.target.value))}>
              {VISITS.map((v) => (
                <MenuItem key={v} value={v}>
                  {v}
                </MenuItem>
              ))}
            </TextField>
          </Box>
        )}

        <Box component="section" aria-labelledby="series-existing">
          <Typography id="series-existing" sx={{ fontWeight: 600, mb: 1 }}>
            {t('series.existingTitle')}
          </Typography>
          {existing.isPending ? (
            <Skeleton variant="rounded" height={48} />
          ) : existing.isError ? (
            <Alert severity="error">{errorMessage(existing.error)}</Alert>
          ) : existing.data.length === 0 ? (
            <Typography variant="body2" sx={{ color: color.muted }}>
              {t('series.none')}
            </Typography>
          ) : (
            <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1 }}>
              {existing.data.map((s) => {
                const upcoming = s.appointments.filter((a) => a.status === 'BOOKED')
                return (
                  <Box component="li" key={s.id} sx={{ border: `1px solid ${color.rule}`, borderRadius: 1, p: 1.25, display: 'grid', gap: 0.5 }}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {t('series.summary', { weeks: s.everyWeeks, count: s.appointments.length })}
                    </Typography>
                    {s.cancelledAt ? (
                      <Typography variant="body2" sx={{ color: color.muted }}>
                        {t('series.wasCancelled', { reason: s.cancelReason ?? '' })}
                      </Typography>
                    ) : cancelling?.id === s.id ? (
                      <Box sx={{ display: 'grid', gap: 1 }}>
                        <TextField
                          size="small"
                          label={t('series.cancelReason')}
                          helperText={t('series.cancelHint')}
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          slotProps={{ htmlInput: { maxLength: 300 } }}
                        />
                        <Box sx={{ display: 'flex', gap: 1 }}>
                          <Button size="small" color="error" variant="contained" disabled={!reason.trim() || cancel.isPending} onClick={() => cancel.mutate(s)}>
                            {t('series.cancelConfirm', { count: upcoming.length })}
                          </Button>
                          <Button size="small" onClick={() => setCancelling(null)}>
                            {t('common.cancel')}
                          </Button>
                        </Box>
                      </Box>
                    ) : (
                      <Box>
                        <Button size="small" color="error" onClick={() => setCancelling(s)} disabled={upcoming.length === 0}>
                          {t('series.cancelSeries')}
                        </Button>
                      </Box>
                    )}
                  </Box>
                )
              })}
            </Box>
          )}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('series.close')}</Button>
        {!result && (
          <Button variant="contained" onClick={() => book.mutate()} disabled={book.isPending}>
            {book.isPending ? t('series.booking') : t('series.book', { count: visits })}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  )
}
