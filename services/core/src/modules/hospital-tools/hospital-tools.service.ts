import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { AuditService } from '../../shared/audit.service.js';
import {
  addDays,
  cairoDayRange,
  cairoToday,
  isCairoDay,
  startOfCairoDay,
} from '../../shared/cairo-time.js';
import type { Caller } from '../../shared/caller.js';
import { PrismaService } from '../../shared/prisma.service.js';
import { HOLDS_SLOT } from '../appointments/appointments.service.js';
import {
  findTool,
  PARAM_SCHEMAS,
  type ToolAudience,
  type ToolDefinition,
  type ToolParam,
} from './tools.js';

export type ToolLanguage = 'ar' | 'en';
export type ToolResult = Record<string, unknown>;

interface RunOptions {
  audience: ToolAudience;
  language: ToolLanguage;
  now?: Date;
  /** Bound by the authenticated core route; never supplied by the model. */
  caller?: Caller;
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
 * read-only. Public/admin results contain no patient details. Patient-self
 * results are selected with the authenticated caller ID, omit identifiers and
 * expose only the patient's allowed views. Bad input comes back as `{ error }`
 * so the AI (or an MCP client) can correct itself.
 */
@Injectable()
export class HospitalToolsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async run(
    name: string,
    args: Record<string, unknown>,
    options: RunOptions,
  ): Promise<ToolResult> {
    const tool = findTool(name, options.audience);
    if (!tool) return { error: `Unknown tool: ${name}` };
    const now = options.now ?? new Date();
    try {
      if (tool.requiresPatient && options.caller?.type !== 'PATIENT')
        return { error: 'This tool requires the signed-in patient.' };
      const input = this.validate(tool, args ?? {}, now);
      const lang = options.language;
      let result: ToolResult;
      switch (tool.name) {
        case 'doctor_directory':
          result = await this.doctorDirectory(input, lang);
          break;
        case 'doctors_on_duty':
          result = await this.doctorsOnDuty(input, lang, now);
          break;
        case 'doctor_schedule':
          result = await this.doctorSchedule(input, lang, now);
          break;
        case 'next_free_times':
          result = await this.nextFreeTimes(input, lang, now);
          break;
        case 'doctors_away':
          result = await this.doctorsAway(input, lang, now);
          break;
        case 'queue_status':
          result = await this.queueStatus(input, lang, now);
          break;
        case 'clinic_locations':
          result = await this.clinicLocations(input, lang);
          break;
        case 'patient_counts':
          result = await this.patientCounts();
          break;
        case 'my_appointments':
          result = await this.myAppointments(options.caller!, lang, now);
          break;
        case 'my_current_visit':
          result = await this.myCurrentVisit(options.caller!, lang, now);
          break;
        case 'my_released_results':
          result = await this.myReleasedResults(options.caller!, lang);
          break;
        case 'my_visit_summaries':
          result = await this.myVisitSummaries(options.caller!, lang);
          break;
      }
      if (tool.requiresPatient)
        await this.audit.record({
          caller: options.caller!,
          action: 'assistant.self_data.read',
          entityType: 'account',
          entityId: options.caller!.id,
          outcome: 'SUCCESS',
          details: { tool: tool.name },
        });
      return result;
    } catch (error) {
      if (error instanceof ToolInputError) return { error: error.message };
      throw error;
    }
  }

  // ------------------------------------------------------------------ tools

  private async doctorDirectory(
    input: Input,
    lang: ToolLanguage,
  ): Promise<ToolResult> {
    const department = await this.department(input.department, lang);
    if ('error' in department) return department;
    const doctors = await this.prisma.account.findMany({
      where: {
        type: 'STAFF',
        active: true,
        roles: { has: 'DOCTOR' },
        ...(department.ids && {
          staffClinics: {
            some: {
              clinic: { active: true, departmentId: { in: department.ids } },
            },
          },
        }),
      },
      orderBy: { name: 'asc' },
      take: MAX_ROWS,
      select: {
        name: true,
        staffClinics: {
          where: {
            clinic: {
              active: true,
              department: { active: true },
              ...(department.ids && { departmentId: { in: department.ids } }),
            },
          },
          select: { clinic: { select: CLINIC_SELECT } },
        },
      },
    });
    return {
      ...department.label,
      doctors: doctors.map((doctor) => ({
        doctor: doctor.name,
        clinics: doctor.staffClinics.map(({ clinic }) =>
          clinicView(clinic, lang),
        ),
      })),
    };
  }

  private async doctorsOnDuty(
    input: Input,
    lang: ToolLanguage,
    now: Date,
  ): Promise<ToolResult> {
    const department = await this.department(input.department, lang);
    if ('error' in department) return department;
    const day = input.date ?? cairoToday(now);
    const { start, end } = cairoDayRange(day);
    const slots = await this.prisma.slot.findMany({
      where: {
        startsAt: { gte: start, lt: end },
        status: 'OPEN',
        doctor: { active: true },
        clinic: {
          active: true,
          ...(department.ids && { departmentId: { in: department.ids } }),
        },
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
    const rows = new Map<
      string,
      {
        doctor: string;
        first: Date;
        last: Date;
        free: number;
        clinic: ClinicRow;
      }
    >();
    for (const slot of slots) {
      const key = `${slot.doctor.id}|${slot.clinic.nameEn}`;
      const row = rows.get(key) ?? {
        doctor: slot.doctor.name,
        first: slot.startsAt,
        last: slot.endsAt,
        free: 0,
        clinic: slot.clinic,
      };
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

  private async doctorSchedule(
    input: Input,
    lang: ToolLanguage,
    now: Date,
  ): Promise<ToolResult> {
    const matches = await this.doctors(input.doctor!);
    if (matches.length === 0)
      return { error: `No doctor's name contains "${input.doctor}".` };
    if (matches.length > 5)
      return {
        error: 'Several doctors match; ask for a fuller name.',
        matches: matches.slice(0, 10).map((d) => d.name),
      };
    const today = cairoToday(now);
    const last = addDays(today, (input.days ?? 7) - 1);
    const doctors = [];
    for (const doctor of matches) {
      const slots = await this.prisma.slot.findMany({
        where: {
          doctorId: doctor.id,
          status: 'OPEN',
          startsAt: {
            gte: startOfCairoDay(today),
            lt: startOfCairoDay(addDays(last, 1)),
          },
          clinic: { active: true },
        },
        orderBy: { startsAt: 'asc' },
        select: {
          startsAt: true,
          endsAt: true,
          clinic: { select: CLINIC_SELECT },
        },
      });
      const days = new Map<
        string,
        { date: string; first: Date; last: Date; clinic: ClinicRow }
      >();
      for (const slot of slots) {
        const key = `${dayOf(slot.startsAt)}|${slot.clinic.nameEn}`;
        const day = days.get(key) ?? {
          date: dayOf(slot.startsAt),
          first: slot.startsAt,
          last: slot.endsAt,
          clinic: slot.clinic,
        };
        if (slot.endsAt > day.last) day.last = slot.endsAt;
        days.set(key, day);
      }
      const away = await this.prisma.doctorAbsence.findMany({
        where: {
          doctorId: doctor.id,
          toDay: { gte: dateOnly(today) },
          fromDay: { lte: dateOnly(last) },
        },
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
        away: away.map((a) => ({
          from: isoDay(a.fromDay),
          to: isoDay(a.toDay),
        })),
      });
    }
    return { from: today, to: last, doctors };
  }

  private async nextFreeTimes(
    input: Input,
    lang: ToolLanguage,
    now: Date,
  ): Promise<ToolResult> {
    const department = await this.department(input.department, lang);
    if ('error' in department) return department;
    let doctorIds: string[] | undefined;
    if (input.doctor) {
      const matches = await this.doctors(input.doctor);
      if (matches.length === 0)
        return { error: `No doctor's name contains "${input.doctor}".` };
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
      select: {
        startsAt: true,
        doctor: { select: { name: true } },
        clinic: { select: CLINIC_SELECT },
      },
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

  private async doctorsAway(
    input: Input,
    lang: ToolLanguage,
    now: Date,
  ): Promise<ToolResult> {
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
          doctor: {
            staffClinics: {
              some: { clinic: { departmentId: { in: department.ids } } },
            },
          },
        }),
      },
      orderBy: { fromDay: 'asc' },
      take: MAX_ROWS,
      // Never the reason: it can be personal.
      select: {
        fromDay: true,
        toDay: true,
        doctor: { select: { name: true } },
      },
    });
    return {
      from,
      to,
      ...department.label,
      away: absences.map((a) => ({
        doctor: a.doctor.name,
        from: isoDay(a.fromDay),
        to: isoDay(a.toDay),
      })),
    };
  }

  private async queueStatus(
    input: Input,
    lang: ToolLanguage,
    now: Date,
  ): Promise<ToolResult> {
    const department = await this.department(input.department, lang);
    if ('error' in department) return department;
    const { start, end } = cairoDayRange(cairoToday(now));
    const visits = await this.prisma.appointment.findMany({
      where: {
        status: { in: ['CHECKED_IN', 'IN_CONSULTATION'] },
        slot: {
          startsAt: { gte: start, lt: end },
          ...(department.ids && {
            clinic: { departmentId: { in: department.ids } },
          }),
        },
      },
      // Counts only: nothing about who is waiting.
      select: {
        status: true,
        slot: {
          select: {
            doctor: { select: { id: true, name: true } },
            clinic: { select: CLINIC_SELECT },
          },
        },
      },
    });
    const rows = new Map<
      string,
      { doctor: string; clinic: ClinicRow; waiting: number; withDoctor: number }
    >();
    for (const v of visits) {
      const key = `${v.slot.doctor.id}|${v.slot.clinic.nameEn}`;
      const row = rows.get(key) ?? {
        doctor: v.slot.doctor.name,
        clinic: v.slot.clinic,
        waiting: 0,
        withDoctor: 0,
      };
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

  private async clinicLocations(
    input: Input,
    lang: ToolLanguage,
  ): Promise<ToolResult> {
    const department = await this.department(input.department, lang);
    if ('error' in department) return department;
    const clinics = await this.prisma.clinic.findMany({
      where: {
        active: true,
        department: { active: true },
        ...(department.ids && { departmentId: { in: department.ids } }),
      },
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

  private async patientCounts(): Promise<ToolResult> {
    // COUNT(id), not COUNT(*): the core intentionally has column-level access
    // to safe account fields only. managed_only stays auth-only (schema.md).
    const [counts] = await this.prisma.$queryRaw<PatientCountsRow[]>(Prisma.sql`
      SELECT
        COUNT(id) FILTER (WHERE active)::int AS "activePatients",
        COUNT(id) FILTER (WHERE NOT active)::int AS "inactivePatients"
      FROM auth.accounts
      WHERE type = CAST('PATIENT' AS auth."AccountType")
    `);
    const active = counts?.activePatients ?? 0;
    const inactive = counts?.inactivePatients ?? 0;
    return {
      patientProfiles: active + inactive,
      activePatients: active,
      inactivePatients: inactive,
    };
  }

  private async myAppointments(
    caller: Caller,
    lang: ToolLanguage,
    now: Date,
  ): Promise<ToolResult> {
    const patient = await this.patientName(caller.id);
    const rows = await this.prisma.appointment.findMany({
      where: { patientId: caller.id },
      orderBy: { slot: { startsAt: 'desc' } },
      take: 30,
      select: SELF_APPOINTMENT_SELECT,
    });
    const appointments = rows.map((row) => ({
      when:
        row.status === 'CHECKED_IN' ||
        row.status === 'IN_CONSULTATION' ||
        (row.status === 'BOOKED' && row.slot.endsAt >= now)
          ? 'upcoming'
          : 'past',
      status: row.status,
      date: dayOf(row.slot.startsAt),
      from: hhmm(row.slot.startsAt),
      to: hhmm(row.slot.endsAt),
      doctor: row.slot.doctor.name,
      ...clinicView(row.slot.clinic, lang),
      cancelReason: row.cancelReason
        ? sanitizePatientText(row.cancelReason, patient)
        : null,
      rescheduleReason: row.rescheduleReason
        ? sanitizePatientText(row.rescheduleReason, patient)
        : null,
    }));
    return {
      upcoming: appointments
        .filter((a) => a.when === 'upcoming')
        .reverse()
        .slice(0, 10),
      recent: appointments.filter((a) => a.when === 'past').slice(0, 10),
    };
  }

  private async myCurrentVisit(
    caller: Caller,
    lang: ToolLanguage,
    now: Date,
  ): Promise<ToolResult> {
    const appointment = await this.prisma.appointment.findFirst({
      where: {
        patientId: caller.id,
        OR: [
          { status: { in: ['CHECKED_IN', 'IN_CONSULTATION'] } },
          { status: 'BOOKED', slot: { endsAt: { gte: now } } },
        ],
      },
      orderBy: { slot: { startsAt: 'asc' } },
      select: CURRENT_VISIT_SELECT,
    });
    if (!appointment) return { currentVisit: null };

    const pendingTest = appointment.testOrders.find(
      (test) => test.status === 'REQUESTED' || test.status === 'IN_PROGRESS',
    );
    const releasedTest = appointment.testOrders.find(
      (test) => test.status === 'RELEASED',
    );
    const stage =
      appointment.status === 'BOOKED'
        ? 'BOOKED'
        : appointment.status === 'CHECKED_IN'
          ? 'CHECKED_IN'
          : pendingTest
            ? 'TEST_ORDERED'
            : releasedTest
              ? 'RESULT_READY'
              : 'WITH_DOCTOR';
    const stageRow = await this.prisma.journeyStage.findUnique({
      where: { code: stage },
      select: {
        titleEn: true,
        titleAr: true,
        nextStepEn: true,
        nextStepAr: true,
        location: true,
      },
    });
    const locationClinic =
      stageRow?.location === 'TEST_CLINIC' && pendingTest
        ? pendingTest.clinic
        : stageRow?.location === 'APPOINTMENT_CLINIC'
          ? appointment.slot.clinic
          : null;
    const peopleAhead =
      appointment.status === 'CHECKED_IN' && appointment.checkedInAt
        ? await this.prisma.appointment.count({
            where: {
              status: 'CHECKED_IN',
              slot: {
                clinicId: appointment.slot.clinicId,
                doctorId: appointment.slot.doctorId,
              },
              OR: aheadOf({
                id: appointment.id,
                checkedInAt: appointment.checkedInAt,
                movedUpAt: appointment.movedUpAt,
              }),
            },
          })
        : null;
    return {
      currentVisit: {
        status: appointment.status,
        date: dayOf(appointment.slot.startsAt),
        from: hhmm(appointment.slot.startsAt),
        to: hhmm(appointment.slot.endsAt),
        doctor: appointment.slot.doctor.name,
        ...clinicView(appointment.slot.clinic, lang),
        stage,
        title: stageRow
          ? lang === 'ar'
            ? stageRow.titleAr
            : stageRow.titleEn
          : stage,
        nextStep: stageRow
          ? lang === 'ar'
            ? stageRow.nextStepAr
            : stageRow.nextStepEn
          : null,
        location: locationClinic ? clinicView(locationClinic, lang) : null,
        peopleAhead,
      },
    };
  }

  private async myReleasedResults(
    caller: Caller,
    lang: ToolLanguage,
  ): Promise<ToolResult> {
    const patient = await this.patientName(caller.id);
    const rows = await this.prisma.testOrder.findMany({
      where: { status: 'RELEASED', appointment: { patientId: caller.id } },
      orderBy: { releasedAt: 'desc' },
      take: 20,
      select: {
        testName: true,
        releasedAt: true,
        clinic: { select: CLINIC_SELECT },
        resultFile: { select: { id: true } },
        explanations: {
          where: { status: 'APPROVED' },
          orderBy: { version: 'desc' },
          take: 1,
          select: { textEn: true, textAr: true },
        },
      },
    });
    return {
      results: rows.map((row) => ({
        test: row.testName,
        releasedAt: row.releasedAt?.toISOString() ?? null,
        ...clinicView(row.clinic, lang),
        resultFileAvailable: Boolean(row.resultFile),
        explanation: row.explanations[0]
          ? sanitizePatientText(
              lang === 'ar'
                ? row.explanations[0].textAr
                : row.explanations[0].textEn,
              patient,
            )
          : null,
      })),
    };
  }

  private async myVisitSummaries(
    caller: Caller,
    lang: ToolLanguage,
  ): Promise<ToolResult> {
    const patient = await this.patientName(caller.id);
    const visits = await this.prisma.appointment.findMany({
      where: {
        patientId: caller.id,
        status: 'COMPLETED',
        noteVersions: { some: { patientSummary: { not: null } } },
      },
      orderBy: { completedAt: 'desc' },
      take: 20,
      select: {
        completedAt: true,
        slot: {
          select: {
            doctor: { select: { name: true } },
            clinic: { select: CLINIC_SELECT },
          },
        },
        noteVersions: {
          where: { patientSummary: { not: null } },
          orderBy: { version: 'desc' },
          take: 1,
          select: { patientSummary: true },
        },
      },
    });
    return {
      summaries: visits.map((visit) => ({
        completedAt: visit.completedAt?.toISOString() ?? null,
        doctor: visit.slot.doctor.name,
        ...clinicView(visit.slot.clinic, lang),
        summary: sanitizePatientText(
          visit.noteVersions[0]?.patientSummary ?? '',
          patient,
        ),
      })),
    };
  }

  private async patientName(id: string): Promise<string> {
    return (
      (
        await this.prisma.account.findUnique({
          where: { id },
          select: { name: true },
        })
      )?.name ?? ''
    );
  }

  // ---------------------------------------------------------------- helpers

  /** The departments a name matches, or none given (all). */
  private async department(
    text: string | undefined,
    lang: ToolLanguage,
  ): Promise<
    | { ids?: string[]; label: { department?: string } }
    | { error: string; departments: string[] }
  > {
    if (!text) return { label: {} };
    const all = await this.prisma.department.findMany({
      where: { active: true },
      select: { id: true, nameEn: true, nameAr: true },
    });
    const matching = (wanted: string) =>
      all.filter(
        (d) =>
          d.id === text ||
          d.nameEn.toLowerCase().includes(wanted) ||
          d.nameAr.includes(wanted),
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
      return {
        error: `No department matches "${text}".`,
        departments: all.map((d) => (lang === 'ar' ? d.nameAr : d.nameEn)),
      };
    return {
      ids: matches.map((d) => d.id),
      label: {
        department: matches
          .map((d) => (lang === 'ar' ? d.nameAr : d.nameEn))
          .join(', '),
      },
    };
  }

  /** Active doctors whose name contains the text. */
  private doctors(text: string) {
    return this.prisma.account.findMany({
      where: {
        type: 'STAFF',
        active: true,
        roles: { has: 'DOCTOR' },
        name: { contains: nameQuery(text), mode: 'insensitive' },
      },
      orderBy: { name: 'asc' },
      take: 11,
      select: { id: true, name: true },
    });
  }

  private validate(
    tool: ToolDefinition,
    args: Record<string, unknown>,
    now: Date,
  ): Input {
    const input: Input = {};
    const today = cairoToday(now);
    for (const param of tool.params) {
      const value = args[param];
      if (value === undefined || value === null || value === '') continue;
      const schema = PARAM_SCHEMAS[param];
      if (schema.type === 'integer') {
        const n = typeof value === 'string' ? Number(value) : value;
        if (
          typeof n !== 'number' ||
          !Number.isInteger(n) ||
          n < schema.minimum! ||
          n > schema.maximum!
        )
          throw new ToolInputError(
            `${param} must be a whole number from ${schema.minimum} to ${schema.maximum}.`,
          );
        (input as Record<ToolParam, unknown>)[param] = n;
        continue;
      }
      if (typeof value !== 'string' || value.trim().length > 100)
        throw new ToolInputError(
          `${param} must be text of at most 100 characters.`,
        );
      const text = value.trim();
      if (
        (param === 'date' || param === 'date_to') &&
        (!isCairoDay(text) ||
          text < addDays(today, -30) ||
          text > addDays(today, 90))
      )
        throw new ToolInputError(
          `${param} must be a day (YYYY-MM-DD) from 30 days ago to 90 days ahead.`,
        );
      (input as Record<ToolParam, unknown>)[param] = text;
    }
    for (const param of tool.required)
      if ((input as Record<ToolParam, unknown>)[param] === undefined)
        throw new ToolInputError(`${param} is required.`);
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

interface PatientCountsRow {
  activePatients: number;
  inactivePatients: number;
}

const CLINIC_SELECT = {
  nameEn: true,
  nameAr: true,
  building: true,
  floor: true,
  department: { select: { nameEn: true, nameAr: true } },
} satisfies Prisma.ClinicSelect;
type ClinicRow = Prisma.ClinicGetPayload<{ select: typeof CLINIC_SELECT }>;

const SELF_APPOINTMENT_SELECT = {
  status: true,
  cancelReason: true,
  rescheduleReason: true,
  slot: {
    select: {
      startsAt: true,
      endsAt: true,
      doctor: { select: { name: true } },
      clinic: { select: CLINIC_SELECT },
    },
  },
} satisfies Prisma.AppointmentSelect;

const CURRENT_VISIT_SELECT = {
  id: true,
  status: true,
  checkedInAt: true,
  movedUpAt: true,
  slot: {
    select: {
      startsAt: true,
      endsAt: true,
      doctorId: true,
      clinicId: true,
      doctor: { select: { name: true } },
      clinic: { select: CLINIC_SELECT },
    },
  },
  testOrders: {
    orderBy: { orderedAt: 'desc' },
    select: { status: true, clinic: { select: CLINIC_SELECT } },
  },
} satisfies Prisma.AppointmentSelect;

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

/** Earlier rows in the same doctor/clinic queue, using the queue service's ordering. */
function aheadOf(me: {
  id: string;
  checkedInAt: Date;
  movedUpAt: Date | null;
}): Prisma.AppointmentWhereInput[] {
  const samePriority = { movedUpAt: me.movedUpAt };
  return [
    me.movedUpAt
      ? { movedUpAt: { gt: me.movedUpAt } }
      : { movedUpAt: { not: null } },
    { ...samePriority, checkedInAt: { lt: me.checkedInAt } },
    { ...samePriority, checkedInAt: me.checkedInAt, id: { lt: me.id } },
  ];
}

/** Keep direct identifiers out of model-bound patient-facing text. */
function sanitizePatientText(value: string, patientName: string): string {
  let text = value;
  const name = patientName.trim();
  if (name)
    text = text.replace(
      new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu'),
      '[patient]',
    );
  return text
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/giu, '[redacted]')
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu,
      '[redacted]',
    )
    .replace(/(?<!\w)\+?\d[\d\s()-]{7,}\d(?!\w)/gu, (match) =>
      match.replace(/\D/gu, '').length >= 9 ? '[redacted]' : match,
    );
}
