import { describe, expect, test } from 'bun:test';
import { longerChoices, longerOf, targetWords, TOOL_LONGER_GROUP } from '../../contract/tool-acts/choices.ts';

const AT = 1_800_000_000_000;
const MIDNIGHT = AT + 5 * 3_600_000;

describe('the buttons of the question', () => {
  test('a change gets every whom and every how, each label the whole sentence, and each pair of words once', () => {
    const choices = longerChoices('kubectl', 'change', 'https://prod.example:6443/garden');
    expect(choices).toHaveLength(12);
    expect(choices?.[0]).toMatchObject({
      label: 'Allow kubectl changes on garden (prod.example:6443) for 3 times, this ferret',
      group: TOOL_LONGER_GROUP,
      pick: ['this ferret', '3 times'],
    });
    const picks = choices?.map(each => each.pick.join('|')) ?? [];
    expect(new Set(picks).size).toBe(picks.length);
    expect(new Set(choices?.map(each => each.label)).size).toBe(12);
    for (const each of choices ?? []) expect(each.label.length).toBeLessThanOrEqual(120);
  });

  test('keys, deletes and an unknown word have no long buttons at all', () => {
    for (const kind of ['keys', 'delete', 'unknown'] as const)
      expect(longerChoices('kubectl', kind, 'c/x')).toBeUndefined();
    expect(longerChoices('kubectl', 'look', 'c/x')?.[0]?.label).toContain('looks');
  });

  test('a press means a count or a time from the press; today ends at the computer’s midnight', () => {
    const choices = longerChoices('kubectl', 'change', 'c/x') ?? [];
    const press = (label: string) => longerOf(label, choices, AT, () => MIDNIGHT);
    const find = (words: string, whom: string) =>
      choices.find(each => each.pick[1] === words && each.pick[0] === whom)?.label ?? '';
    expect(press(find('10 times', 'this project'))).toEqual({ whom: 'project', longer: { times: 10 } });
    expect(press(find('1 hour', 'this ferret'))).toEqual({ whom: 'ferret', longer: { until: AT + 3_600_000 } });
    expect(press(find('15 minutes', 'this ferret'))).toEqual({ whom: 'ferret', longer: { until: AT + 900_000 } });
    expect(press(find('today, until midnight', 'this project'))).toEqual({
      whom: 'project',
      longer: { until: MIDNIGHT },
    });
    expect(press('Allow once')).toBeUndefined();
    expect(press('Allow kubectl changes on somewhere else for 3 times, this ferret')).toBeUndefined();
  });

  test('a target is said in few words and never too long for a button', () => {
    expect(targetWords('https://prod.example:6443/garden')).toBe('garden (prod.example:6443)');
    expect(targetWords('https://prod.example:6443/(cluster-wide)')).toBe('the whole cluster (prod.example:6443)');
    const long = targetWords(`https://prod-${'a'.repeat(80)}-eu.example:6443/garden`);
    expect(long.length).toBeLessThanOrEqual(44);
    expect(long).toContain('eu.example:6443)');
  });
});
