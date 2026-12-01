import { Injectable } from '@nestjs/common';
import { AiClientService } from '../../shared/ai-client.service.js';
import type { LocalizedText } from '../../shared/clinic.views.js';
import type { DepartmentView } from './appointment.views.js';
import { AppointmentsService } from './appointments.service.js';
import { isUrgent } from './urgent-symptoms.js';

const AI_PATH = '/internal/patient/symptom-check';
const EMERGENCY_NUMBER = '123';

export type SymptomOutcome = 'URGENT' | 'SUGGESTED' | 'UNSURE' | 'NOT_SYMPTOMS';

/** The contract's `SymptomCheck`. */
export interface SymptomCheckView {
  outcome: SymptomOutcome;
  /** Fixed text in both languages; the app shows the one it's in. */
  message: LocalizedText;
  /** The bookable department, only when `SUGGESTED`. */
  department: DepartmentView | null;
  emergencyNumber: string;
}

interface AiResult {
  outcome: SymptomOutcome;
  departmentId?: string;
}

const isAiResult = (value: unknown): value is AiResult => {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Partial<AiResult>;
  return (
    ['URGENT', 'SUGGESTED', 'UNSURE', 'NOT_SYMPTOMS'].includes(
      result.outcome ?? '',
    ) &&
    (result.departmentId === undefined ||
      typeof result.departmentId === 'string')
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
  en: `I can only suggest which department to book from your symptoms. Tell me what you feel, for example "a rash on my arm for a week" or "my child has a fever". For anything else, please ask the reception desk. In an emergency, call ${EMERGENCY_NUMBER}.`,
  ar: `أستطيع فقط اقتراح القسم المناسب للحجز بناءً على أعراضك. صف ما تشعر به، مثلًا "طفح جلدي في ذراعي منذ أسبوع" أو "طفلي عنده سخونية". لأي شيء آخر من فضلك اسأل مكتب الاستقبال. في حالات الطوارئ اتصل بالرقم ${EMERGENCY_NUMBER}.`,
};
const suggested = (name: LocalizedText): LocalizedText => ({
  en: `${name.en} is usually the right department for what you describe. This is not a diagnosis: the doctor will assess you. If your symptoms get worse, call ${EMERGENCY_NUMBER}.`,
  ar: `قسم ${name.ar} هو عادةً القسم المناسب لما وصفته. هذا ليس تشخيصًا، وسيقيّم الطبيب حالتك. إذا ساءت الأعراض اتصل بالرقم ${EMERGENCY_NUMBER}.`,
});

/**
 * The symptom checker (KAN-49): which department to book. The fixed urgent list
 * runs here first, without the AI. Otherwise only the symptom text and the
 * bookable clinical departments go to the AI service, and the patient sees fixed
 * messages, never AI-written text. Nothing is stored or logged.
 */
@Injectable()
export class SymptomCheckerService {
  constructor(
    private readonly ai: AiClientService,
    private readonly appointments: AppointmentsService,
  ) {}

  async check(symptoms: string): Promise<SymptomCheckView> {
    if (isUrgent(symptoms)) return this.urgent();

    const departments = await this.appointments.listDepartments('CLINICAL');
    if (departments.length === 0) return this.unsure();
    const result = await this.ai.post(
      AI_PATH,
      {
        symptoms,
        departments: departments.map((d) => ({ id: d.id, name: d.name })),
      },
      isAiResult,
    );
    if (result.outcome === 'URGENT') return this.urgent();
    if (result.outcome === 'NOT_SYMPTOMS')
      return {
        outcome: 'NOT_SYMPTOMS',
        message: NOT_SYMPTOMS,
        department: null,
        emergencyNumber: EMERGENCY_NUMBER,
      };
    const department = departments.find((d) => d.id === result.departmentId);
    if (result.outcome === 'SUGGESTED' && department)
      return {
        outcome: 'SUGGESTED',
        message: suggested(department.name),
        department,
        emergencyNumber: EMERGENCY_NUMBER,
      };
    return this.unsure();
  }

  private urgent(): SymptomCheckView {
    return {
      outcome: 'URGENT',
      message: URGENT,
      department: null,
      emergencyNumber: EMERGENCY_NUMBER,
    };
  }

  private unsure(): SymptomCheckView {
    return {
      outcome: 'UNSURE',
      message: UNSURE,
      department: null,
      emergencyNumber: EMERGENCY_NUMBER,
    };
  }
}
