// Pure helpers for the reception screens: Cairo days as `YYYY-MM-DD` strings,
// how many slots a run of times makes, and the walk-in phone and slot rules.
import type { ScheduleSlot } from '../../lib/api.ts'

/** `day` moved by `n` days (negative goes back). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

/** The `count` days starting at `from`. */
export function daysFrom(from: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addDays(from, i))
}

/** `HH:MM` → minutes after midnight, or null when it isn't a time. */
export function minutesOf(hhmm: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

/** How many back-to-back slots of `length` minutes fit from `start` to `end` (0 when none or invalid). */
export function slotsPerDay(start: string, end: string, length: number): number {
  const from = minutesOf(start)
  const to = minutesOf(end)
  if (from === null || to === null || to <= from || length <= 0) return 0
  return Math.floor((to - from) / length)
}

/** `01012345678`, `201012345678` or `+201012345678` → `+201012345678`; anything else is returned as typed. */
export function normalizePhone(input: string): string {
  const digits = input.replace(/[\s-]/g, '')
  if (/^01\d{9}$/.test(digits)) return `+2${digits}`
  if (/^201\d{9}$/.test(digits)) return `+${digits}`
  return digits
}

export const PHONE = /^\+201\d{9}$/

/** Free for a walk-in: open, nobody holds it, and not over yet (it may have started). */
export function walkInSlots(slots: ScheduleSlot[], now: Date): ScheduleSlot[] {
  return slots.filter((s) => s.status === 'OPEN' && !s.appointment && new Date(s.endsAt) > now)
}
