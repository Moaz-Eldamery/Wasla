// The audit log stores dotted action names as the services write them
// (`auth.login`, `appointment.check_in`, ...). The admin screen shows a fixed
// list instead (the contract's `AuditAction`). This file is the one place that
// maps between the two. A new dotted name shows as OTHER until it is added here.
import type { Prisma } from '../../generated/prisma/client.js';
import type { AuditOutcome } from '../../generated/prisma/enums.js';

export const AUDIT_ACTIONS = [
  'LOGIN',
  'LOGIN_FAILED',
  'LOGOUT',
  'PATIENT_REGISTERED',
  'PHONE_VERIFIED',
  'ACCESS_DENIED',
  'APPOINTMENT_BOOKED',
  'APPOINTMENT_CANCELLED',
  'CHECK_IN',
  'NO_SHOW',
  'QUEUE_MOVED',
  'VISIT_STARTED',
  'VISIT_COMPLETED',
  'RECORD_VIEWED',
  'NOTES_VIEWED',
  'NOTES_SAVED',
  'TEST_ORDERED',
  'TEST_STARTED',
  'RESULT_UPLOADED',
  'RESULT_RELEASED',
  'RESULT_VIEWED',
  'STAFF_CREATED',
  'STAFF_ROLES_CHANGED',
  'STAFF_DEACTIVATED',
  'STAFF_REACTIVATED',
  'DEPARTMENT_CHANGED',
  'CLINIC_CHANGED',
  'CLINIC_STAFF_CHANGED',
  'SCHEDULE_CHANGED',
  'FOLLOW_UP_REQUESTED',
  'DOCUMENT_ISSUED',
  'TEMPLATE_CHANGED',
  'REFERRAL_CHANGED',
  'APPROVAL_REQUESTED',
  'APPROVAL_DECIDED',
  'SERIES_CHANGED',
  'DOCTOR_AWAY',
  'APPOINTMENT_MOVED',
  'KNOWLEDGE_BASE_CHANGED',
  'KNOWLEDGE_BASE_REVIEWED',
  'OTHER',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

type Known = Exclude<AuditAction, 'OTHER'>;

/** The dotted names behind each action, and the outcomes, when only some count. */
const SOURCES: Record<Known, { names: string[]; outcomes?: AuditOutcome[] }> = {
  LOGIN: { names: ['auth.login'], outcomes: ['SUCCESS'] },
  LOGIN_FAILED: { names: ['auth.login'], outcomes: ['FAILED', 'DENIED'] },
  LOGOUT: { names: ['auth.logout'] },
  PATIENT_REGISTERED: { names: ['auth.register', 'auth.register_walk_in'] },
  PHONE_VERIFIED: { names: ['auth.verify_phone'] },
  ACCESS_DENIED: { names: ['access.forbidden'] },
  APPOINTMENT_BOOKED: { names: ['appointment.book', 'appointment.walk_in'] },
  APPOINTMENT_CANCELLED: { names: ['appointment.cancel'] },
  CHECK_IN: { names: ['appointment.check_in'] },
  NO_SHOW: { names: ['appointment.no_show'] },
  QUEUE_MOVED: { names: ['queue.move_up'] },
  VISIT_STARTED: { names: ['appointment.call_in', 'queue.call_next'] },
  VISIT_COMPLETED: { names: ['appointment.complete'] },
  RECORD_VIEWED: {
    names: [
      'appointment.read',
      'clinic.appointments.read',
      'journey.read',
      'queue.read',
      'queue.position.read',
      'test.read',
      'test.lab_list',
      'schedule.read',
      'todo.read',
      'follow_up.read',
      'document.read',
      'referral.read',
      'referral.list',
      'approval.read',
      'series.read',
      'absence.read',
      'assistant.self_data.read',
    ],
  },
  NOTES_VIEWED: { names: ['notes.read', 'notes.versions', 'notes.summary'] },
  NOTES_SAVED: { names: ['notes.save'] },
  TEST_ORDERED: { names: ['test.order'] },
  TEST_STARTED: { names: ['test.start'] },
  RESULT_UPLOADED: { names: ['result.upload'] },
  RESULT_RELEASED: { names: ['result.release'] },
  RESULT_VIEWED: { names: ['result.read', 'result.download'] },
  STAFF_CREATED: { names: ['staff.create'] },
  STAFF_ROLES_CHANGED: { names: ['staff.roles'] },
  STAFF_DEACTIVATED: { names: ['staff.deactivate'] },
  STAFF_REACTIVATED: { names: ['staff.reactivate'] },
  DEPARTMENT_CHANGED: {
    names: [
      'department.create',
      'department.update',
      'department.deactivate',
      'department.reactivate',
    ],
  },
  CLINIC_CHANGED: {
    names: [
      'clinic.create',
      'clinic.update',
      'clinic.deactivate',
      'clinic.reactivate',
    ],
  },
  CLINIC_STAFF_CHANGED: {
    names: ['clinic.staff.assign', 'clinic.staff.unassign'],
  },
  SCHEDULE_CHANGED: {
    names: ['slot.create', 'slot.block', 'slot.unblock', 'slot.cancel'],
  },
  FOLLOW_UP_REQUESTED: { names: ['follow_up.request'] },
  DOCUMENT_ISSUED: { names: ['document.issue'] },
  TEMPLATE_CHANGED: {
    names: [
      'document.template.create',
      'document.template.update',
      'document.template.delete',
    ],
  },
  REFERRAL_CHANGED: {
    names: ['referral.create', 'referral.cancel', 'referral.book'],
  },
  APPROVAL_REQUESTED: { names: ['approval.request'] },
  APPROVAL_DECIDED: { names: ['approval.decide'] },
  SERIES_CHANGED: { names: ['series.book', 'series.cancel'] },
  DOCTOR_AWAY: { names: ['absence.create'] },
  APPOINTMENT_MOVED: { names: ['appointment.reassign'] },
  KNOWLEDGE_BASE_CHANGED: {
    names: [
      'knowledge_base.create',
      'knowledge_base.update',
      'knowledge_base.deactivate',
      'knowledge_base.reactivate',
    ],
  },
  KNOWLEDGE_BASE_REVIEWED: {
    names: ['knowledge_base.review.approve', 'knowledge_base.review.reject'],
  },
};

const ALL_NAMES = [...new Set(Object.values(SOURCES).flatMap((s) => s.names))];

/** The screen's action for a stored entry. */
export function toAuditAction(
  name: string,
  outcome: AuditOutcome,
): AuditAction {
  for (const [action, source] of Object.entries(SOURCES) as [
    Known,
    (typeof SOURCES)[Known],
  ][]) {
    if (
      source.names.includes(name) &&
      (!source.outcomes || source.outcomes.includes(outcome))
    ) {
      return action;
    }
  }
  return 'OTHER';
}

/** The stored entries that show as `action`, for the log's action filter. */
export function auditActionWhere(
  action: AuditAction,
): Prisma.AuditLogWhereInput {
  if (action === 'OTHER') return { action: { notIn: ALL_NAMES } };
  const { names, outcomes } = SOURCES[action];
  return {
    action: { in: names },
    ...(outcomes && { outcome: { in: outcomes } }),
  };
}

export const AUDIT_ENTITY_TYPES = [
  'ACCOUNT',
  'APPOINTMENT',
  'SLOT',
  'TEST_ORDER',
  'DEPARTMENT',
  'CLINIC',
] as const;
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

/** The stored entity type (`test_order`) as the contract writes it (`TEST_ORDER`), or null. */
export function toAuditEntityType(
  stored: string | null,
): AuditEntityType | null {
  const upper = stored?.toUpperCase();
  return (AUDIT_ENTITY_TYPES as readonly string[]).includes(upper ?? '')
    ? (upper as AuditEntityType)
    : null;
}
