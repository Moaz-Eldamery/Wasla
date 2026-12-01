import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { addDays, cairoDayRange, cairoToday, isCairoDay, startOfCairoDay } from '../../shared/cairo-time.js';
import { PrismaService } from '../../shared/prisma.service.js';
import { HOLDS_SLOT } from '../appointments/appointments.service.js';
import { findTool, PARAM_SCHEMAS, type ToolAudience, type ToolDefinition, type ToolParam } from './tools.js';

export type ToolLanguage = 'ar' | 'en';
export type ToolResult = Record<string, unknown>;

interface RunOptions {
  audience: ToolAudience;
  language: ToolLanguage;
  now?: Date;
}

/** Most rows a tool returns, so an answer stays short and the model isn't flooded. */
const MAX_ROWS = 40;
const time = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Cairo',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const hhmm = (d: Date) => time.format(d);
const dayOf = (d: Date) => cairoToday(d);
/** "Dr. Laila" → "laila": what people type before a name. */
const nameQuery = (text: string) =>
  text
    .replace(/^\s*(dr\.?|doctor|د\.?|دكتور|الدكتور|دكتورة|الدكتورة)\s+/i, '')
    .trim();

class ToolInputError extends Error {}

/**
 * Runs the live hospital-data tools (tools.ts) against the clinical database,
 * read-only. Results name departments, clinics and doctors and give times as
 * Cairo days and HH:MM, never anything about a patient. Bad input comes back as
 * `{ error }` so the AI (or an MCP client) can correct itself.
 */
@Injectable()
export class HospitalToolsService {
  constructor(private readonly prisma: PrismaService) {}

  async run(name: string, args: Record<string, unknown>, options: RunOptions): Promise<ToolResult> {
    const tool = findTool(name, options.audience);
    if (!tool) return { error: `Unknown tool: ${name}` };
    const now = options.now ?? new Date();
    try {
      const input = this.validate(tool, args ?? {}, now);
      const lang = options.language;
      switch (tool.name) {
        case 'doctors_on_duty':
          return await this.doctorsOnDuty(input, lang, now);
        case 'doctor_schedule':
          return await this.doctorSchedule(input, lang, now);
        case 'next_free_times':
          return await this.nextFreeTimes(input, lang, now);
        case 'doctors_away':
          return await this.doctorsAway(input, lang, now);
        case 'queue_status':
          return await this.queueStatus(input, lang, now);
        case 'clinic_locations':
          return await this.clinicLocations(input, lang);
      }
    } catch (error) {
      if (error instanceof ToolInputError) return { error: error.message };
      throw error;
    }
  }

  // ------------------------------------------------------------------ tools

  private async doctorsOnDuty(input: Input, lang: ToolLanguage, now: Date): Promise<ToolResult> {
    const department = await this.department(input.department, lang);
    if ('error' in department) return department;
    const day = input.date ?? cairoToday(now);
    const { start, end } = cairoDayRange(day);
    const slots = await this.prisma.slot.findMany({
      where: {
        startsAt: { gte: start, lt: end },
        status: 'OPEN',
        doctor: { active: true },
        clinic: { active: true, ...(department.ids && { departmentId: { in: department.ids } }) },
      },
      orderBy: { startsAt: 'asc' },
      select: {
        startsAt: true,
        endsAt: true,
        doctor: { select: { id: true, name: true } },
        clinic: { select: CLINIC_SELECT },
        appointments: { where: HOLDS_SLOT, select: { id: true } },
      },
    });
    const rows = new Map<string, { doctor: string; first: Date; last: Date; free: number; clinic: ClinicRow }>();
    for (const slot of slots) {
      const key = `${slot.doctor.id}|${slot.clinic.nameEn}`;
      const row = rows.get(key) ?? { doctor: slot.doctor.name, first: slot.startsAt, last: slot.endsAt, free: 0, clinic: slot.clinic };
      if (slot.endsAt > row.last) row.last = slot.endsAt;
      if (slot.appointments.length === 0 && slot.startsAt > now) row.free += 1;
      rows.set(key, row);
    }
    const doctors = [...rows.values()].slice(0, MAX_ROWS).map((r) => ({
      doctor: r.doctor,
      ...clinicView(r.clinic, lang),
      from: hhmm(r.first),
      to: hhmm(r.last),
      workingNow: r.first <= now && now < r.last,
      freeTimesLeft: r.free,
    }));
    return { date: day, now: hhmm(now), ...department.label, doctors };
  }

  private async doctorSchedule(input: Input, lang: ToolLanguage, now: Date): Promise<ToolResult> {
    const matches = await this.doctors(input.doctor!);
    if (matches.length === 0) return { error: `No doctor's name contains "${input.doctor}".` };
    if (matches.length > 5)
      return { error: 'Several doctors match; ask for a fuller name.', matches: matches.slice(0, 10).map((d) => d.name) };
    const today = cairoToday(now);
    const last = addDays(today, (input.days ?? 7) - 1);
    const doctors = [];
    for (const doctor of matches) {
      const slots = await this.prisma.slot.findMany({
        where: {
          doctorId: doctor.id,
          status: 'OPEN',
          startsAt: { gte: startOfCairoDay(today), lt: startOfCairoDay(addDays(last, 1)) },
          clinic: { active: true },
        },
        orderBy: { startsAt: 'asc' },
        select: { startsAt: true, endsAt: true, clinic: { select: CLINIC_SELECT } },
      });
      const days = new Map<string, { date: string; first: Date; last: Date; clinic: ClinicRow }>();
      for (const slot of slots) {
        const key = `${dayOf(slot.startsAt)}|${slot.clinic.nameEn}`;
        const day = days.get(key) ?? { date: dayOf(slot.startsAt), first: slot.startsAt, last: slot.endsAt, clinic: slot.clinic };
        if (slot.endsAt > day.last) day.last = slot.endsAt;
        days.set(key, day);
      }
      const away = await this.prisma.doctorAbsence.findMany({
        where: { doctorId: doctor.id, toDay: { gte: dateOnly(today) }, fromDay: { lte: dateOnly(last) } },
        orderBy: { fromDay: 'asc' },
        select: { fromDay: true, toDay: true },
      });
      doctors.push({
        doctor: doctor.name,
        working: [...days.values()].slice(0, MAX_ROWS).map((d) => ({
          date: d.date,
          from: hhmm(d.first),
          to: hhmm(d.last),
          ...clinicView(d.clinic, lang),
        })),
        away: away.map((a) => ({ from: isoDay(a.fromDay), to: isoDay(a.toDay) })),
      });
    }
    return { from: today, to: last, doctors };
  }

  private async nextFreeTimes(input: Input, lang: ToolLanguage, now: Date): Promise<ToolResult> {
    const department = await this.department(input.department, lang);
    if ('error' in department) return department;
    let doctorIds: string[] | undefined;
    if (input.doctor) {
      const matches = await this.doctors(input.doctor);
      if (matches.length === 0) return { error: `No doctor's name contains "${input.doctor}".` };
      doctorIds = matches.map((d) => d.id);
    }
    const slots = await this.prisma.slot.findMany({
      where: {
        startsAt: { gt: now },
        status: 'OPEN',
        appointments: { none: HOLDS_SLOT },
        doctor: { active: true },
        ...(doctorIds && { doctorId: { in: doctorIds } }),
        clinic: {
          active: true,
          department: { active: true, kind: 'CLINICAL' },
          ...(department.ids && { departmentId: { in: department.ids } }),
        },
      },
      orderBy: { startsAt: 'asc' },
      take: input.limit ?? 5,
      select: { startsAt: true, doctor: { select: { name: true } }, clinic: { select: CLINIC_SELECT } },
    });
    return {
      ...department.label,
      freeTimes: slots.map((s) => ({
        date: dayOf(s.startsAt),
        time: hhmm(s.startsAt),
        doctor: s.doctor.name,
        ...clinicView(s.clinic, lang),
      })),
    };
  }

  private async doctorsAway(input: Input, lang: ToolLanguage, now: Date): Promise<ToolResult> {
    const department = await this.department(input.department, lang);
    if ('error' in department) return department;
    const from = input.date ?? cairoToday(now);
    const to = input.date_to ?? addDays(from, 13);
    if (to < from) return { error: 'date_to is before date.' };
    const absences = await this.prisma.doctorAbsence.findMany({
      where: {
        toDay: { gte: dateOnly(from) },
        fromDay: { lte: dateOnly(to) },
        ...(department.ids && {
          doctor: { staffClinics: { some: { clinic: { departmentId: { in: department.ids } } } } },
        }),
      },
      orderBy: { fromDay: 'asc' },
      take: MAX_ROWS,
      // Never the reason: it can be personal.
      select: { fromDay: true, toDay: true, doctor: { select: { name: true } } },
    });
    return {
      from,
      to,
      ...department.label,
      away: absences.map((a) => ({ doctor: a.doctor.name, from: isoDay(a.fromDay), to: isoDay(a.toDay) })),
    };
  }

  private async queueStatus(input: Input, lang: ToolLanguage, now: Date): Promise<ToolResult> {
    const department = await this.department(input.department, lang);
    if ('error' in department) return department;
    const { start, end } = cairoDayRange(cairoToday(now));
    const visits = await this.prisma.appointment.findMany({
      where: {
        status: { in: ['CHECKED_IN', 'IN_CONSULTATION'] },
        slot: {
          startsAt: { gte: start, lt: end },
          ...(department.ids && { clinic: { departmentId: { in: department.ids } } }),
        },
      },
      // Counts only: nothing about who is waiting.
      select: { status: true, slot: { select: { doctor: { select: { id: true, name: true } }, clinic: { select: CLINIC_SELECT } } } },
    });
    const rows = new Map<string, { doctor: string; clinic: ClinicRow; waiting: number; withDoctor: number }>();
    for (const v of visits) {
      const key = `${v.slot.doctor.id}|${v.slot.clinic.nameEn}`;
      const row = rows.get(key) ?? { doctor: v.slot.doctor.name, clinic: v.slot.clinic, waiting: 0, withDoctor: 0 };
      if (v.status === 'CHECKED_IN') row.waiting += 1;
      else row.withDoctor += 1;
      rows.set(key, row);
    }
    return {
      now: hhmm(now),
      ...department.label,
      queues: [...rows.values()].slice(0, MAX_ROWS).map((r) => ({
        doctor: r.doctor,
        ...clinicView(r.clinic, lang),
        waiting: r.waiting,
        withDoctor: r.withDoctor,
      })),
    };
  }

  private async clinicLocations(input: Input, lang: ToolLanguage): Promise<ToolResult> {
    const department = await this.department(input.department, lang);
    if ('error' in department) return department;
    const clinics = await this.prisma.clinic.findMany({
      where: { active: true, department: { active: true }, ...(department.ids && { departmentId: { in: department.ids } }) },
      orderBy: [{ department: { nameEn: 'asc' } }, { nameEn: 'asc' }],
      take: MAX_ROWS,
      select: { ...CLINIC_SELECT, directionsEn: true, directionsAr: true },
    });
    return {
      ...department.label,
      clinics: clinics.map((c) => ({
        ...clinicView(c, lang),
        directions: lang === 'ar' ? c.directionsAr : c.directionsEn,
      })),
    };
  }

  // ---------------------------------------------------------------- helpers

  /** The departments a name matches, or none given (all). */
  private async department(
    text: string | undefined,
    lang: ToolLanguage,
  ): Promise<{ ids?: string[]; label: { department?: string } } | { error: string; departments: string[] }> {
    if (!text) return { label: {} };
    const all = await this.prisma.department.findMany({
      where: { active: true },
      select: { id: true, nameEn: true, nameAr: true },
    });
    const matching = (wanted: string) =>
      all.filter(
        (d) => d.id === text || d.nameEn.toLowerCase().includes(wanted) || d.nameAr.includes(wanted),
      );
    const whole = text.toLowerCase().trim();
    let matches = matching(whole);
    // "ortho surgeons" → "ortho"; "قسم العظام" → "العظام".
    if (matches.length === 0)
      for (const word of whole.split(/\s+/).filter((w) => w.length >= 4)) {
        matches = matching(word);
        if (matches.length > 0) break;
      }
    if (matches.length === 0)
      return { error: `No department matches "${text}".`, departments: all.map((d) => (lang === 'ar' ? d.nameAr : d.nameEn)) };
    return {
      ids: matches.map((d) => d.id),
      label: { department: matches.map((d) => (lang === 'ar' ? d.nameAr : d.nameEn)).join(', ') },
    };
  }

  /** Active doctors whose name contains the text. */
  private doctors(text: string) {
    return this.prisma.account.findMany({
      where: { type: 'STAFF', active: true, roles: { has: 'DOCTOR' }, name: { contains: nameQuery(text), mode: 'insensitive' } },
      orderBy: { name: 'asc' },
      take: 11,
      select: { id: true, name: true },
    });
  }

  private validate(tool: ToolDefinition, args: Record<string, unknown>, now: Date): Input {
    const input: Input = {};
    const today = cairoToday(now);
    for (const param of tool.params) {
      const value = args[param];
      if (value === undefined || value === null || value === '') continue;
      const schema = PARAM_SCHEMAS[param];
      if (schema.type === 'integer') {
        const n = typeof value === 'string' ? Number(value) : value;
        if (typeof n !== 'number' || !Number.isInteger(n) || n < schema.minimum! || n > schema.maximum!)
          throw new ToolInputError(`${param} must be a whole number from ${schema.minimum} to ${schema.maximum}.`);
        (input as Record<ToolParam, unknown>)[param] = n;
        continue;
      }
      if (typeof value !== 'string' || value.trim().length > 100)
        throw new ToolInputError(`${param} must be text of at most 100 characters.`);
      const text = value.trim();
      if ((param === 'date' || param === 'date_to') && (!isCairoDay(text) || text < addDays(today, -30) || text > addDays(today, 90)))
        throw new ToolInputError(`${param} must be a day (YYYY-MM-DD) from 30 days ago to 90 days ahead.`);
      (input as Record<ToolParam, unknown>)[param] = text;
    }
    for (const param of tool.required)
      if ((input as Record<ToolParam, unknown>)[param] === undefined) throw new ToolInputError(`${param} is required.`);
    return input;
  }
}

interface Input {
  department?: string;
  doctor?: string;
  date?: string;
  date_to?: string;
  days?: number;
  limit?: number;
}

const CLINIC_SELECT = {
  nameEn: true,
  nameAr: true,
  building: true,
  floor: true,
  department: { select: { nameEn: true, nameAr: true } },
} satisfies Prisma.ClinicSelect;
type ClinicRow = Prisma.ClinicGetPayload<{ select: typeof CLINIC_SELECT }>;

function clinicView(c: ClinicRow, lang: ToolLanguage) {
  return {
    department: lang === 'ar' ? c.department.nameAr : c.department.nameEn,
    clinic: lang === 'ar' ? c.nameAr : c.nameEn,
    building: c.building,
    floor: c.floor,
  };
}

/** A `@db.Date` column compares with a UTC-midnight Date. */
const dateOnly = (day: string) => new Date(`${day}T00:00:00Z`);
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
