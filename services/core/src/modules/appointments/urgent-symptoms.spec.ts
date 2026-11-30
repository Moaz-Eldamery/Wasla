import { describe, expect, it } from 'vitest';
import { isUrgent, normalizeArabic } from './urgent-symptoms.js';

describe('the fixed urgent-symptom list', () => {
  it.each([
    'I have crushing chest pain going down my left arm',
    "My father can't breathe properly",
    'Her face is drooping and her speech is slurred',
    'The cut is bleeding heavily and won’t stop',
    'He passed out in the kitchen',
    'My throat is swelling after eating peanuts',
    'I want to kill myself',
    'Pregnant and bleeding a lot',
    'عندي ألم في الصدر من ساعة',
    'مش قادر اتنفس',
    'وشّه مايل والكلام تقيل',
    'نزيف جامد مش بيقف',
    'أُغمي عليه فجأة',
    'زوري بيتقفل بعد الأكل',
    'عايزة أموت',
  ])('catches "%s"', (text) => {
    expect(isUrgent(text)).toBe(true);
  });

  it.each([
    'Itchy rash on my arms for two weeks',
    'My knee hurts when I climb stairs',
    'Blocked nose and sneezing every morning',
    'عندي حكة في جلدي من أسبوع',
    'ركبتي بتوجعني لما بطلع السلم',
    'My child has had a mild cough for three days',
  ])('leaves "%s" to the department suggestion', (text) => {
    expect(isUrgent(text)).toBe(false);
  });

  it('normalizes Arabic spelling variants', () => {
    expect(normalizeArabic('أزمةٌ قلبيّة إِغماء مستشفى')).toBe('ازمه قلبيه اغماء مستشفي');
  });
});
