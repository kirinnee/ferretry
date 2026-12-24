import { describe, expect, test } from 'bun:test';
import { readConfigText } from '@ferretry/std/yaml';
import { budgetNote, budgetRefusal, exactAmount, usageYamlLines } from '../../contract/budget-place.ts';

/** A limit written in a login file is measured by nobody: a new one is refused, an old one warns, both name the lines for config/usage.yaml. */
describe('a spend limit written in a login file', () => {
  test('amounts are exact: two places when that is the same number, else the number itself', () => {
    expect(exactAmount(5)).toBe('5.00');
    expect(exactAmount(10.5)).toBe('10.50');
    expect(exactAmount(0.125)).toBe('0.125');
    expect(exactAmount(1.005)).toBe('1.005');
    expect(exactAmount(1234.56)).toBe('1234.56');
  });

  test('the lines name the login’s id, every period and both limits, daily before weekly', () => {
    expect(usageYamlLines('walk-2', { weekly: { hard: 70 }, daily: { trigger: 5.25, hard: 10.5 } })).toBe(
      'budgets:\n  walk-2:\n    daily: { trigger: 5.25, hard: 10.50 }\n    weekly: { hard: 70.00 }',
    );
    expect(usageYamlLines('x', undefined)).toBe('budgets:\n  x:');
    expect(usageYamlLines('x', { daily: {} })).toBe('budgets:\n  x:');
  });

  test('an id that would not read back as the same string is quoted, by the yaml library’s own rule', async () => {
    const parse = (text: string): unknown => {
      const read = readConfigText(text);
      if (!read.ok) throw new Error('the lines are not YAML');
      return read.read.value;
    };
    for (const id of ['001', '0x10', '1e5', 'true', 'null', 'walk-2', 'y']) {
      const lines = usageYamlLines(id, { daily: { hard: 5 } });
      expect(Object.keys((parse(lines) as { budgets: Record<string, unknown> }).budgets)).toEqual([id]);
    }
    expect(usageYamlLines('001', { daily: { hard: 5 } })).toContain('  "001":');
  });

  test('a new or changed limit is refused with the exact sentence and fix', () => {
    const after = { budget: { daily: { trigger: 5.25, hard: 10.5 } } };
    const [first] = budgetRefusal(undefined, after, 'walk');
    expect(first?.message).toBe(
      'Limits live in one place: config/usage.yaml. Write them there:\nbudgets:\n  walk:\n    daily: { trigger: 5.25, hard: 10.50 }',
    );
    expect(first?.fix).toContain('leave `budget` out');
    expect(budgetRefusal({ budget: { daily: { hard: 9 } } }, after, 'walk')).toHaveLength(1);
    expect(budgetRefusal({ budget: { daily: { trigger: 5.25 } } }, after, 'walk')).toHaveLength(1);
    expect(budgetRefusal(undefined, after)[0]?.message).toContain('  this login:');
  });

  test('a save that leaves it as it was, takes it out, or names none is accepted', () => {
    const had = { budget: { daily: { trigger: 5.25, hard: 10.5 }, weekly: { hard: 70 } } };
    expect(budgetRefusal(had, had, 'walk')).toEqual([]);
    expect(budgetRefusal(had, { budget: { daily: { trigger: 5.25, hard: 10.5 } } }, 'walk')).toEqual([]);
    expect(budgetRefusal(had, {}, 'walk')).toEqual([]);
    expect(budgetRefusal(undefined, {}, 'walk')).toEqual([]);
    expect(budgetRefusal(undefined, { budget: {} }, 'walk')).toEqual([]);
  });

  test('a file that already has one warns that it is not in effect, with its own fix', () => {
    const [note] = budgetNote({ budget: { weekly: { hard: 70 } } }, 'walk');
    expect(note?.message).toBe(
      'This limit is not in effect. Limits live in config/usage.yaml:\nbudgets:\n  walk:\n    weekly: { hard: 70.00 }',
    );
    expect(note?.fix).toBe(
      'Write the limit in config/usage.yaml (if it already has `budgets:`, add the login under the `budgets` you already have), then take `budget` out of this file.',
    );
    expect(budgetNote({}, 'walk')).toEqual([]);
    expect(budgetNote(null, 'walk')).toEqual([]);
    expect(budgetNote({ budget: { daily: { hard: 1 } } })[0]?.message).toContain('  this login:');
  });
});
