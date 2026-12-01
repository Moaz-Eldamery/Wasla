// Fake demo data for wasla_clinical (KAN-13): a whole made-up hospital with
// thousands of rows in every table the apps show, so every screen has
// something to test. Every name, number and result here is made up.
//
//   docker compose run --rm seed                     the usual way
//   docker compose run --rm seed --past-visits 30000 --patients 5000
//   MIGRATOR_DATABASE_URL=... pnpm db:seed           against any database
//
// What it builds: 12 clinical departments (morning and evening clinics), lab
// and radiology, ~40 doctors and the rest of the staff, patients and managed
// dependents, half a year of past visits (waits simulated), today's live queue,
// three weeks of future slots and bookings, lab and radiology tests in every
// state with PDF result files, AI and doctor result explanations, visit notes
// (some edited), follow-ups, referrals, service approvals, document templates
// and issued documents, repeat series, doctor absences with blocked slots,
// patient notifications and a month of audit log.
//
// Result files go to MinIO when MINIO_ENDPOINT, MINIO_ACCESS_KEY,
// MINIO_SECRET_KEY and MINIO_RESULTS_BUCKET are set (docker compose sets them);
// without them, tests stop before a result is uploaded.
//
// Runs as wasla_migrator (it writes to both schemas), in one transaction, and
// refuses to touch a database that already has data. To start over:
// docker compose down -v.
import { hash } from '@node-rs/argon2';
import * as Minio from 'minio';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import pg from 'pg';

// Demo clock (business.md): `./dev.sh --clock` passes DEMO_CLOCK_OFFSET_MS so
// the hospital is built around the chosen demo time (today's queue, free slots,
// past visits) instead of the real one. Unset: real time.
const DEMO_CLOCK_OFFSET_MS = Number(process.env.DEMO_CLOCK_OFFSET_MS?.trim() || 0);
if (!Number.isInteger(DEMO_CLOCK_OFFSET_MS))
  throw new Error('DEMO_CLOCK_OFFSET_MS must be a whole number of milliseconds');
/** The current time, moved by the demo clock when it is on. */
const clockNow = (): Date => new Date(Date.now() + DEMO_CLOCK_OFFSET_MS);

// ---------------------------------------------------------------- settings

const { values: args } = parseArgs({
  options: {
    'past-visits': { type: 'string', default: '15000' },
    patients: { type: 'string', default: '2000' },
    'past-days': { type: 'string', default: '180' },
    'future-days': { type: 'string', default: '21' },
  },
});
const PAST_VISITS = Number(args['past-visits']);
const PATIENTS = Number(args.patients);
const PAST_DAYS = Number(args['past-days']);
const FUTURE_WORKING_DAYS = Number(args['future-days']);

/** Shared by every demo account. Demo databases only. */
const DEMO_PASSWORD = 'demo-password';
/**
 * The fixed demo logins, one per staff role plus a patient. Listed in the
 * README. Staff log in to the website with a work email (`.test` is a reserved
 * domain, so these never reach a real inbox); the patient logs in to the app
 * with a phone number.
 */
const STAFF_EMAIL_DOMAIN = 'wasla.test';
const DEMO_LOGINS = [
  { role: 'admin', login: `admin@${STAFF_EMAIL_DOMAIN}` },
  { role: 'receptionist', login: `receptionist@${STAFF_EMAIL_DOMAIN}` },
  { role: 'doctor', login: `doctor@${STAFF_EMAIL_DOMAIN}` },
  { role: 'lab', login: `lab@${STAFF_EMAIL_DOMAIN}` },
  { role: 'radiology', login: `radiology@${STAFF_EMAIL_DOMAIN}` },
  { role: 'patient', login: '+201000000006' },
];
const SLOT_MINUTES = 15;
/** Cairo hours of the two clinic shifts. */
const SHIFTS = { morning: [9, 14], evening: [16, 21] } as const;
type Shift = keyof typeof SHIFTS;
/** Share of future slots that are already booked. */
const FUTURE_BOOKED_SHARE = 0.3;

// ---------------------------------------------------------------- randomness

/** mulberry32: a small seeded PRNG, so every run builds the same hospital. */
let state = 20261105;
function random(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
const between = (min: number, max: number): number => min + random() * (max - min);
const chance = (p: number): boolean => random() < p;
/** Roughly normal, from the average of three uniforms. */
const around = (mean: number, spread: number): number =>
  mean + ((random() + random() + random()) / 3 - 0.5) * 2 * spread;

// ---------------------------------------------------------------- Cairo time
// Times are stored in UTC, but the hospital works Cairo hours (with DST).

const cairoParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Africa/Cairo',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function cairoOffsetAt(instant: number): number {
  const p = Object.fromEntries(
    cairoParts.formatToParts(new Date(instant)).map((x) => [x.type, x.value]),
  );
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return wall - Math.floor(instant / 1000) * 1000;
}

/** A Cairo wall-clock time on a Cairo day, as a UTC instant. */
function cairoTime(day: string, hour: number, minute = 0): Date {
  const [y, m, d] = day.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d, hour, minute);
  return new Date(wall - cairoOffsetAt(wall - cairoOffsetAt(wall)));
}

function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

const cairoDayOf = (d: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(d);
const cairoToday = (): string => cairoDayOf(clockNow());

/** The hospital works Sunday to Thursday (Egypt's weekend is Friday and Saturday). */
const isWorkingDay = (day: string): boolean => new Date(`${day}T12:00:00Z`).getUTCDay() <= 4;

const minutes = (n: number): number => n * 60_000;
const hours = (n: number): number => n * 3_600_000;
function shiftTimes(shift: Shift): [number, number][] {
  const [start, end] = SHIFTS[shift];
  const times: [number, number][] = [];
  for (let h = start; h < end; h++) {
    for (let m = 0; m < 60; m += SLOT_MINUTES) times.push([h, m]);
  }
  return times;
}

// ---------------------------------------------------------------- the hospital

interface ClinicSeed {
  nameAr: string;
  nameEn: string;
  building: string;
  floor: string;
  directionsAr: string;
  directionsEn: string;
  doctors: number;
  shift: Shift;
}
interface DepartmentSeed {
  kind: 'CLINICAL' | 'LAB' | 'RADIOLOGY';
  nameAr: string;
  nameEn: string;
  /** Typical consultation length, minutes. */
  visitMinutes: number;
  clinics: ClinicSeed[];
}

const clinic = (
  nameEn: string, nameAr: string, building: string, floor: string,
  directionsEn: string, directionsAr: string, doctors: number, shift: Shift = 'morning',
): ClinicSeed => ({ nameEn, nameAr, building, floor, directionsEn, directionsAr, doctors, shift });

const DEPARTMENTS: DepartmentSeed[] = [
  { kind: 'CLINICAL', nameAr: 'الباطنة', nameEn: 'Internal Medicine', visitMinutes: 14, clinics: [
    clinic('Internal Medicine Clinic 1', 'عيادة الباطنة ١', 'A', '1', 'From the main entrance, left of the lift', 'من المدخل الرئيسي، يسار المصعد', 3),
    clinic('Internal Medicine Clinic 2', 'عيادة الباطنة ٢', 'A', '1', 'From the main entrance, end of the corridor on the left', 'من المدخل الرئيسي، آخر الممر يسارًا', 2, 'evening'),
  ] },
  { kind: 'CLINICAL', nameAr: 'طب الأطفال', nameEn: 'Pediatrics', visitMinutes: 12, clinics: [
    clinic('Pediatrics Clinic 1', 'عيادة الأطفال ١', 'A', '2', 'Second floor, right of the lift', 'الدور الثاني، يمين المصعد', 3),
    clinic('Pediatrics Clinic 2', 'عيادة الأطفال ٢', 'A', '2', 'Second floor, next to the waiting room', 'الدور الثاني، بجوار غرفة الانتظار', 2, 'evening'),
  ] },
  { kind: 'CLINICAL', nameAr: 'أمراض القلب', nameEn: 'Cardiology', visitMinutes: 18, clinics: [
    clinic('Cardiology Clinic', 'عيادة القلب', 'B', '1', 'Building B, first floor, first door on the right', 'المبنى ب، الدور الأول، أول باب يمينًا', 2),
    clinic('Cardiology Evening Clinic', 'عيادة القلب المسائية', 'B', '1', 'Building B, first floor, second door on the right', 'المبنى ب، الدور الأول، ثاني باب يمينًا', 1, 'evening'),
  ] },
  { kind: 'CLINICAL', nameAr: 'العظام', nameEn: 'Orthopedics', visitMinutes: 15, clinics: [
    clinic('Orthopedics Clinic', 'عيادة العظام', 'B', '2', 'Building B, second floor, opposite the lift', 'المبنى ب، الدور الثاني، مقابل المصعد', 3),
    clinic('Orthopedics Evening Clinic', 'عيادة العظام المسائية', 'B', '2', 'Building B, second floor, next to the X-ray waiting area', 'المبنى ب، الدور الثاني، بجوار انتظار الأشعة', 2, 'evening'),
  ] },
  { kind: 'CLINICAL', nameAr: 'الجلدية', nameEn: 'Dermatology', visitMinutes: 9, clinics: [
    clinic('Dermatology Clinic', 'عيادة الجلدية', 'B', '3', 'Building B, third floor, left of the lift', 'المبنى ب، الدور الثالث، يسار المصعد', 2),
    clinic('Dermatology Evening Clinic', 'عيادة الجلدية المسائية', 'B', '3', 'Building B, third floor, right of the lift', 'المبنى ب، الدور الثالث، يمين المصعد', 2, 'evening'),
  ] },
  { kind: 'CLINICAL', nameAr: 'الأنف والأذن والحنجرة', nameEn: 'Ear, Nose and Throat', visitMinutes: 11, clinics: [
    clinic('ENT Clinic', 'عيادة الأنف والأذن', 'C', '1', 'Building C, first floor, end of the corridor', 'المبنى ج، الدور الأول، آخر الممر', 2),
    clinic('ENT Evening Clinic', 'عيادة الأنف والأذن المسائية', 'C', '1', 'Building C, first floor, opposite the stairs', 'المبنى ج، الدور الأول، مقابل السلم', 1, 'evening'),
  ] },
  { kind: 'CLINICAL', nameAr: 'طب العيون', nameEn: 'Ophthalmology', visitMinutes: 10, clinics: [
    clinic('Eye Clinic', 'عيادة العيون', 'C', '2', 'Building C, second floor, left of the lift', 'المبنى ج، الدور الثاني، يسار المصعد', 2),
    clinic('Eye Evening Clinic', 'عيادة العيون المسائية', 'C', '2', 'Building C, second floor, right of the lift', 'المبنى ج، الدور الثاني، يمين المصعد', 1, 'evening'),
  ] },
  { kind: 'CLINICAL', nameAr: 'أمراض النساء والتوليد', nameEn: 'Obstetrics and Gynecology', visitMinutes: 16, clinics: [
    clinic('OB/GYN Clinic', 'عيادة النساء والتوليد', 'A', '3', 'Third floor, women’s health wing', 'الدور الثالث، جناح صحة المرأة', 2),
    clinic('OB/GYN Evening Clinic', 'عيادة النساء المسائية', 'A', '3', 'Third floor, end of the women’s health wing', 'الدور الثالث، آخر جناح صحة المرأة', 1, 'evening'),
  ] },
  { kind: 'CLINICAL', nameAr: 'المخ والأعصاب', nameEn: 'Neurology', visitMinutes: 20, clinics: [
    clinic('Neurology Clinic', 'عيادة المخ والأعصاب', 'D', '1', 'Building D, first floor, first door on the left', 'المبنى د، الدور الأول، أول باب يسارًا', 2),
  ] },
  { kind: 'CLINICAL', nameAr: 'الجهاز الهضمي', nameEn: 'Gastroenterology', visitMinutes: 15, clinics: [
    clinic('Gastroenterology Clinic', 'عيادة الجهاز الهضمي', 'D', '1', 'Building D, first floor, end of the corridor', 'المبنى د، الدور الأول، آخر الممر', 2, 'evening'),
  ] },
  { kind: 'CLINICAL', nameAr: 'المسالك البولية', nameEn: 'Urology', visitMinutes: 12, clinics: [
    clinic('Urology Clinic', 'عيادة المسالك البولية', 'D', '2', 'Building D, second floor, right of the lift', 'المبنى د، الدور الثاني، يمين المصعد', 2),
  ] },
  { kind: 'CLINICAL', nameAr: 'الأسنان', nameEn: 'Dental', visitMinutes: 20, clinics: [
    clinic('Dental Clinic', 'عيادة الأسنان', 'D', 'Ground', 'Building D, ground floor, next to the pharmacy entrance', 'المبنى د، الدور الأرضي، بجوار مدخل الصيدلية', 2),
    clinic('Dental Evening Clinic', 'عيادة الأسنان المسائية', 'D', 'Ground', 'Building D, ground floor, opposite the cafeteria', 'المبنى د، الدور الأرضي، مقابل الكافتيريا', 1, 'evening'),
  ] },
  { kind: 'LAB', nameAr: 'المعمل', nameEn: 'Laboratory', visitMinutes: 0, clinics: [
    clinic('Main Laboratory', 'المعمل الرئيسي', 'C', 'Ground', 'Building C, ground floor, next to the pharmacy', 'المبنى ج، الدور الأرضي، بجوار الصيدلية', 0),
  ] },
  { kind: 'RADIOLOGY', nameAr: 'الأشعة', nameEn: 'Radiology', visitMinutes: 0, clinics: [
    clinic('Radiology Unit', 'قسم الأشعة', 'C', 'Basement', 'Building C, basement, follow the blue signs', 'المبنى ج، الدور السفلي، اتبع العلامات الزرقاء', 0),
  ] },
];

// Made-up names: random combinations of common Egyptian first and family names.
const MALE: [string, string][] = [
  ['أحمد', 'Ahmed'], ['محمد', 'Mohamed'], ['مصطفى', 'Mostafa'], ['عمر', 'Omar'], ['يوسف', 'Youssef'],
  ['كريم', 'Karim'], ['خالد', 'Khaled'], ['حسن', 'Hassan'], ['طارق', 'Tarek'], ['ياسين', 'Yassin'],
  ['مازن', 'Mazen'], ['شريف', 'Sherif'], ['إسلام', 'Islam'], ['هشام', 'Hesham'], ['وليد', 'Walid'],
  ['عمرو', 'Amr'], ['أيمن', 'Ayman'], ['سامح', 'Sameh'], ['ماجد', 'Maged'], ['زياد', 'Ziad'],
];
const FEMALE: [string, string][] = [
  ['فاطمة', 'Fatma'], ['مريم', 'Mariam'], ['نور', 'Nour'], ['سارة', 'Sara'], ['هبة', 'Heba'],
  ['ياسمين', 'Yasmin'], ['منى', 'Mona'], ['رنا', 'Rana'], ['دينا', 'Dina'], ['سلمى', 'Salma'],
  ['ليلى', 'Laila'], ['جنى', 'Jana'], ['آية', 'Aya'], ['شيماء', 'Shaimaa'], ['رحاب', 'Rehab'],
  ['نهى', 'Noha'], ['إيمان', 'Eman'], ['مي', 'Mai'], ['هدى', 'Hoda'], ['ملك', 'Malak'],
];
const FAMILY: [string, string][] = [
  ['عبد الرحمن', 'Abdelrahman'], ['السيد', 'El-Sayed'], ['حسين', 'Hussein'], ['إبراهيم', 'Ibrahim'],
  ['علي', 'Ali'], ['محمود', 'Mahmoud'], ['عثمان', 'Osman'], ['فاروق', 'Farouk'], ['سليمان', 'Soliman'],
  ['النجار', 'El-Naggar'], ['الشريف', 'El-Sherif'], ['عبد الله', 'Abdallah'], ['رمضان', 'Ramadan'],
  ['زكي', 'Zaki'], ['المصري', 'El-Masry'], ['منصور', 'Mansour'], ['شاهين', 'Shaheen'], ['فؤاد', 'Fouad'],
  ['الجمال', 'El-Gammal'], ['عبد العزيز', 'Abdelaziz'],
];

/** "First Father Family", in Arabic or English script (half each). */
function fakeName(): string {
  const first = pick(random() < 0.5 ? MALE : FEMALE);
  const father = pick(MALE);
  const family = pick(FAMILY);
  const i = random() < 0.5 ? 0 : 1;
  return `${first[i]} ${father[i]} ${family[i]}`;
}
const doctorName = (): string => {
  const name = fakeName();
  return /[a-z]/i.test(name) ? `Dr. ${name}` : `د. ${name}`;
};
const phoneNumber = (prefix: string, n: number) => `+201${prefix}${String(n).padStart(8, '0')}`;

const NOTES: [string, string][] = [
  ['Follow-up of blood pressure. Readings stable on current dose.', 'Your blood pressure is stable. Keep taking your medicine as before.'],
  ['Seasonal allergy symptoms. Antihistamine prescribed for 2 weeks.', 'You have a seasonal allergy. Take the prescribed tablet daily for 2 weeks.'],
  ['Mild lower back strain. Advised rest and physiotherapy.', 'Your back pain is from a muscle strain. Rest and start physiotherapy.'],
  ['Routine check. No new complaints. Labs within normal range.', 'Your check-up went well. No changes needed.'],
  ['Skin rash, likely contact dermatitis. Topical cream prescribed.', 'Your rash is a skin reaction. Use the cream twice a day.'],
  ['Sore throat, viral. Symptomatic treatment advised.', 'You have a viral sore throat. Rest and drink warm fluids.'],
  ['Knee pain after sport. Mild sprain, no instability. Brace and rest.', 'Your knee is sprained. Wear the brace and rest it for two weeks.'],
  ['Type 2 diabetes review. HbA1c ordered. Diet counselling given.', 'We checked your diabetes. A blood test is ordered; follow the diet plan.'],
  ['Recurrent headaches, tension type. Sleep hygiene advised.', 'Your headaches are tension headaches. Try to sleep regular hours.'],
  ['Child with fever and cough for 2 days. Chest clear. Fluids and antipyretic.', 'Your child has a mild infection. Give plenty of fluids and the fever medicine.'],
  ['Blurred near vision. Refraction done, reading glasses advised.', 'You need reading glasses. Use them for close work.'],
  ['Epigastric pain, likely gastritis. Diet advice and short course of tablets.', 'Your stomach lining is irritated. Avoid spicy food and take the tablets.'],
  ['Dental caries lower molar. Filling done.', 'We filled the decayed tooth. Avoid chewing on it for a day.'],
  ['Antenatal visit 24 weeks. All normal. Next visit in 4 weeks.', 'Your pregnancy check-up was normal. Come back in 4 weeks.'],
];
const EDITED_NOTE = ' Edited after review of the results.';

interface TestSeed {
  name: string;
  kind: 'LAB' | 'RADIOLOGY';
  instructions: string | null;
  /** [measure, value, unit, printed reference range]; values stay in range. */
  rows: [string, string, string, string][];
  what: { en: string; ar: string };
}
const TESTS: TestSeed[] = [
  { name: 'Complete blood count (CBC)', kind: 'LAB', instructions: null,
    rows: [['Hemoglobin', '13.6', 'g/dL', '12.0 - 16.0'], ['White cells', '7.2', 'x10^3/uL', '4.0 - 11.0'], ['Platelets', '265', 'x10^3/uL', '150 - 400']],
    what: { en: 'A complete blood count measures the red cells, white cells and platelets in your blood.', ar: 'صورة الدم الكاملة تقيس كرات الدم الحمراء والبيضاء والصفائح الدموية.' } },
  { name: 'Lipid profile', kind: 'LAB', instructions: 'Fast for 10 hours before the test.',
    rows: [['Total cholesterol', '182', 'mg/dL', 'below 200'], ['LDL', '108', 'mg/dL', 'below 130'], ['HDL', '52', 'mg/dL', 'above 40'], ['Triglycerides', '121', 'mg/dL', 'below 150']],
    what: { en: 'A lipid profile measures the fats in your blood, such as cholesterol and triglycerides.', ar: 'تحليل الدهون يقيس الدهون في الدم مثل الكوليسترول والدهون الثلاثية.' } },
  { name: 'HbA1c', kind: 'LAB', instructions: null,
    rows: [['HbA1c', '5.4', '%', '4.0 - 5.6']],
    what: { en: 'HbA1c shows your average blood sugar over the last three months.', ar: 'تحليل السكر التراكمي يوضح متوسط السكر في الدم خلال آخر ثلاثة أشهر.' } },
  { name: 'Thyroid function (TSH)', kind: 'LAB', instructions: null,
    rows: [['TSH', '2.1', 'mIU/L', '0.4 - 4.0']],
    what: { en: 'TSH shows how well your thyroid gland is working.', ar: 'تحليل الغدة الدرقية يوضح مدى كفاءة عمل الغدة.' } },
  { name: 'Liver function tests', kind: 'LAB', instructions: null,
    rows: [['ALT', '24', 'U/L', '7 - 56'], ['AST', '21', 'U/L', '10 - 40'], ['Bilirubin', '0.7', 'mg/dL', '0.1 - 1.2']],
    what: { en: 'Liver function tests measure substances made or cleared by your liver.', ar: 'وظائف الكبد تقيس مواد يصنعها الكبد أو يتخلص منها.' } },
  { name: 'Kidney function tests', kind: 'LAB', instructions: null,
    rows: [['Creatinine', '0.9', 'mg/dL', '0.6 - 1.2'], ['Urea', '28', 'mg/dL', '15 - 45']],
    what: { en: 'Kidney function tests show how well your kidneys filter your blood.', ar: 'وظائف الكلى توضح مدى كفاءة الكلى في تنقية الدم.' } },
  { name: 'Urinalysis', kind: 'LAB', instructions: 'Bring a morning urine sample.',
    rows: [['pH', '6.0', '', '4.5 - 8.0'], ['Protein', 'Negative', '', 'Negative'], ['Glucose', 'Negative', '', 'Negative']],
    what: { en: 'A urinalysis checks your urine for signs of infection, sugar or protein.', ar: 'تحليل البول يفحص البول بحثًا عن علامات العدوى أو السكر أو البروتين.' } },
  { name: 'Vitamin D', kind: 'LAB', instructions: null,
    rows: [['25-OH Vitamin D', '34', 'ng/mL', '30 - 100']],
    what: { en: 'This test measures the vitamin D level in your blood.', ar: 'هذا التحليل يقيس مستوى فيتامين د في الدم.' } },
  { name: 'Chest X-ray', kind: 'RADIOLOGY', instructions: 'Remove jewellery and metal objects.',
    rows: [['Lungs', 'Clear', '', 'Clear'], ['Heart size', 'Normal', '', 'Normal']],
    what: { en: 'A chest X-ray is a picture of your lungs, heart and chest bones.', ar: 'أشعة الصدر صورة للرئتين والقلب وعظام الصدر.' } },
  { name: 'Knee X-ray', kind: 'RADIOLOGY', instructions: null,
    rows: [['Bones', 'No fracture seen', '', 'No fracture'], ['Joint space', 'Preserved', '', 'Preserved']],
    what: { en: 'A knee X-ray is a picture of the bones of your knee joint.', ar: 'أشعة الركبة صورة لعظام مفصل الركبة.' } },
  { name: 'Abdominal ultrasound', kind: 'RADIOLOGY', instructions: 'Fast for 6 hours and come with a full bladder.',
    rows: [['Liver', 'Normal size', '', 'Normal'], ['Gallbladder', 'No stones seen', '', 'No stones'], ['Kidneys', 'Normal', '', 'Normal']],
    what: { en: 'An abdominal ultrasound uses sound waves to look at the organs in your belly.', ar: 'السونار على البطن يستخدم الموجات الصوتية لفحص أعضاء البطن.' } },
  { name: 'Echocardiogram', kind: 'RADIOLOGY', instructions: null,
    rows: [['Ejection fraction', '62', '%', '55 - 70'], ['Valves', 'Normal', '', 'Normal']],
    what: { en: 'An echocardiogram is an ultrasound of your heart and how it pumps.', ar: 'إيكو القلب فحص بالموجات الصوتية للقلب وطريقة ضخه.' } },
];

const REFERRAL_REASONS = [
  'Persistent symptoms outside my specialty; please assess.',
  'Abnormal finding on examination needs specialist review.',
  'Second opinion requested by the patient.',
  'Needs specialist follow-up after today’s visit.',
];
const SERVICES = ['MRI scan', 'CT scan', 'Physiotherapy sessions (10)', 'Endoscopy', 'Specialized lab panel', 'Hearing test'];
const ABSENCE_REASONS = ['Annual leave', 'Medical conference', 'Training course', 'Personal leave'];
const BLOCK_REASONS = ['Doctor in surgery', 'Clinic maintenance', 'Staff meeting'];
const RELATIONSHIPS = ['Child', 'Son', 'Daughter', 'Mother', 'Father', 'Grandparent'];
const DOCUMENTS: { kind: string; title: string; body: string }[] = [
  { kind: 'PRESCRIPTION', title: 'Standard prescription', body: 'Take the prescribed medicine as directed. Return if symptoms persist.' },
  { kind: 'SICK_NOTE', title: 'Sick leave (3 days)', body: 'The patient was seen today and needs 3 days of rest from work or school.' },
  { kind: 'MEDICAL_REPORT', title: 'Visit report', body: 'The patient was examined today. Findings and plan are summarized in the visit notes.' },
];
const NOTIFY = {
  BOOKING_CONFIRMED: ['تم تأكيد الموعد', 'Appointment confirmed', 'تم حفظ موعدك. افتح زيارتي للاطلاع على التفاصيل.', 'Your appointment is saved. Open My Visit for the details.'],
  APPOINTMENT_CANCELLED: ['تم إلغاء الموعد', 'Appointment cancelled', 'تم إلغاء موعدك. يمكنك حجز موعد جديد.', 'Your appointment was cancelled. You can book a new appointment.'],
  RESULT_READY: ['نتيجتك جاهزة', 'Your result is ready', 'أتاح الطبيب نتيجتك. يمكنك الاطلاع عليها في النتائج.', 'Your doctor has released a result. You can read it in Results.'],
  APPOINTMENT_REMINDER: ['تذكير بالموعد', 'Appointment reminder', 'لديك موعد غداً. افتح زيارتي للاطلاع على التفاصيل.', 'You have an appointment tomorrow. Open My Visit for the details.'],
} as const;

/** A one-page PDF with text (so the AI explanation can read it). ASCII only. */
function resultPdf(lines: string[]): Buffer {
  const escape = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const content = ['BT', '/F1 11 Tf', '16 TL', '50 790 Td', ...lines.map((l) => `(${escape(l)}) Tj T*`), 'ET'].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

// ---------------------------------------------------------------- writing

type Row = Record<string, unknown>;

/** Multi-row INSERT in chunks (Postgres allows 65,535 parameters per query). */
async function insert(db: pg.PoolClient, table: string, rows: Row[]): Promise<void> {
  if (rows.length === 0) return;
  const columns = Object.keys(rows[0]);
  const perChunk = Math.floor(60_000 / columns.length);
  for (let start = 0; start < rows.length; start += perChunk) {
    const chunk = rows.slice(start, start + perChunk);
    const values: unknown[] = [];
    const tuples = chunk.map((row) => {
      const slots = columns.map((c) => {
        values.push(row[c]);
        return `$${values.length}`;
      });
      return `(${slots.join(', ')})`;
    });
    const cols = columns.map((c) => `"${c}"`).join(', ');
    await db.query(`INSERT INTO ${table} (${cols}) VALUES ${tuples.join(', ')}`, values);
  }
}

/** Every row gets the same columns, in the same order (missing ones are null). */
const uniform = (rows: Row[], columns: string[]): Row[] =>
  rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? null])));

/** MinIO for result files, when configured. */
function storage(): { client: Minio.Client; bucket: string } | null {
  const { MINIO_ENDPOINT, MINIO_ACCESS_KEY, MINIO_SECRET_KEY, MINIO_RESULTS_BUCKET } = process.env;
  if (!MINIO_ENDPOINT || !MINIO_ACCESS_KEY || !MINIO_SECRET_KEY || !MINIO_RESULTS_BUCKET) return null;
  const url = new URL(MINIO_ENDPOINT);
  const useSSL = url.protocol === 'https:';
  return {
    client: new Minio.Client({
      endPoint: url.hostname,
      port: Number(url.port || (useSSL ? 443 : 80)),
      useSSL,
      accessKey: MINIO_ACCESS_KEY,
      secretKey: MINIO_SECRET_KEY,
    }),
    bucket: MINIO_RESULTS_BUCKET,
  };
}

// ---------------------------------------------------------------- build

const url = process.env.MIGRATOR_DATABASE_URL;
if (!url) {
  console.error('MIGRATOR_DATABASE_URL is not set (connect as wasla_migrator).');
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: url });
const db = await pool.connect();
try {
  const { rows: existing } = await db.query(
    'SELECT (SELECT count(*) FROM auth.accounts) + (SELECT count(*) FROM core.departments) AS n',
  );
  if (Number(existing[0].n) > 0) {
    console.error(
      'This database already has accounts or departments; the demo data only goes into an empty one.\n' +
        'To start over: docker compose down -v, then docker compose up and run the seed again.',
    );
    process.exitCode = 1;
  } else {
    await db.query('BEGIN');
    const counts = await build(db);
    await db.query('COMMIT');
    // Fresh statistics, so the first queries on all these rows get good plans.
    await db.query('ANALYZE');
    console.log('Demo data loaded:', counts);
    console.log(`Demo logins (password "${DEMO_PASSWORD}"):`);
    for (const login of DEMO_LOGINS) console.log(`  ${login.role.padEnd(13)} ${login.login}`);
  }
} catch (error) {
  await db.query('ROLLBACK').catch(() => {});
  throw error;
} finally {
  db.release();
  await pool.end();
}

interface Doctor {
  id: string;
  clinicId: string;
  departmentId: string;
  visitMinutes: number;
  shift: Shift;
}
interface Visit {
  id: string;
  patientId: string;
  doctor: Doctor;
  startsAt: Date;
  completedAt: Date;
}

async function build(db: pg.PoolClient): Promise<Record<string, number>> {
  const now = clockNow();
  const today = cairoToday();
  const passwordHash = await hash(DEMO_PASSWORD);
  const files = storage();

  // ------------------------------------------------------------ people
  const accounts: Row[] = [];
  const staffClinics: Row[] = [];
  let staffNumber = 1;
  const account = (row: Row): string => {
    const id = randomUUID();
    accounts.push({ id, password_hash: passwordHash, created_at: new Date(now.getTime() - hours(between(24, 24 * 400))), ...row });
    return id;
  };
  const staff = (name: string, roles: string[], demoLogin?: string): string =>
    account({
      type: 'STAFF',
      name,
      roles,
      email: demoLogin
        ? `${demoLogin}@${STAFF_EMAIL_DOMAIN}`
        : `staff${String(staffNumber++).padStart(3, '0')}@${STAFF_EMAIL_DOMAIN}`,
    });

  const departments: Row[] = [];
  const clinics: Row[] = [];
  const doctors: Doctor[] = [];
  const clinicsByKind: Record<string, string[]> = { CLINICAL: [], LAB: [], RADIOLOGY: [] };
  const clinicalDepartmentIds: string[] = [];
  for (const d of DEPARTMENTS) {
    const departmentId = randomUUID();
    departments.push({ id: departmentId, kind: d.kind, name_ar: d.nameAr, name_en: d.nameEn });
    if (d.kind === 'CLINICAL') clinicalDepartmentIds.push(departmentId);
    for (const c of d.clinics) {
      const clinicId = randomUUID();
      clinicsByKind[d.kind].push(clinicId);
      clinics.push({
        id: clinicId, department_id: departmentId, name_ar: c.nameAr, name_en: c.nameEn,
        building: c.building, floor: c.floor, directions_ar: c.directionsAr, directions_en: c.directionsEn,
      });
      for (let i = 0; i < c.doctors; i++) {
        const isDemoDoctor = doctors.length === 0;
        const id = staff(isDemoDoctor ? 'Dr. Demo Doctor' : doctorName(), ['DOCTOR'], isDemoDoctor ? 'doctor' : undefined);
        doctors.push({ id, clinicId, departmentId, visitMinutes: d.visitMinutes, shift: c.shift });
        staffClinics.push({ staff_id: id, clinic_id: clinicId });
      }
    }
  }
  const departmentOf = new Map(clinics.map((c) => [c.id as string, c.department_id as string]));
  const doctorsIn = (departmentId: string) => doctors.filter((d) => d.departmentId === departmentId);

  // Admins, receptionists (one per clinical department, the demo one first),
  // lab technicians and radiographers.
  const [labClinic] = clinicsByKind.LAB;
  const [radiologyClinic] = clinicsByKind.RADIOLOGY;
  const admins = [staff('Demo Admin', ['ADMIN'], 'admin'), staff(fakeName(), ['ADMIN']), staff(fakeName(), ['ADMIN'])];
  const receptionistOf = new Map<string, string>();
  clinicalDepartmentIds.forEach((departmentId, i) => {
    const id = i === 0 ? staff('Demo Receptionist', ['RECEPTIONIST'], 'receptionist') : staff(fakeName(), ['RECEPTIONIST']);
    receptionistOf.set(departmentId, id);
    for (const c of clinics.filter((c) => c.department_id === departmentId)) staffClinics.push({ staff_id: id, clinic_id: c.id });
  });
  const labStaff = [staff('Demo Lab Technician', ['LAB'], 'lab'), staff(fakeName(), ['LAB']), staff(fakeName(), ['LAB'])];
  for (const id of labStaff) staffClinics.push({ staff_id: id, clinic_id: labClinic });
  const radiologyStaff = [staff('Demo Radiographer', ['LAB'], 'radiology'), staff(fakeName(), ['LAB'])];
  for (const id of radiologyStaff) staffClinics.push({ staff_id: id, clinic_id: radiologyClinic });
  const staffCount = accounts.length;

  // Patients (the demo one first), some with an emergency contact, a few
  // deactivated; and managed dependents (children, parents) of some of them.
  const patient = (name: string, phone: string, extra: Row = {}): string =>
    account({ type: 'PATIENT', name, phone, roles: [], phone_verified_at: now, ...extra });
  const demoPatient = patient('Demo Patient', '+201000000006', {
    emergency_contact_name: 'Demo Contact', emergency_contact_phone: '+201000000007',
  });
  const patients = [demoPatient];
  const inactive = new Set<string>();
  for (let i = 1; i <= PATIENTS - 1; i++) {
    const contact = chance(0.12) ? { emergency_contact_name: fakeName(), emergency_contact_phone: phoneNumber('5', i) } : {};
    const id = patient(fakeName(), phoneNumber('2', i), contact);
    patients.push(id);
    if (chance(0.01)) {
      inactive.add(id);
      accounts[accounts.length - 1].active = false;
    }
  }
  const dependents: Row[] = [];
  const dependentIds: string[] = [];
  const caregiverOf = new Map<string, string>();
  const addDependent = (caregiver: string, relationship: string) => {
    const id = account({ type: 'PATIENT', name: fakeName(), roles: [], managed_only: true });
    dependents.push({ id, caregiver_id: caregiver, relationship, created_at: now });
    dependentIds.push(id);
    caregiverOf.set(id, caregiver);
  };
  addDependent(demoPatient, 'Child');
  addDependent(demoPatient, 'Mother');
  for (const caregiver of patients.slice(1)) {
    if (inactive.has(caregiver) || !chance(0.07)) continue;
    addDependent(caregiver, pick(RELATIONSHIPS));
    if (chance(0.3)) addDependent(caregiver, pick(RELATIONSHIPS));
  }
  const activePatients = patients.slice(1).filter((p) => !inactive.has(p));
  /** Mostly independent patients, sometimes a managed dependent. */
  const somePatient = () => (chance(0.06) ? pick(dependentIds) : pick(activePatients));

  // ------------------------------------------------------------ absences
  // A few doctors away soon (their free slots are blocked), a few in the past.
  const absences: Row[] = [];
  const awayDays = new Map<string, Set<string>>(); // doctorId -> Cairo days
  const reasonOn = new Map<string, string>(); // `${doctor}|${day}` -> reason
  const absentDoctors = [...doctors.slice(1)].sort(() => random() - 0.5).slice(0, 7);
  absentDoctors.forEach((doctor, i) => {
    const from = i < 4 ? addDays(today, 1 + Math.floor(between(0, 12))) : addDays(today, -Math.floor(between(10, 60)));
    const to = addDays(from, Math.floor(between(0, 5)));
    const reason = pick(ABSENCE_REASONS);
    absences.push({
      id: randomUUID(), doctor_id: doctor.id, from_day: from, to_day: to, reason,
      recorded_by_id: receptionistOf.get(doctor.departmentId), created_at: new Date(now.getTime() - hours(between(24, 24 * 20))),
    });
    const days = awayDays.get(doctor.id) ?? new Set<string>();
    for (let day = from; day <= to; day = addDays(day, 1)) {
      days.add(day);
      reasonOn.set(`${doctor.id}|${day}`, reason);
    }
    awayDays.set(doctor.id, days);
  });
  const isAway = (doctor: Doctor, day: string) => awayDays.get(doctor.id)?.has(day) ?? false;

  // ------------------------------------------------------------ slots and visits
  const slots: Row[] = [];
  const appointments: Row[] = [];
  const notes: Row[] = [];
  const completed: Visit[] = [];
  const slot = (doctor: Doctor, startsAt: Date, status = 'OPEN', reason: string | null = null): Row => {
    const row = {
      id: randomUUID(), doctor_id: doctor.id, clinic_id: doctor.clinicId, starts_at: startsAt,
      ends_at: new Date(startsAt.getTime() + minutes(SLOT_MINUTES)), status, status_reason: reason,
    };
    slots.push(row);
    return row;
  };
  const note = (visit: Visit) => {
    const [clinical, summary] = pick(NOTES);
    notes.push({
      id: randomUUID(), appointment_id: visit.id, version: 1, clinical_notes: clinical,
      patient_summary: summary, author_id: visit.doctor.id, created_at: visit.completedAt,
    });
    if (chance(0.2)) {
      notes.push({
        id: randomUUID(), appointment_id: visit.id, version: 2, clinical_notes: clinical + EDITED_NOTE,
        patient_summary: summary, author_id: visit.doctor.id, created_at: new Date(visit.completedAt.getTime() + hours(between(2, 72))),
      });
    }
  };

  /**
   * One clinic session, simulated so waits are realistic: patients arrive
   * around their slot time and the doctor sees them in arrival order, so waits
   * grow when the doctor runs late. Only slots that ended before `until`.
   */
  const simulateSession = (doctor: Doctor, day: string, times: [number, number][], forcePatient?: () => string | undefined) => {
    const visits = times
      .map(([h, m]) => {
        const startsAt = cairoTime(day, h, m);
        return { startsAt, slotRow: slot(doctor, startsAt), arrival: startsAt.getTime() + minutes(around(-8, 15)) };
      })
      .sort((a, b) => a.arrival - b.arrival);
    let doctorFreeAt = cairoTime(day, SHIFTS[doctor.shift][0]).getTime();
    let count = 0;
    for (const v of visits) {
      const patientId = forcePatient?.() ?? somePatient();
      const bookedAt = new Date(v.startsAt.getTime() - minutes(between(60, 14 * 24 * 60)));
      const id = randomUUID();
      const roll = random();
      if (roll < 0.07) {
        appointments.push({
          id, patient_id: patientId, slot_id: v.slotRow.id, status: 'CANCELLED', booked_at: bookedAt,
          cancelled_at: new Date(bookedAt.getTime() + minutes(between(30, 600))), cancel_reason: chance(0.5) ? 'Cancelled by the patient' : null,
        });
      } else if (roll < 0.13) {
        // NO_SHOW comes from CHECKED_IN (business.md): checked in, gone when called.
        appointments.push({
          id, patient_id: patientId, slot_id: v.slotRow.id, status: 'NO_SHOW', booked_at: bookedAt,
          checked_in_at: new Date(v.arrival), no_show_reason: pick(['Did not answer when called', 'Left before being called']),
        });
      } else {
        // Today's sessions can't finish in the future: a late doctor's last visits are cut to now.
        const cap = now.getTime() - minutes(1);
        const startedAt = Math.min(Math.max(v.arrival + minutes(between(1, 4)), doctorFreeAt), cap - minutes(4));
        const completedAt = Math.min(startedAt + minutes(Math.max(4, around(doctor.visitMinutes, doctor.visitMinutes * 0.6))), cap);
        doctorFreeAt = completedAt + minutes(between(0.5, 2));
        appointments.push({
          id, patient_id: patientId, slot_id: v.slotRow.id, status: 'COMPLETED', booked_at: bookedAt,
          checked_in_at: new Date(v.arrival), started_at: new Date(startedAt), completed_at: new Date(completedAt),
        });
        const visit = { id, patientId, doctor, startsAt: v.startsAt, completedAt: new Date(completedAt) };
        completed.push(visit);
        note(visit);
      }
      count++;
    }
    return count;
  };

  // Past: whole clinic sessions on random doctor-days, never on a day the
  // doctor was away. The demo patient gets a few recent visits with the demo doctor.
  const pastDays: string[] = [];
  for (let n = 1; n <= PAST_DAYS; n++) {
    const day = addDays(today, -n);
    if (isWorkingDay(day)) pastDays.push(day);
  }
  let pastVisits = 0;
  const usedDoctorDays = new Set<string>();
  const doctorDays = doctors.length * pastDays.length;
  const demoDoctor = doctors[0];
  let demoVisitsLeft = 4;
  for (const day of pastDays.slice(0, 8)) {
    usedDoctorDays.add(`${demoDoctor.id}|${day}`);
    const times = shiftTimes(demoDoctor.shift).filter(() => chance(0.6));
    pastVisits += simulateSession(demoDoctor, day, times, () => {
      if (demoVisitsLeft <= 0 || !chance(0.5)) return undefined;
      demoVisitsLeft--;
      return demoPatient;
    });
  }
  while (pastVisits < PAST_VISITS && usedDoctorDays.size < doctorDays) {
    const doctor = pick(doctors);
    const day = pick(pastDays);
    const key = `${doctor.id}|${day}`;
    if (usedDoctorDays.has(key)) continue;
    usedDoctorDays.add(key);
    if (isAway(doctor, day)) continue;
    const all = shiftTimes(doctor.shift);
    const booked = Math.min(PAST_VISITS - pastVisits, Math.round(between(all.length * 0.5, all.length * 0.9)));
    const times = [...all].sort(() => random() - 0.5).slice(0, booked);
    pastVisits += simulateSession(doctor, day, times);
  }

  // Today: each doctor's session, live. Slots already over are simulated like
  // the past; the one running now is in consultation; patients due within the
  // hour have mostly checked in (some moved to the front); the rest are booked.
  let todayVisits = 0;
  if (isWorkingDay(today)) {
    for (const doctor of doctors) {
      if (isAway(doctor, today)) continue;
      const all = shiftTimes(doctor.shift);
      const over = all.filter(([h, m]) => cairoTime(today, h, m).getTime() + minutes(SLOT_MINUTES) <= now.getTime());
      todayVisits += simulateSession(doctor, today, over.filter(() => chance(0.8)));
      for (const [h, m] of all) {
        const startsAt = cairoTime(today, h, m);
        const endsAt = startsAt.getTime() + minutes(SLOT_MINUTES);
        if (endsAt <= now.getTime()) continue;
        const row = slot(doctor, startsAt);
        const running = startsAt <= now;
        if (!running && !chance(0.75)) continue;
        const bookedAt = new Date(now.getTime() - hours(between(2, 24 * 7)));
        const base = { id: randomUUID(), patient_id: somePatient(), slot_id: row.id, booked_at: bookedAt };
        if (running) {
          appointments.push({
            ...base, status: 'IN_CONSULTATION', checked_in_at: new Date(startsAt.getTime() - minutes(between(5, 20))),
            started_at: new Date(Math.min(now.getTime(), startsAt.getTime() + minutes(between(0, 5)))),
          });
        } else if (startsAt.getTime() - now.getTime() <= hours(1) && chance(0.7)) {
          const movedUp = chance(0.1);
          appointments.push({
            ...base, status: 'CHECKED_IN', checked_in_at: new Date(now.getTime() - minutes(between(1, 30))),
            moved_up_at: movedUp ? new Date(now.getTime() - minutes(between(0, 5))) : null,
            move_up_reason: movedUp ? pick(['Elderly patient', 'Pregnant patient', 'Severe pain']) : null,
          });
        } else {
          appointments.push({ ...base, status: 'BOOKED' });
        }
        todayVisits++;
      }
    }
  }

  // Future: every doctor, every working day; some slots booked, some blocked
  // (surgery, maintenance), and every free slot on a day the doctor is away
  // is blocked with the absence's reason (bookings in it wait to be moved).
  const freeFuture = new Map<string, Row[]>(); // doctorId -> free OPEN slots, by time
  let futureDays = 0;
  let upcoming = 0;
  for (let n = 1; futureDays < FUTURE_WORKING_DAYS; n++) {
    const day = addDays(today, n);
    if (!isWorkingDay(day)) continue;
    futureDays++;
    for (const doctor of doctors) {
      const away = isAway(doctor, day);
      for (const [h, m] of shiftTimes(doctor.shift)) {
        const startsAt = cairoTime(day, h, m);
        const book = chance(away ? 0.15 : FUTURE_BOOKED_SHARE * (1 - n / 60));
        if (book) {
          const row = slot(doctor, startsAt);
          const rescheduled = chance(0.03);
          appointments.push({
            id: randomUUID(), patient_id: somePatient(), slot_id: row.id, status: 'BOOKED',
            booked_at: new Date(now.getTime() - hours(between(1, 24 * 10))),
            rescheduled_at: rescheduled ? new Date(now.getTime() - hours(between(1, 48))) : null,
            reschedule_reason: rescheduled ? pick(ABSENCE_REASONS) : null,
          });
          upcoming++;
        } else if (away) {
          slot(doctor, startsAt, 'BLOCKED', reasonOn.get(`${doctor.id}|${day}`)!);
        } else if (chance(0.02)) {
          slot(doctor, startsAt, 'BLOCKED', pick(BLOCK_REASONS));
        } else if (chance(0.01)) {
          slot(doctor, startsAt, 'CANCELLED', 'Clinic closed');
        } else {
          const row = slot(doctor, startsAt);
          const list = freeFuture.get(doctor.id) ?? [];
          list.push(row);
          freeFuture.set(doctor.id, list);
        }
      }
    }
  }
  /** Takes the first free future slot of these doctors on or after `from`. */
  const takeSlot = (candidates: Doctor[], from: Date): { row: Row; doctor: Doctor } | null => {
    let best: { row: Row; doctor: Doctor; index: number } | null = null;
    for (const doctor of candidates) {
      const list = freeFuture.get(doctor.id) ?? [];
      const index = list.findIndex((r) => (r.starts_at as Date) >= from);
      if (index >= 0 && (!best || (list[index].starts_at as Date) < (best.row.starts_at as Date))) best = { row: list[index], doctor, index };
    }
    if (!best) return null;
    freeFuture.get(best.doctor.id)!.splice(best.index, 1);
    return { row: best.row, doctor: best.doctor };
  };
  const bookInto = (row: Row, patientId: string, extra: Row = {}): string => {
    const id = randomUUID();
    appointments.push({ id, patient_id: patientId, slot_id: row.id, status: 'BOOKED', booked_at: new Date(now.getTime() - hours(between(1, 72))), ...extra });
    upcoming++;
    return id;
  };

  // The demo patient: an upcoming visit with the demo doctor, and one for their child.
  const demoUpcoming = takeSlot([demoDoctor], new Date(now.getTime() + hours(20)));
  if (demoUpcoming) bookInto(demoUpcoming.row, demoPatient);
  const pediatrics = doctorsIn(clinicalDepartmentIds[1]);
  const childVisit = takeSlot(pediatrics, new Date(now.getTime() + hours(40)));
  if (childVisit) bookInto(childVisit.row, dependentIds[0]);

  // ------------------------------------------------------------ tests and results
  const testOrders: Row[] = [];
  const resultFiles: Row[] = [];
  const explanations: Row[] = [];
  const uploads: { key: string; body: Buffer }[] = [];
  const releasedTests: { id: string; patientId: string; appointmentId: string; releasedAt: Date }[] = [];
  const recentFirst = [...completed].sort((a, b) => b.completedAt.getTime() - a.completedAt.getTime());
  let fileNumber = 1;
  for (const visit of recentFirst) {
    const isDemo = visit.patientId === demoPatient;
    if (!isDemo && !chance(0.18)) continue;
    for (let t = 0; t < (chance(0.25) ? 2 : 1); t++) {
      const test = pick(TESTS);
      const id = randomUUID();
      const ageHours = (now.getTime() - visit.completedAt.getTime()) / hours(1);
      const orderedAt = new Date(visit.completedAt.getTime() - minutes(between(1, 6)));
      const startedAt = new Date(Math.min(now.getTime(), orderedAt.getTime() + minutes(between(20, 120))));
      let status: string;
      if (isDemo) status = 'RELEASED';
      else if (ageHours < 3) status = pick(['REQUESTED', 'REQUESTED', 'IN_PROGRESS']);
      else if (ageHours < 72) status = pick(['IN_PROGRESS', 'AWAITING_REVIEW', 'AWAITING_REVIEW', 'RELEASED']);
      else status = random() < 0.88 ? 'RELEASED' : random() < 0.7 ? 'AWAITING_REVIEW' : 'IN_PROGRESS';
      // Without file storage nothing can be uploaded, so nothing is past the lab.
      if (!files && (status === 'AWAITING_REVIEW' || status === 'RELEASED')) status = 'IN_PROGRESS';
      const uploadedAt = new Date(Math.min(now.getTime(), startedAt.getTime() + hours(between(1, 24))));
      const releasedAt = new Date(Math.min(now.getTime(), uploadedAt.getTime() + hours(between(1, 48))));
      const urgent = chance(0.05);
      testOrders.push({
        id, appointment_id: visit.id, clinic_id: test.kind === 'LAB' ? labClinic : radiologyClinic,
        test_name: test.name, instructions: test.instructions, status, ordered_by_id: visit.doctor.id, ordered_at: orderedAt,
        started_at: status === 'REQUESTED' ? null : startedAt,
        released_at: status === 'RELEASED' ? releasedAt : null,
        released_by_id: status === 'RELEASED' ? visit.doctor.id : null,
        urgent, urgent_reason: urgent ? 'Needed before the next visit' : null,
      });
      if (status !== 'AWAITING_REVIEW' && status !== 'RELEASED') continue;
      const key = `results/${randomUUID()}`;
      const fileNo = `W-${String(fileNumber++).padStart(6, '0')}`;
      const body = resultPdf([
        'Wasla Hospital - synthetic demo result (not a real patient)',
        `Patient file: ${fileNo}`,
        `Test: ${test.name}`,
        `Date: ${cairoDayOf(uploadedAt)}`,
        '',
        'Measure | Result | Unit | Reference range',
        ...test.rows.map(([measure, value, unit, range]) => `${measure} | ${value} | ${unit} | ${range}`),
      ]);
      uploads.push({ key, body });
      resultFiles.push({
        id: randomUUID(), test_order_id: id, storage_key: key, file_name: `${test.name.replace(/[^A-Za-z0-9]+/g, '-')}.pdf`,
        content_type: 'application/pdf', size_bytes: body.length,
        uploaded_by_id: pick(test.kind === 'LAB' ? labStaff : radiologyStaff), uploaded_at: uploadedAt,
      });
      const explanation = (version: number, explanationStatus: string, source: string, reviewed: boolean) => ({
        id: randomUUID(), test_order_id: id, version, status: explanationStatus, source,
        text_en: `${test.what.en} Your results are within the printed reference ranges. Your doctor will discuss them with you.`,
        text_ar: `${test.what.ar} نتائجك ضمن المعدلات المرجعية المطبوعة. سيناقشها طبيبك معك.`,
        flagged_numbers: '[]', created_by_id: visit.doctor.id, created_at: new Date(uploadedAt.getTime() + minutes(10)),
        reviewed_by_id: reviewed ? visit.doctor.id : null, reviewed_at: reviewed ? new Date(uploadedAt.getTime() + minutes(40)) : null,
      });
      if (status === 'RELEASED') {
        releasedTests.push({ id, patientId: visit.patientId, appointmentId: visit.id, releasedAt });
        if (isDemo || chance(0.4)) {
          if (chance(0.15)) explanations.push(explanation(1, 'REJECTED', 'AI', true), explanation(2, 'APPROVED', 'DOCTOR', true));
          else explanations.push(explanation(1, 'APPROVED', chance(0.7) ? 'AI' : 'DOCTOR', true));
        }
      } else if (chance(0.3)) {
        explanations.push(explanation(1, 'DRAFT', 'AI', false));
      }
    }
  }

  // ------------------------------------------------------------ follow-ups, referrals, approvals, documents, series
  const followUps: Row[] = [];
  const referrals: Row[] = [];
  const approvals: Row[] = [];
  const templates: Row[] = [];
  const issued: Row[] = [];
  const series: Row[] = [];
  const seriesAppointments: Row[] = [];

  for (const doctor of doctors) {
    for (const doc of DOCUMENTS) {
      if (doctor !== demoDoctor && !chance(0.7)) continue;
      templates.push({ id: randomUUID(), doctor_id: doctor.id, kind: doc.kind, title: doc.title, body: doc.body, created_at: new Date(now.getTime() - hours(between(24, 24 * 90))), updated_at: now });
    }
  }
  const templatesOf = (doctorId: string) => templates.filter((t) => t.doctor_id === doctorId);

  for (const visit of recentFirst) {
    const isDemo = visit.patientId === demoPatient;
    const visitDay = cairoDayOf(visit.startsAt);
    // Follow-ups: due in 2-8 weeks; when still ahead, some already booked.
    if (isDemo || chance(0.12)) {
      const dueOn = addDays(visitDay, 7 * Math.floor(between(2, 9)));
      let booked: string | null = null;
      if (!isDemo && dueOn > today && chance(0.35)) {
        const taken = takeSlot([visit.doctor], cairoTime(dueOn, 0));
        if (taken) booked = bookInto(taken.row, visit.patientId);
      }
      followUps.push({
        id: randomUUID(), appointment_id: visit.id, patient_id: visit.patientId, doctor_id: visit.doctor.id, due_on: dueOn,
        note: chance(0.6) ? pick(['Bring your latest results.', 'Review the response to treatment.', 'Check blood pressure again.']) : null,
        booked_appointment_id: booked, created_at: visit.completedAt, updated_at: visit.completedAt,
      });
    }
    // Referrals to another clinical department, in every state.
    if (isDemo || chance(0.05)) {
      const to = pick(clinicalDepartmentIds.filter((d) => d !== visit.doctor.departmentId));
      const roll = random();
      let bookedId: string | null = null;
      let cancelledAt: Date | null = null;
      if (!isDemo && roll < 0.3) {
        const taken = takeSlot(doctorsIn(to), new Date(now.getTime() + hours(2)));
        if (taken) bookedId = bookInto(taken.row, visit.patientId);
      } else if (!isDemo && roll < 0.4) {
        // The patient cancelled the visit booked for it (PATIENT_CANCELLED).
        const taken = takeSlot(doctorsIn(to), new Date(now.getTime() + hours(2)));
        if (taken) {
          bookedId = randomUUID();
          appointments.push({ id: bookedId, patient_id: visit.patientId, slot_id: taken.row.id, status: 'CANCELLED', booked_at: visit.completedAt, cancelled_at: new Date(now.getTime() - hours(between(1, 48))) });
        }
      } else if (!isDemo && roll < 0.5) {
        cancelledAt = new Date(visit.completedAt.getTime() + hours(between(1, 48)));
      }
      referrals.push({
        id: randomUUID(), appointment_id: visit.id, patient_id: visit.patientId, doctor_id: visit.doctor.id, department_id: to,
        reason: pick(REFERRAL_REASONS), booked_appointment_id: bookedId, cancelled_at: cancelledAt,
        created_at: visit.completedAt, updated_at: visit.completedAt,
      });
    }
    // Services that need the admin's approval.
    if (chance(0.03)) {
      const roll = random();
      const status = roll < 0.4 ? 'PENDING' : roll < 0.8 ? 'APPROVED' : 'REJECTED';
      const decidedAt = status === 'PENDING' ? null : new Date(visit.completedAt.getTime() + hours(between(2, 72)));
      approvals.push({
        id: randomUUID(), appointment_id: visit.id, doctor_id: visit.doctor.id, service: pick(SERVICES),
        reason: pick(['Needed to confirm the diagnosis.', 'Symptoms not improving on treatment.', 'Pre-operative assessment.']),
        status, decided_by_id: decidedAt ? pick(admins) : null, decided_at: decidedAt,
        decision_comment: status === 'REJECTED' ? 'Not covered; please discuss alternatives with the patient.' : status === 'APPROVED' && chance(0.5) ? 'Approved.' : null,
        created_at: visit.completedAt, updated_at: decidedAt ?? visit.completedAt,
      });
    }
    // Issued documents from the doctor's templates.
    if (isDemo || chance(0.08)) {
      const own = templatesOf(visit.doctor.id);
      if (own.length > 0) {
        const t = pick(own);
        issued.push({ id: randomUUID(), appointment_id: visit.id, kind: t.kind, title: t.title, body: t.body, template_id: t.id, issued_by_id: visit.doctor.id, issued_at: visit.completedAt });
      }
    }
  }

  // Repeat series from recent visits: weekly or fortnightly, some cancelled.
  for (const visit of recentFirst.filter((v) => !dependentIds.includes(v.patientId)).slice(0, 400)) {
    if (!chance(0.12)) continue;
    const everyWeeks = pick([1, 1, 2]);
    const visits = Math.floor(between(2, 5));
    const seriesId = randomUUID();
    const cancelled = chance(0.15);
    const createdAt = new Date(now.getTime() - hours(between(1, 72)));
    let booked = 0;
    for (let k = 1; k <= visits; k++) {
      const target = addDays(today, 7 * everyWeeks * k - 3);
      const taken = takeSlot([visit.doctor], cairoTime(target, 0));
      if (!taken) continue;
      seriesAppointments.push({
        id: randomUUID(), patient_id: visit.patientId, slot_id: taken.row.id, series_id: seriesId,
        status: cancelled ? 'CANCELLED' : 'BOOKED', booked_at: createdAt,
        cancelled_at: cancelled ? now : null, cancel_reason: cancelled ? 'Treatment plan changed' : null,
      });
      booked++;
    }
    if (booked === 0) continue;
    series.push({
      id: seriesId, source_appointment_id: visit.id, patient_id: visit.patientId, doctor_id: visit.doctor.id,
      clinic_id: visit.doctor.clinicId, every_weeks: everyWeeks, visits, created_by_id: receptionistOf.get(visit.doctor.departmentId),
      created_at: createdAt, cancelled_at: cancelled ? now : null, cancel_reason: cancelled ? 'Treatment plan changed' : null,
    });
  }

  // ------------------------------------------------------------ notifications
  const notifications: Row[] = [];
  const isIndependent = new Set(patients);
  const notify = (kind: keyof typeof NOTIFY, patientId: string, appointmentId: string, at: Date, extra: Row = {}) => {
    if (!isIndependent.has(patientId)) return; // managed profiles have no inbox
    const [titleAr, titleEn, bodyAr, bodyEn] = NOTIFY[kind];
    notifications.push({
      id: randomUUID(), patient_id: patientId, appointment_id: appointmentId, test_id: null, kind,
      title_ar: titleAr, title_en: titleEn, body_ar: bodyAr, body_en: bodyEn, dedupe_key: null,
      created_at: at, read_at: now.getTime() - at.getTime() > hours(48) && chance(0.7) ? new Date(at.getTime() + hours(between(1, 40))) : null,
      reminder_starts_at: null, ...extra,
    });
  };
  const slotStart = new Map(slots.map((s) => [s.id as string, s.starts_at as Date]));
  const tomorrow = addDays(today, 1);
  for (const a of [...appointments, ...seriesAppointments]) {
    const startsAt = slotStart.get(a.slot_id as string)!;
    if (a.status === 'BOOKED' && (chance(0.6) || a.patient_id === demoPatient)) notify('BOOKING_CONFIRMED', a.patient_id as string, a.id as string, a.booked_at as Date);
    if (a.status === 'BOOKED' && cairoDayOf(startsAt) === tomorrow && cairoTime(today, 9) <= now)
      notify('APPOINTMENT_REMINDER', a.patient_id as string, a.id as string, cairoTime(today, 9), {
        dedupe_key: `reminder:${a.id}:${startsAt.toISOString()}`, reminder_starts_at: startsAt,
      });
    if (a.status === 'CANCELLED' && a.cancelled_at && now.getTime() - (a.cancelled_at as Date).getTime() < hours(24 * 30))
      notify('APPOINTMENT_CANCELLED', a.patient_id as string, a.id as string, a.cancelled_at as Date);
  }
  for (const t of releasedTests) {
    if (now.getTime() - t.releasedAt.getTime() < hours(24 * 60) || t.patientId === demoPatient)
      notify('RESULT_READY', t.patientId, t.appointmentId, t.releasedAt, { test_id: t.id });
  }

  // ------------------------------------------------------------ audit log (last 30 days)
  const audit: Row[] = [];
  const since = now.getTime() - hours(24 * 30);
  const ip = () => `10.0.${Math.floor(between(0, 255))}.${Math.floor(between(1, 255))}`;
  const log = (at: Date | number, actorId: string | null, actorType: string | null, action: string, entityType: string | null, entityId: string | null, outcome = 'SUCCESS', details: Row | null = null) =>
    audit.push({ occurred_at: new Date(at), actor_id: actorId, actor_type: actorType, action, entity_type: entityType, entity_id: entityId, outcome, ip: ip(), details: details && JSON.stringify(details) });
  const appointmentById = new Map(appointments.map((a) => [a.id as string, a]));
  for (const visit of completed) {
    if (visit.completedAt.getTime() < since) continue;
    const a = appointmentById.get(visit.id)!;
    const receptionist = receptionistOf.get(visit.doctor.departmentId)!;
    log(a.booked_at as Date, visit.patientId, 'PATIENT', 'appointment.book', 'appointment', visit.id, 'SUCCESS', { slotId: a.slot_id });
    log(a.checked_in_at as Date, receptionist, 'STAFF', 'appointment.check_in', 'appointment', visit.id);
    log(a.started_at as Date, visit.doctor.id, 'STAFF', 'appointment.call_in', 'appointment', visit.id);
    if (chance(0.5)) log(a.started_at as Date, visit.doctor.id, 'STAFF', 'notes.read', 'appointment', visit.id);
    log(visit.completedAt, visit.doctor.id, 'STAFF', 'notes.save', 'appointment', visit.id);
    log(visit.completedAt, visit.doctor.id, 'STAFF', 'appointment.complete', 'appointment', visit.id);
  }
  for (const a of appointments) {
    if (a.status === 'NO_SHOW' && (a.checked_in_at as Date).getTime() > since)
      log((a.checked_in_at as Date).getTime() + minutes(30), receptionistOf.get(departmentOf.get(String(slots.find((s) => s.id === a.slot_id)?.clinic_id))!) ?? null, 'STAFF', 'appointment.no_show', 'appointment', a.id as string);
    if (a.status === 'CANCELLED' && a.cancelled_at && (a.cancelled_at as Date).getTime() > since)
      log(a.cancelled_at as Date, a.patient_id as string, 'PATIENT', 'appointment.cancel', 'appointment', a.id as string);
  }
  for (const t of testOrders) {
    if ((t.ordered_at as Date).getTime() < since) continue;
    log(t.ordered_at as Date, t.ordered_by_id as string, 'STAFF', 'test.order', 'test', t.id as string);
    if (t.started_at) log(t.started_at as Date, pick(t.clinic_id === labClinic ? labStaff : radiologyStaff), 'STAFF', 'test.start', 'test', t.id as string);
    if (t.released_at) log(t.released_at as Date, t.released_by_id as string, 'STAFF', 'result.release', 'test', t.id as string);
  }
  for (const f of resultFiles) if ((f.uploaded_at as Date).getTime() > since) log(f.uploaded_at as Date, f.uploaded_by_id as string, 'STAFF', 'result.upload', 'test', f.test_order_id as string);
  const staffIds = accounts.slice(0, staffCount).map((a) => a.id as string);
  for (let n = 0; n < 30; n++) {
    const day = addDays(today, -n);
    if (!isWorkingDay(day)) continue;
    for (const id of staffIds) {
      if (!chance(0.8)) continue;
      const at = cairoTime(day, Math.floor(between(8, 17)), Math.floor(between(0, 59)));
      if (at > now) continue;
      if (chance(0.04)) log(at.getTime() - minutes(1), null, null, 'auth.login', null, null, 'FAILED');
      log(at, id, 'STAFF', 'auth.login', 'account', id);
    }
  }
  for (let i = 0; i < 400; i++) {
    const p = pick(activePatients);
    log(now.getTime() - hours(between(0, 24 * 30)), p, 'PATIENT', pick(['auth.login', 'auth.login', 'auth.login', 'auth.logout']), 'account', p);
  }
  for (let i = 0; i < 40; i++) {
    log(now.getTime() - hours(between(0, 24 * 30)), pick(activePatients), 'PATIENT', 'access.forbidden', null, null, 'DENIED', { path: '/admin/statistics' });
  }
  audit.sort((a, b) => (a.occurred_at as Date).getTime() - (b.occurred_at as Date).getTime());

  // ------------------------------------------------------------ write
  const now_ = { updated_at: now };
  await insert(db, 'auth.accounts', uniform(accounts.map((a) => ({ ...now_, ...a })), [
    'id', 'type', 'name', 'phone', 'email', 'password_hash', 'roles', 'active', 'managed_only',
    'phone_verified_at', 'emergency_contact_name', 'emergency_contact_phone', 'created_at', 'updated_at',
  ]).map((a) => ({ ...a, active: a.active ?? true, managed_only: a.managed_only ?? false })));
  await insert(db, 'core.dependents', dependents);
  await insert(db, 'core.departments', departments);
  await insert(db, 'core.clinics', clinics);
  await insert(db, 'core.staff_clinics', staffClinics);
  await insert(db, 'core.slots', slots);
  const appointmentColumns = [
    'id', 'patient_id', 'slot_id', 'status', 'booked_at', 'checked_in_at', 'started_at', 'completed_at',
    'cancelled_at', 'cancel_reason', 'no_show_reason', 'moved_up_at', 'move_up_reason', 'rescheduled_at',
    'reschedule_reason', 'series_id', 'updated_at',
  ];
  await insert(db, 'core.appointments', uniform(appointments.map((a) => ({ ...a, updated_at: now })), appointmentColumns));
  await insert(db, 'core.appointment_series', uniform(series, [
    'id', 'source_appointment_id', 'patient_id', 'doctor_id', 'clinic_id', 'every_weeks', 'visits',
    'created_by_id', 'created_at', 'cancelled_at', 'cancel_reason',
  ]));
  await insert(db, 'core.appointments', uniform(seriesAppointments.map((a) => ({ ...a, updated_at: now })), appointmentColumns));
  await insert(db, 'core.visit_note_versions', notes);
  await insert(db, 'core.test_orders', testOrders);
  await insert(db, 'core.test_result_files', resultFiles);
  await insert(db, 'core.result_explanations', explanations);
  await insert(db, 'core.follow_up_requests', followUps);
  await insert(db, 'core.referrals', referrals);
  await insert(db, 'core.service_approvals', approvals);
  await insert(db, 'core.document_templates', templates);
  await insert(db, 'core.issued_documents', issued);
  await insert(db, 'core.doctor_absences', absences);
  await insert(db, 'core.notifications', notifications);
  await insert(db, 'core.audit_log', uniform(audit, ['occurred_at', 'actor_id', 'actor_type', 'action', 'entity_type', 'entity_id', 'outcome', 'ip', 'details']));

  // Result files last, inside the transaction: a failed upload rolls everything back.
  if (files) {
    for (let i = 0; i < uploads.length; i += 25) {
      await Promise.all(
        uploads.slice(i, i + 25).map((u) =>
          files.client.putObject(files.bucket, u.key, u.body, u.body.length, { 'Content-Type': 'application/pdf' }),
        ),
      );
    }
  } else {
    console.log('MinIO is not configured (MINIO_*): tests stop before a result is uploaded.');
  }

  const count = (status: string) => appointments.filter((a) => a.status === status).length;
  return {
    departments: departments.length,
    clinics: clinics.length,
    doctors: doctors.length,
    staff: staffCount,
    patients: patients.length,
    dependents: dependents.length,
    slots: slots.length,
    pastVisits,
    todayVisits,
    upcomingBookings: upcoming,
    waitingNow: count('CHECKED_IN'),
    inConsultationNow: count('IN_CONSULTATION'),
    visitNotes: notes.length,
    testOrders: testOrders.length,
    resultFiles: resultFiles.length,
    explanations: explanations.length,
    followUps: followUps.length,
    referrals: referrals.length,
    approvals: approvals.length,
    documentTemplates: templates.length,
    issuedDocuments: issued.length,
    series: series.length,
    absences: absences.length,
    notifications: notifications.length,
    auditEntries: audit.length,
  };
}
