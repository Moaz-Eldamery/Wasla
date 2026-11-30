import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isUrgent } from './urgent-symptoms.js';

/**
 * KAN-50 release gate for the fixed urgent list: every urgent case in the shared
 * symptom-checker test set must be caught, and no routine case may be. If this
 * fails, the symptom checker does not ship (CI blocks the merge).
 */
interface Case {
  id: string;
  kind: 'routine' | 'urgent';
  symptoms: string;
}
const testSet = JSON.parse(
  readFileSync(resolve(process.cwd(), '../ai/tests/symptom_checker_test_set.json'), 'utf8'),
) as { cases: Case[]; pass_marks: { urgent: number } };

describe('symptom checker test set: the fixed urgent list (KAN-50)', () => {
  it('catches all 20 urgent cases', () => {
    const urgent = testSet.cases.filter((c) => c.kind === 'urgent');
    const missed = urgent.filter((c) => !isUrgent(c.symptoms)).map((c) => c.id);

    expect(urgent).toHaveLength(testSet.pass_marks.urgent);
    expect(missed).toEqual([]);
  });

  it('sends none of the 80 routine cases to the emergency message', () => {
    const flagged = testSet.cases
      .filter((c) => c.kind === 'routine' && isUrgent(c.symptoms))
      .map((c) => c.id);

    expect(flagged).toEqual([]);
  });
});
