import type { LocalizedText } from '../../shared/clinic.views.js';

/**
 * The live hospital-data tools (business.md, AI features). Read-only. Common
 * tools expose hospital/doctor data, admin tools expose aggregates only, and
 * patient-self tools are bound to the authenticated patient by the core. One
 * list is shared by the admin chatbot, patient assistant and MCP endpoint.
 *
 * Every tool takes some of the same few named parameters (a flat set, so even a
 * small local model can fill them in reliably).
 */
export type ToolParam =
  'department' | 'doctor' | 'date' | 'date_to' | 'days' | 'limit';
export type ToolAudience = 'ADMIN' | 'PATIENT';
export type ToolName =
  | 'doctor_directory'
  | 'doctors_on_duty'
  | 'doctor_schedule'
  | 'next_free_times'
  | 'doctors_away'
  | 'queue_status'
  | 'clinic_locations'
  | 'patient_counts'
  | 'my_appointments'
  | 'my_current_visit'
  | 'my_released_results'
  | 'my_visit_summaries';

export interface ToolDefinition {
  name: ToolName;
  /** Shown as the answer's source, e.g. "Live: doctors on duty". */
  title: LocalizedText;
  description: string;
  params: readonly ToolParam[];
  /** Params the tool can't run without. */
  required: readonly ToolParam[];
  audiences: readonly ToolAudience[];
  /** The core must bind the authenticated patient; the model never supplies an ID. */
  requiresPatient?: boolean;
}

const BOTH = ['ADMIN', 'PATIENT'] as const;
const ADMIN = ['ADMIN'] as const;
const PATIENT = ['PATIENT'] as const;

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: 'doctor_directory',
    title: { en: 'Live: doctor directory', ar: 'مباشر: دليل الأطباء' },
    description:
      "All active doctors, optionally in one department, with their assigned clinics and locations. Use for 'list all doctors', 'ortho docs' and doctor-directory questions; it is not limited to doctors working today.",
    params: ['department'],
    required: [],
    audiences: BOTH,
  },
  {
    name: 'doctors_on_duty',
    title: { en: 'Live: doctors on duty', ar: 'مباشر: الأطباء المناوبون' },
    description:
      "Which doctors work on a day (default today), optionally in one department: each doctor's clinic, location, working hours, whether they are working right now, and how many free appointment times they have left. Use for 'who is available now/today/tomorrow'.",
    params: ['department', 'date'],
    required: [],
    audiences: BOTH,
  },
  {
    name: 'doctor_schedule',
    title: { en: "Live: doctor's schedule", ar: 'مباشر: جدول الطبيب' },
    description:
      "One doctor's working days and hours for the coming days (days: 1-14, default 7), by name (part of the name is fine), and any days they are away.",
    params: ['doctor', 'days'],
    required: ['doctor'],
    audiences: BOTH,
  },
  {
    name: 'next_free_times',
    title: {
      en: 'Live: free appointment times',
      ar: 'مباشر: المواعيد المتاحة',
    },
    description:
      'The earliest free appointment times that can still be booked, for a department or a doctor (limit: 1-10, default 5).',
    params: ['department', 'doctor', 'limit'],
    required: [],
    audiences: BOTH,
  },
  {
    name: 'doctors_away',
    title: { en: 'Live: doctors away', ar: 'مباشر: الأطباء الغائبون' },
    description:
      'Doctors who are away (leave, conference) between two days (date to date_to, default the next 14 days), optionally in one department.',
    params: ['department', 'date', 'date_to'],
    required: [],
    audiences: BOTH,
  },
  {
    name: 'queue_status',
    title: { en: 'Live: waiting now', ar: 'مباشر: الانتظار الآن' },
    description:
      'How many people are waiting right now for each doctor today, and how many are with the doctor, optionally in one department. Counts only.',
    params: ['department'],
    required: [],
    audiences: BOTH,
  },
  {
    name: 'clinic_locations',
    title: {
      en: 'Live: clinics and locations',
      ar: 'مباشر: العيادات وأماكنها',
    },
    description:
      "The hospital's departments and clinics, with each clinic's building, floor and directions, optionally for one department.",
    params: ['department'],
    required: [],
    audiences: BOTH,
  },
  {
    name: 'patient_counts',
    title: { en: 'Live: patient counts', ar: 'مباشر: أعداد المرضى' },
    description:
      'Aggregate patient-profile counts only: total, active and inactive. Admin only. Never returns a patient name, phone number, identifier, visit or medical detail.',
    params: [],
    required: [],
    audiences: ADMIN,
  },
  {
    name: 'my_appointments',
    title: { en: 'My appointments', ar: 'مواعيدي' },
    description:
      "The signed-in patient's own upcoming and recent appointments: status, date, time, doctor and clinic. The patient is fixed from the session; never ask for or supply a patient ID.",
    params: [],
    required: [],
    audiences: PATIENT,
    requiresPatient: true,
  },
  {
    name: 'my_current_visit',
    title: { en: 'My current visit', ar: 'زيارتي الحالية' },
    description:
      "The signed-in patient's own current or next visit, including journey stage, next step, location and people ahead when checked in. The patient is fixed from the session.",
    params: [],
    required: [],
    audiences: PATIENT,
    requiresPatient: true,
  },
  {
    name: 'my_released_results',
    title: { en: 'My released results', ar: 'نتائجي المتاحة' },
    description:
      "The signed-in patient's own released tests and newest doctor-approved plain-language explanations. Unreleased results and result files are never returned. The patient is fixed from the session.",
    params: [],
    required: [],
    audiences: PATIENT,
    requiresPatient: true,
  },
  {
    name: 'my_visit_summaries',
    title: { en: 'My visit summaries', ar: 'ملخصات زياراتي' },
    description:
      "The signed-in patient's own recent completed visits and patient-facing summaries. Clinical notes are never returned. The patient is fixed from the session.",
    params: [],
    required: [],
    audiences: PATIENT,
    requiresPatient: true,
  },
];

/** What each parameter means, for the AI and for MCP clients. */
export const PARAM_SCHEMAS: Record<
  ToolParam,
  {
    type: 'string' | 'integer';
    description: string;
    minimum?: number;
    maximum?: number;
  }
> = {
  department: {
    type: 'string',
    description:
      "A department's name or part of it, in English or Arabic (e.g. 'ortho', 'الجلدية').",
  },
  doctor: {
    type: 'string',
    description: "A doctor's name or part of it (e.g. 'Laila').",
  },
  date: { type: 'string', description: 'A Cairo day, YYYY-MM-DD.' },
  date_to: { type: 'string', description: 'The last Cairo day, YYYY-MM-DD.' },
  days: {
    type: 'integer',
    minimum: 1,
    maximum: 14,
    description: 'How many days ahead, 1-14.',
  },
  limit: {
    type: 'integer',
    minimum: 1,
    maximum: 10,
    description: 'How many results, 1-10.',
  },
};

export function toolsFor(audience: ToolAudience): ToolDefinition[] {
  return TOOLS.filter((t) => t.audiences.includes(audience));
}

export function findTool(
  name: string,
  audience: ToolAudience,
): ToolDefinition | undefined {
  return toolsFor(audience).find((t) => t.name === name);
}

/** A tool's JSON input schema (MCP `inputSchema`). */
export function inputSchema(tool: ToolDefinition): Record<string, unknown> {
  return {
    type: 'object',
    properties: Object.fromEntries(
      tool.params.map((p) => [p, PARAM_SCHEMAS[p]]),
    ),
    required: [...tool.required],
    additionalProperties: false,
  };
}
