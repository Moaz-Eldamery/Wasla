import Box from '@mui/material/Box'
import MenuItem from '@mui/material/MenuItem'
import Select from '@mui/material/Select'
import Typography from '@mui/material/Typography'
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { NavLink, useSearchParams } from 'react-router'
import { listDepartmentDoctors, listMyClinics, type Clinic, type Doctor } from '../../lib/api.ts'
import { color } from '../../theme.ts'
import { localized } from '../../translations/i18n.ts'

const CLINIC_KEY = 'wasla.reception.clinic'

function rememberedClinic(): string | null {
  try {
    return localStorage.getItem(CLINIC_KEY)
  } catch {
    return null
  }
}

/**
 * The receptionist's clinic, shared by every reception screen: from the URL,
 * else the one this browser last used, else the first assigned one. Also
 * gives the clinic picker for the top bar.
 */
export function useReceptionClinic() {
  const { t } = useTranslation()
  const [params, setParams] = useSearchParams()
  const clinics = useQuery({ queryKey: ['me', 'clinics'], queryFn: listMyClinics })
  const clinicList = clinics.data ?? []
  const wanted = params.get('clinic') ?? rememberedClinic()
  const clinic: Clinic | undefined = clinicList.find((c) => c.id === wanted) ?? clinicList[0]

  const chooseClinic = (id: string) => {
    try {
      localStorage.setItem(CLINIC_KEY, id)
    } catch {
      // Only remembered for this visit when storage is blocked.
    }
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.set('clinic', id)
        return next
      },
      { replace: true },
    )
  }

  const controls =
    clinicList.length > 1 ? (
      <Select
        size="small"
        value={clinic?.id ?? ''}
        onChange={(e) => chooseClinic(e.target.value)}
        inputProps={{ 'aria-label': t('shell.clinic') }}
        sx={{
          color: '#FFFFFF',
          bgcolor: 'rgba(255,255,255,0.12)',
          fontWeight: 600,
          maxWidth: { xs: 190, sm: 320 },
          '.MuiSelect-select': { overflow: 'hidden', textOverflow: 'ellipsis' },
          '.MuiOutlinedInput-notchedOutline': { border: 0 },
          '.MuiSvgIcon-root': { color: '#FFFFFF' },
        }}
      >
        {clinicList.map((c) => (
          <MenuItem key={c.id} value={c.id}>
            {localized(c.name)}
          </MenuItem>
        ))}
      </Select>
    ) : clinic ? (
      <Typography sx={{ fontWeight: 600, bgcolor: 'rgba(255,255,255,0.12)', px: 1.75, py: 0.75, borderRadius: '8px' }}>
        {localized(clinic.name)}
      </Typography>
    ) : null

  return { clinics, clinic, controls }
}

/** The active doctors assigned to this clinic, by name. */
export function useClinicDoctors(clinic: Clinic | undefined) {
  return useQuery({
    queryKey: ['department', clinic?.departmentId, 'doctors'],
    queryFn: () => listDepartmentDoctors(clinic!.departmentId),
    enabled: Boolean(clinic),
    select: (doctors: Doctor[]) => doctors.filter((d) => d.clinics.some((c) => c.id === clinic?.id)),
  })
}

/** Today | Schedule | Referrals | Doctor away: the receptionist's screens, keeping the chosen clinic. */
export function ReceptionTabs({ actions }: { actions?: ReactNode }) {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const clinic = params.get('clinic')
  const search = clinic ? `?clinic=${encodeURIComponent(clinic)}` : ''
  const tabs = [
    { to: '/reception', label: t('reception.tabs.today'), end: true },
    { to: '/reception/schedule', label: t('reception.tabs.schedule'), end: false },
    { to: '/reception/referrals', label: t('reception.tabs.referrals'), end: false },
    { to: '/reception/absences', label: t('reception.tabs.absences'), end: false },
  ]
  return (
    <Box
      component="nav"
      aria-label={t('reception.tabs.label')}
      sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', px: { xs: 2, md: 3 }, pt: { xs: 2, md: 2.5 } }}
    >
      {tabs.map((tab) => (
        <Box
          key={tab.to}
          component={NavLink}
          to={`${tab.to}${search}`}
          end={tab.end}
          sx={{
            px: 2,
            py: 0.875,
            borderRadius: 999,
            textDecoration: 'none',
            fontWeight: 600,
            fontSize: '0.9375rem',
            color: color.inkSoft,
            border: `1px solid ${color.rule}`,
            bgcolor: color.panel,
            '&:hover': { bgcolor: color.brandWash },
            '&.active': { bgcolor: color.brand, borderColor: color.brand, color: '#FFFFFF' },
          }}
        >
          {tab.label}
        </Box>
      ))}
      <Box sx={{ flex: 1 }} />
      {actions}
    </Box>
  )
}
