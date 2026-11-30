import { describe, expect, it } from 'vitest'
import type { ScheduleSlot } from '../../lib/api.ts'
import { addDays, daysFrom, normalizePhone, slotsPerDay, walkInSlots } from './schedule.ts'

describe('schedule helpers', () => {
  it('moves across months and years', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01')
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31')
    expect(daysFrom('2026-11-29', 3)).toEqual(['2026-11-29', '2026-11-30', '2026-12-01'])
  })

  it('counts whole slots between two times', () => {
    expect(slotsPerDay('09:00', '13:00', 15)).toBe(16)
    expect(slotsPerDay('09:00', '09:50', 20)).toBe(2)
    expect(slotsPerDay('13:00', '09:00', 15)).toBe(0)
    expect(slotsPerDay('9', '10:00', 15)).toBe(0)
  })

  it('writes Egyptian mobiles the way the API wants them', () => {
    expect(normalizePhone('010 1234 5678')).toBe('+201012345678')
    expect(normalizePhone('201012345678')).toBe('+201012345678')
    expect(normalizePhone('+201012345678')).toBe('+201012345678')
    expect(normalizePhone('12345')).toBe('12345')
  })

  it('offers a walk-in only open, free slots that are not over', () => {
    const now = new Date('2026-11-06T08:24:00Z')
    const base: ScheduleSlot = {
      id: 'a',
      clinicId: 'c',
      doctor: { id: 'd', name: 'D' },
      startsAt: '2026-11-06T08:15:00Z',
      endsAt: '2026-11-06T08:30:00Z',
      status: 'OPEN',
      reason: null,
      appointment: null,
    }
    const slots: ScheduleSlot[] = [
      base,
      { ...base, id: 'over', endsAt: '2026-11-06T08:20:00Z' },
      { ...base, id: 'blocked', status: 'BLOCKED', reason: 'x' },
      { ...base, id: 'held', appointment: { id: 'x', status: 'BOOKED', patient: { id: 'p', name: 'P' } } },
    ]
    expect(walkInSlots(slots, now).map((s) => s.id)).toEqual(['a'])
  })
})
