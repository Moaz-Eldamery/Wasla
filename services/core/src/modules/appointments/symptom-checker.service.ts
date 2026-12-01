import { Injectable } from '@nestjs/common';
import { AiClientService } from '../../shared/ai-client.service.js';
import type { Caller } from '../../shared/caller.js';
import { HospitalAssistantService } from '../hospital-tools/hospital-assistant.service.js';
import type { LocalizedText } from '../../shared/clinic.views.js';
import type { DepartmentView } from './appointment.views.js';
import { AppointmentsService } from './appointments.service.js';
import { isUrgent } from './urgent-symptoms.js';

const AI_PATH = '/internal/patient/symptom-check';
const EMERGENCY_NUMBER = '123';
/** After this many follow-up questions the assistant must decide. */
export const MAX_QUESTIONS = 4;

export type SymptomOutcome =
  'URGENT' | 'SUGGESTED' | 'UNSURE' | 'NOT_SYMPTOMS' | 'ASK' | 'INFO';

/** An earlier message of the conversation (the app keeps it; nothing is stored). */
export interface ConversationTurn {
  role: 'patient' | 'assistant';
  text: string;
}

/** The contract's `SymptomCheck`. */
export interface SymptomCheckView {
  outcome: SymptomOutcome;
  /**
   * The assistant's own words, in the patient's language: a follow-up question
   * (`ASK`), why this department (`SUGGESTED`) or a kind line (`UNSURE`). Checked
   * by the AI service's guardrails; null when there is none or it failed them.
   */
  reply: string | null;
  /** Fixed text in both languages; the app shows the one it's in. */
  message: LocalizedText;
  /** The bookable department, only when `SUGGESTED`. */
  department: DepartmentView | null;
  emergencyNumber: string;
}

interface AiResult {
  outcome: SymptomOutcome;
  departmentId?: string;
  reply?: string;
}

const isAiResult = (value: unknown): value is AiResult => {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Partial<AiResult>;
  return (
    ['URGENT', 'SUGGESTED', 'UNSURE', 'NOT_SYMPTOMS', 'ASK'].includes(
      result.outcome ?? '',
    ) &&
    (result.departmentId === undefined ||
      typeof result.departmentId === 'string') &&
    (result.reply === undefined || typeof result.reply === 'string')
  );
};

const URGENT: LocalizedText = {
  en: `Your symptoms may need emergency care. Call ${EMERGENCY_NUMBER} now or go to the nearest emergency department. Don't wait for an appointment.`,
  ar: `قد تحتاج أعراضك إلى رعاية طارئة. اتصل بالرقم ${EMERGENCY_NUMBER} الآن أو توجّه إلى أقرب قسم طوارئ، ولا تنتظر موعدًا.`,
};
const UNSURE: LocalizedText = {
  en: `I'm not sure which department fits what you describe. Please ask the reception desk. Adults usually start with Internal Medicine and children under 18 with Pediatrics. If it feels urgent, call ${EMERGENCY_NUMBER}.`,
  ar: `لست متأكدًا من القسم المناسب لما وصفته. من فضلك اسأل مكتب الاستقبال. يبدأ البالغون عادةً بقسم الباطنة والأطفال الأقل من 18 عامًا بقسم طب الأطفال. إذا شعرت أن الحالة طارئة اتصل بالرقم ${EMERGENCY_NUMBER}.`,
};
const NOT_SYMPTOMS: LocalizedText = {
  en: `Hi! I'm here to help you find the right department to book. Tell me what you're feeling, for example "a rash on my arm for a week" or "my child has a fever". For anything else, the reception desk will be happy to help. In an emergency, call ${EMERGENCY_NUMBER}.`,
  ar: `أهلًا! أنا هنا علشان أساعدك تلاقي القسم المناسب للحجز. احكيلي بتحس بإيه، مثلًا "طفح جلدي في دراعي من أسبوع" أو "ابني عنده سخونية". لأي حاجة تانية، مكتب الاستقبال هيساعدك بكل سرور. في الطوارئ اتصل بالرقم ${EMERGENCY_NUMBER}.`,
};
/** Under an `INFO` answer (hospital information or live data, not about symptoms). */
const INFO: LocalizedText = {
  en: `From the hospital's information and live services. To book, use the Book tab. In an emergency, call ${EMERGENCY_NUMBER}.`,
  ar: `من معلومات المستشفى وخدماتها المباشرة. للحجز استخدم تبويب الحجز. في الطوارئ اتصل بالرقم ${EMERGENCY_NUMBER}.`,
};
/** Shown with an `ASK` only when the assistant's own question didn't pass the guardrails. */
const ASK: LocalizedText = {
  en: `Could you tell me a bit more? For example where it is, since when, how bad it is, and whether it's for an adult or a child under 18.`,
  ar: `ممكن تحكيلي أكتر شوية؟ مثلًا فين بالظبط، ومن امتى، وقد إيه شديد، وهل هو لشخص بالغ ولا لطفل أقل من 18 سنة؟`,
};
const suggested = (name: LocalizedText): LocalizedText => ({
  en: `${name.en} is usually the right department for what you describe. This is not a diagnosis: the doctor will assess you. If your symptoms get worse, call ${EMERGENCY_NUMBER}.`,
  ar: `قسم ${name.ar} هو عادةً القسم المناسب لما وصفته. هذا ليس تشخيصًا، وسيقيّم الطبيب حالتك. إذا ساءت الأعراض اتصل بالرقم ${EMERGENCY_NUMBER}.`,
});

/**
 * The symptom checker (KAN-49): a short conversation that ends with which
 * department to book. The fixed urgent list runs here first on everything the
 * patient said, without the AI. Otherwise only the conversation and the bookable
 * clinical departments go to the AI service, which may ask up to MAX_QUESTIONS
 * follow-up questions. Its own words reach the patient only after its guardrails
 * (never a condition, medicine or treatment); urgent and off-topic answers are
 * fixed text. Nothing is stored or logged.
 */
@Injectable()
export class SymptomCheckerService {
  constructor(
    private readonly ai: AiClientService,
    private readonly appointments: AppointmentsService,
    private readonly assistant: HospitalAssistantService,
  ) {}

  async check(
    symptoms: string,
    history: ConversationTurn[] = [],
    now: Date = new Date(),
    caller?: Caller,
  ): Promise<SymptomCheckView> {
    const said = [
      ...history.filter((t) => t.role === 'patient').map((t) => t.text),
      symptoms,
    ];
    // Each message alone, and together: "my chest" + "it's a crushing pain".
    if (said.some((text) => isUrgent(text)) || isUrgent(said.join(' ')))
      return this.urgent();

    const departments = await this.appointments.listDepartments('CLINICAL');
    if (departments.length === 0) return this.unsure(null);
    const asked = history.filter((t) => t.role === 'assistant').length;
    const result = await this.ai.post(
      AI_PATH,
      {
        symptoms,
        history,
        departments: departments.map((d) => ({ id: d.id, name: d.name })),
        final: asked >= MAX_QUESTIONS,
      },
      isAiResult,
    );
    const reply = result.reply ?? null;
    if (result.outcome === 'URGENT') return this.urgent();
    if (result.outcome === 'NOT_SYMPTOMS') {
      // Not about symptoms: maybe a question about the hospital ("who is
      // available in Orthopedics now?"), answered from the knowledge base and
      // the live hospital-data tools. Patient-self tools are available only
      // when the controller supplies the authenticated caller.
      const info = await this.hospitalInformation(symptoms, now, caller);
      if (info) return info;
      return {
        outcome: 'NOT_SYMPTOMS',
        reply: null,
        message: NOT_SYMPTOMS,
        department: null,
        emergencyNumber: EMERGENCY_NUMBER,
      };
    }
    if (result.outcome === 'ASK' && asked < MAX_QUESTIONS)
      return {
        outcome: 'ASK',
        reply,
        message: ASK,
        department: null,
        emergencyNumber: EMERGENCY_NUMBER,
      };
    const department = departments.find((d) => d.id === result.departmentId);
    if (result.outcome === 'SUGGESTED' && department)
      return {
        outcome: 'SUGGESTED',
        reply,
        message: suggested(department.name),
        department,
        emergencyNumber: EMERGENCY_NUMBER,
      };
    return this.unsure(result.outcome === 'UNSURE' ? reply : null);
  }

  private async hospitalInformation(
    question: string,
    now: Date,
    caller?: Caller,
  ): Promise<SymptomCheckView | null> {
    try {
      const answer = await this.assistant.ask(
        question,
        'PATIENT',
        now,
        undefined,
        caller,
      );
      if (answer.status !== 'ANSWERED') return null;
      return {
        outcome: 'INFO',
        reply: answer.answer,
        message: INFO,
        department: null,
        emergencyNumber: EMERGENCY_NUMBER,
      };
    } catch {
      // The fixed "describe your symptoms" answer still helps.
      return null;
    }
  }

  private urgent(): SymptomCheckView {
    return {
      outcome: 'URGENT',
      reply: null,
      message: URGENT,
      department: null,
      emergencyNumber: EMERGENCY_NUMBER,
    };
  }

  private unsure(reply: string | null): SymptomCheckView {
    return {
      outcome: 'UNSURE',
      reply,
      message: UNSURE,
      department: null,
      emergencyNumber: EMERGENCY_NUMBER,
    };
  }
}
