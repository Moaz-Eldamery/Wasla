/**
 * The fixed urgent-symptom list (KAN-49, business.md "Symptom checker").
 *
 * Checked in the core before anything is sent to the AI, so a patient describing
 * an emergency is told to get help now even when the AI service is down. English,
 * Modern Standard Arabic and Egyptian Arabic. Arabic text is normalized first
 * (no diacritics or tatweel; أ/إ/آ → ا, ة → ه, ى → ي), so the Arabic patterns
 * below are written in that normalized spelling.
 *
 * Synthetic prototype content: the KAN-50 doctor reviews it with the test cases.
 */

const ENGLISH: RegExp[] = [
  // Heart
  /\bchest (pain|tightness|pressure)\b|\bpain in (my|his|her|the) chest\b|\btight chest\b|\bheart attack\b/,
  // Breathing
  /\b(can'?t|cannot|can not|hard to|struggling to|trouble|difficulty|unable to) breath(e|ing)\b/,
  /\bshort(ness)? of breath\b|\bchoking\b|\bnot breathing\b|\bgasping\b/,
  // Stroke signs
  /\bstroke\b|\bface (is )?droop|\bdrooping face\b|\bslurred speech\b|\bslurring\b/,
  /\bnumb(ness)? on one side\b|\bone side of (my|his|her) (body|face)\b|\bsudden (weakness|numbness|confusion)\b/,
  // Bleeding
  /\b(severe|heavy|heavily|a lot of|uncontrolled|nonstop|non-stop) bleeding\b|\bbleeding (heavily|a lot|won'?t stop|that won'?t stop|non-?stop)\b|\bwon'?t stop bleeding\b/,
  /\b(vomiting|coughing|throwing up|spitting) (up )?blood\b/,
  // Consciousness
  /\bunconscious\b|\bpassed out\b|\bfaint(ed|ing)?\b|\bunresponsive\b|\bseizures?\b|\bconvulsions?\b|\bcollapsed\b/,
  // Severe allergy
  /\b(severe|serious) allergic reaction\b|\banaphyla/,
  /\b(throat|tongue|lips?|face) (is |are )?(swelling|swollen|closing)\b/,
  // Self-harm, poisoning
  /\bsuicid|\bkill (myself|himself|herself)\b|\bend my life\b|\bself[- ]harm\b|\boverdose\b|\bpoison(ed|ing)?\b/,
  // Burns, head injury, pregnancy bleeding
  /\b(severe|bad) burns?\b|\bbadly burn(ed|t)\b|\bhead injury\b|\bhit (my|his|her) head\b/,
  /\bpregnan.{0,40}\bbleed|\bbleed.{0,40}\bpregnan/,
];

const ARABIC: RegExp[] = [
  // القلب
  /(الم|وجع)( [^ ]+){0,2} في (ال)?صدر|صدري (بيوجعني|واجعني|بيتقل|مقبوض)|ضيق في (ال)?صدر|ازمه قلبيه|جلطه/,
  // التنفس
  /ضيق (في )?(ال)?(تنفس|نفس)|صعوبه (في )?(ال)?تنفس|مش (قادر|قادره|عارف|عارفه) (ا)?تنفس|نفسي (مقطوع|بيتقطع)|بتخنق|اختناق/,
  // علامات السكتة الدماغية
  /سكته دماغيه|(وشي|وشه|وشها|وجهي|وجهه|وجهها) (مايل|ماله|ميل)|ميل في (ال)?(وش|وجه)|تنميل في نص|(لساني|لسانه|لسانها) (تقيل|ثقيل)|الكلام (تقيل|ثقيل)|شلل/,
  // النزيف
  /نزيف (شديد|جامد|مش بيقف|لا يتوقف|كتير)|(بيرجع|برجع|بترجع|ترجيع|قيء|بتقيا|يتقيا) دم|(بيكح|بكح|بتكح|كحه|سعال) (فيه )?دم/,
  // فقدان الوعي
  /اغمي (عليه|عليا|عليها)|اغماء|فقد(ان)? (ال)?وعي|مش (بيفوق|بتفوق)|تشنجات|تشنج|صرع/,
  // الحساسية الشديدة
  /حساسيه شديده|(زوري|حلقي|زوره|حلقه) (مقفول|بيتقفل|بيقفل)|(لساني|لسانه|شفايفي|شفايفه|وشي|وشه) (وارم|ورم|منفوخ)/,
  // إيذاء النفس والتسمم
  /انتحار|انتحر|(اموت|اقتل) نفسي|عايز(ه)? اموت|جرعه زياده|تسمم|شرب(ت)? (كلور|جاز|مبيد)/,
  // الحروق وإصابات الرأس والحمل
  /حرق شديد|حروق شديده|اتحرق(ت)? جامد|(خبطه|اصابه|ضربه) (في|علي) (ال)?(دماغ|راس)/,
  /حامل.{0,30}نزيف|نزيف.{0,30}حامل/,
];

/** Arabic spelling normalized so one pattern matches its common variants. */
export function normalizeArabic(text: string): string {
  return text
    .replace(/[ً-ْٰـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

/** Whether the description matches the fixed urgent list. */
export function isUrgent(symptoms: string): boolean {
  const english = symptoms.toLowerCase().replace(/[’`]/g, "'");
  const arabic = normalizeArabic(symptoms);
  return ENGLISH.some((p) => p.test(english)) || ARABIC.some((p) => p.test(arabic));
}
