import AddRounded from '@mui/icons-material/AddRounded'
import ChevronLeftRounded from '@mui/icons-material/ChevronLeftRounded'
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import ButtonBase from '@mui/material/ButtonBase'
import IconButton from '@mui/material/IconButton'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import Paper from '@mui/material/Paper'
import Select from '@mui/material/Select'
import Skeleton from '@mui/material/Skeleton'
import Snackbar from '@mui/material/Snackbar'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { AppShell } from '../../components/AppShell.tsx'
import { StatusChip } from '../../components/StatusChip.tsx'
import { UpdatedAt } from '../../components/UpdatedAt.tsx'
import { blockSlot, cancelSlot, listClinicSlots, unblockSlot, type ScheduleSlot } from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { cairoDate, formatShortDay, formatTime } from '../../time.ts'
import { currentLanguage, errorMessage } from '../../translations/i18n.ts'
import { useNow } from '../../useNow.ts'
import { AddSlotsDialog } from './AddSlotsDialog.tsx'
import { ReceptionTabs, useClinicDoctors, useReceptionClinic } from './ReceptionFrame.tsx'
import { SlotReasonDialog, type SlotAction } from './SlotReasonDialog.tsx'
import { addDays, daysFrom } from './schedule.ts'

const WEEK = 7

/**
 * Doctor schedules (KAN-28): a week of the clinic's slots, day by day, with
 * who booked each one. Add a run of slots for a doctor; block, open again
 * or cancel a slot with a reason.
 */
export function SchedulePage() {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const queryClient = useQueryClient()
  const now = useNow()
  const today = cairoDate(now)
  const [params, setParams] = useSearchParams()
  const from = /^\d{4}-\d{2}-\d{2}$/.test(params.get('from') ?? '') ? params.get('from')! : today
  const to = addDays(from, WEEK - 1)
  const days = daysFrom(from, WEEK)
  const [doctorId, setDoctorId] = useState('')
  const [adding, setAdding] = useState(false)
  const [menu, setMenu] = useState<{ anchor: HTMLElement; slot: ScheduleSlot } | null>(null)
  const [action, setAction] = useState<{ kind: SlotAction; slot: ScheduleSlot } | null>(null)
  const [toast, setToast] = useState<{ message: string; error: boolean } | null>(null)

  const { clinics, clinic, controls } = useReceptionClinic()
  const doctors = useClinicDoctors(clinic)
  const slots = useQuery({
    queryKey: ['clinic', clinic?.id, 'slots', from, to],
    queryFn: () => listClinicSlots(clinic!.id, { from, to }),
    enabled: Boolean(clinic),
  })

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['clinic', clinic?.id] })
  const goTo = (day: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (day === today) next.delete('from')
        else next.set('from', day)
        return next
      },
      { replace: true },
    )

  const unblock = useMutation({
    mutationFn: (slot: ScheduleSlot) => unblockSlot(slot.id),
    onSuccess: () => setToast({ message: t('schedule.unblocked'), error: false }),
    onError: (error) => setToast({ message: errorMessage(error), error: true }),
    onSettled: refresh,
  })
  const withReason = useMutation({
    mutationFn: ({ kind, slot, reason }: { kind: SlotAction; slot: ScheduleSlot; reason: string }) =>
      kind === 'block' ? blockSlot(slot.id, reason) : cancelSlot(slot.id, reason),
    onSuccess: (_slot, { kind }) => {
      setAction(null)
      setToast({ message: t(kind === 'block' ? 'schedule.blocked' : 'schedule.cancelled'), error: false })
    },
    onError: (error) => setToast({ message: errorMessage(error), error: true }),
    onSettled: refresh,
  })

  const shown = (slots.data ?? []).filter((s) => !doctorId || s.doctor.id === doctorId)
  const byDay = new Map(days.map((d) => [d, [] as ScheduleSlot[]]))
  for (const s of shown) byDay.get(cairoDate(new Date(s.startsAt)))?.push(s)
  const counts = {
    free: shown.filter((s) => s.status === 'OPEN' && !s.appointment).length,
    booked: shown.filter((s) => s.appointment).length,
  }
  const number = (n: number) => n.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB')

  const menuSlot = menu?.slot
  const PrevIcon = lang === 'ar' ? ChevronRightRounded : ChevronLeftRounded
  const NextIcon = lang === 'ar' ? ChevronLeftRounded : ChevronRightRounded

  return (
    <AppShell controls={controls}>
      {clinics.isPending ? (
        <Box sx={{ p: 3 }}>
          <Skeleton variant="rounded" height={420} />
        </Box>
      ) : clinics.isError ? (
        <Box sx={{ p: 3 }}>
          <Alert severity="error" action={<Button color="inherit" onClick={() => void clinics.refetch()}>{t('common.retry')}</Button>}>
            {errorMessage(clinics.error)}
          </Alert>
        </Box>
      ) : !clinic ? (
        <Box sx={{ p: 3, maxWidth: 640 }}>
          <Alert severity="info">{t('reception.noClinics')}</Alert>
        </Box>
      ) : (
        <>
          <ReceptionTabs
            actions={
              <Button variant="contained" startIcon={<AddRounded />} onClick={() => setAdding(true)}>
                {t('schedule.add')}
              </Button>
            }
          />
          <Box sx={{ p: { xs: 2, md: 3 } }}>
            <Paper component="section" aria-labelledby="schedule-title">
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  columnGap: 2,
                  rowGap: 1,
                  px: { xs: 2, md: 2.75 },
                  py: 2,
                  borderBottom: `1px solid ${color.rule}`,
                }}
              >
                <Box sx={{ minWidth: 0 }}>
                  <Typography id="schedule-title" variant="h2" component="h1">
                    {t('schedule.title')}
                  </Typography>
                  <Typography variant="body2" className="tabular" sx={{ color: color.muted }}>
                    {t('schedule.summary', { free: number(counts.free), booked: number(counts.booked) })}
                  </Typography>
                </Box>
                <Box sx={{ flex: 1 }} />
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <Tooltip title={t('schedule.previousWeek')}>
                    <IconButton onClick={() => goTo(addDays(from, -WEEK))} aria-label={t('schedule.previousWeek')}>
                      <PrevIcon />
                    </IconButton>
                  </Tooltip>
                  <Button size="small" onClick={() => goTo(today)} disabled={from === today}>
                    {t('schedule.today')}
                  </Button>
                  <Tooltip title={t('schedule.nextWeek')}>
                    <IconButton onClick={() => goTo(addDays(from, WEEK))} aria-label={t('schedule.nextWeek')}>
                      <NextIcon />
                    </IconButton>
                  </Tooltip>
                  <Typography className="tabular" sx={{ fontWeight: 600, minWidth: 150, textAlign: 'center' }} aria-live="polite">
                    {formatShortDay(from, lang)} – {formatShortDay(to, lang)}
                  </Typography>
                </Box>
                <Select
                  size="small"
                  value={doctorId}
                  displayEmpty
                  onChange={(e) => setDoctorId(e.target.value)}
                  inputProps={{ 'aria-label': t('schedule.doctorFilter') }}
                  sx={{ minWidth: 200 }}
                >
                  <MenuItem value="">{t('schedule.allDoctors')}</MenuItem>
                  {(doctors.data ?? []).map((d) => (
                    <MenuItem key={d.id} value={d.id}>
                      {d.name}
                    </MenuItem>
                  ))}
                </Select>
                <UpdatedAt at={slots.dataUpdatedAt} refreshing={slots.isFetching} onRefresh={refresh} />
              </Box>

              {slots.isPending ? (
                <Box sx={{ p: 2.5 }}>
                  <Skeleton variant="rounded" height={320} />
                </Box>
              ) : slots.isError ? (
                <Box sx={{ p: 2.5 }}>
                  <Alert severity="error" action={<Button color="inherit" onClick={() => void slots.refetch()}>{t('common.retry')}</Button>}>
                    {t('schedule.loadFailed')} {errorMessage(slots.error)}
                  </Alert>
                </Box>
              ) : (
                <Box
                  sx={{
                    display: 'grid',
                    gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0,1fr))', md: 'repeat(4, minmax(0,1fr))', xl: `repeat(${WEEK}, minmax(0,1fr))` },
                  }}
                >
                  {days.map((day) => {
                    const list = byDay.get(day) ?? []
                    return (
                      <Box
                        key={day}
                        component="section"
                        aria-label={formatShortDay(day, lang)}
                        sx={{ borderInlineEnd: `1px solid ${color.ruleSoft}`, borderBottom: `1px solid ${color.ruleSoft}`, minHeight: 160 }}
                      >
                        <Box
                          sx={{
                            px: 1.5,
                            py: 1.25,
                            bgcolor: day === today ? color.brandTint : color.brandWash,
                            borderBottom: `1px solid ${color.ruleSoft}`,
                          }}
                        >
                          <Typography sx={{ fontWeight: 600, color: day === today ? color.brandDeep : color.ink }}>
                            {formatShortDay(day, lang)}
                          </Typography>
                        </Box>
                        <Box sx={{ display: 'grid', gap: 0.75, p: 1 }}>
                          {list.length === 0 && (
                            <Typography variant="body2" sx={{ color: color.muted, px: 0.5, py: 1 }}>
                              {t('schedule.noSlots')}
                            </Typography>
                          )}
                          {list.map((slot) => (
                            <SlotCard
                              key={slot.id}
                              slot={slot}
                              showDoctor={!doctorId}
                              over={new Date(slot.endsAt) <= now}
                              onOpen={(anchor) => setMenu({ anchor, slot })}
                            />
                          ))}
                        </Box>
                      </Box>
                    )
                  })}
                </Box>
              )}
            </Paper>
          </Box>

          <Menu anchorEl={menu?.anchor} open={Boolean(menu)} onClose={() => setMenu(null)}>
            {menuSlot?.status === 'OPEN' && !menuSlot.appointment && (
              <MenuItem
                onClick={() => {
                  setAction({ kind: 'block', slot: menuSlot })
                  setMenu(null)
                }}
              >
                {t('schedule.block')}
              </MenuItem>
            )}
            {menuSlot?.status === 'BLOCKED' && (
              <MenuItem
                onClick={() => {
                  unblock.mutate(menuSlot)
                  setMenu(null)
                }}
              >
                {t('schedule.unblock')}
              </MenuItem>
            )}
            {menuSlot && menuSlot.status !== 'CANCELLED' && (!menuSlot.appointment || menuSlot.appointment.status === 'BOOKED') && (
              <MenuItem
                sx={{ color: color.now }}
                onClick={() => {
                  setAction({ kind: 'cancel', slot: menuSlot })
                  setMenu(null)
                }}
              >
                {t('schedule.cancel')}
              </MenuItem>
            )}
            {menuSlot?.appointment && menuSlot.appointment.status !== 'BOOKED' && (
              <MenuItem disabled>{t('schedule.alreadyArrived')}</MenuItem>
            )}
          </Menu>

          <SlotReasonDialog
            action={action}
            pending={withReason.isPending}
            onClose={() => setAction(null)}
            onConfirm={(reason) => action && withReason.mutate({ ...action, reason })}
          />
          <AddSlotsDialog
            open={adding}
            clinic={clinic}
            doctors={doctors.data ?? []}
            days={days}
            today={today}
            onClose={() => setAdding(false)}
            onCreated={(created, skipped) => {
              setAdding(false)
              setToast({
                message: skipped > 0 ? t('schedule.createdSkipped', { count: created, skipped }) : t('schedule.created', { count: created }),
                error: created === 0,
              })
              refresh()
            }}
          />
        </>
      )}
      <Snackbar open={Boolean(toast)} autoHideDuration={toast?.error ? 8000 : 4000} onClose={() => setToast(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity={toast?.error ? 'error' : 'success'} variant="filled" onClose={() => setToast(null)} sx={{ minWidth: 320 }}>
          {toast?.message}
        </Alert>
      </Snackbar>
    </AppShell>
  )
}

/** One slot on the week: its time, its doctor, and whether it's free, booked, blocked or cancelled. */
function SlotCard({ slot, showDoctor, over, onOpen }: { slot: ScheduleSlot; showDoctor: boolean; over: boolean; onOpen(anchor: HTMLElement): void }) {
  const { t } = useTranslation()
  const lang = currentLanguage()
  const time = `${formatTime(slot.startsAt, lang)}–${formatTime(slot.endsAt, lang)}`
  const off = slot.status !== 'OPEN'
  const tone =
    slot.status === 'CANCELLED' ? { bg: color.ruleSoft, edge: color.rule }
    : slot.status === 'BLOCKED' ? { bg: color.consultTint, edge: color.consultEdge }
    : slot.appointment ? { bg: color.brandTint, edge: color.brand }
    : { bg: color.panel, edge: color.waiting }

  const body = (
    <Box sx={{ width: '100%', textAlign: 'start', display: 'grid', gap: 0.25 }}>
      <Typography
        className="tabular"
        sx={{ fontWeight: 600, fontSize: '0.9375rem', textDecoration: slot.status === 'CANCELLED' ? 'line-through' : 'none' }}
      >
        {time}
      </Typography>
      {showDoctor && (
        <Typography variant="body2" sx={{ color: color.inkSoft }}>
          <bdi>{slot.doctor.name}</bdi>
        </Typography>
      )}
      {slot.appointment ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            <bdi>{slot.appointment.patient.name}</bdi>
          </Typography>
          {slot.appointment.status !== 'BOOKED' && <StatusChip status={slot.appointment.status} />}
        </Box>
      ) : (
        <Typography variant="body2" sx={{ color: off ? color.inkSoft : color.waiting, fontWeight: 600 }}>
          {t(`schedule.state.${slot.status}`)}
        </Typography>
      )}
      {slot.reason && (
        <Typography variant="body2" sx={{ color: color.muted, overflowWrap: 'anywhere' }}>
          {slot.reason}
        </Typography>
      )}
    </Box>
  )

  const sx = {
    display: 'block',
    width: '100%',
    px: 1.25,
    py: 1,
    borderRadius: '8px',
    bgcolor: tone.bg,
    borderInlineStart: `4px solid ${tone.edge}`,
    opacity: over ? 0.6 : 1,
  }

  if (over || slot.status === 'CANCELLED') return <Box sx={sx}>{body}</Box>
  return (
    <ButtonBase
      onClick={(e) => onOpen(e.currentTarget)}
      aria-haspopup="menu"
      aria-label={t('schedule.slotActions', { time, doctor: slot.doctor.name })}
      sx={{ ...sx, '&:hover, &.Mui-focusVisible': { outline: `2px solid ${color.brand}`, outlineOffset: 1 } }}
    >
      {body}
    </ButtonBase>
  )
}
