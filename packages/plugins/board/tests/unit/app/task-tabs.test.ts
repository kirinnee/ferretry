import { describe, expect, it } from 'bun:test';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { taskFields } from '../../../app/lib/task-fields.ts';
import { firstTab, TASK_TABS } from '../../../app/lib/task-tabs.ts';
import { boardTask } from './board-support.ts';

const ALL = TASK_TABS.map(tab => tab.key);

describe('the tab a task opens on', () => {
  it('is the one that matters at its stage', () => {
    expect(
      ['discovery', 'spec', 'plans', 'work', 'built', 'proven', 'done'].map(stage => firstTab(stage, ALL)),
    ).toEqual(['design', 'spec', 'plans', 'plans', 'result', 'result', 'result']);
  });

  it('is where the work stands when the task has not got it, and at any other stage', () => {
    const plain = ['task', 'spec', 'history', 'fields'] as const;
    expect(firstTab('discovery', ['task', 'discovery'])).toBe('discovery');
    expect(firstTab('work', plain)).toBe('task');
    // At work a design is behind: it never comes before the spec made from it.
    expect(firstTab('work', ['task', 'design', 'spec'])).toBe('task');
    expect(firstTab('work', ['design', 'spec'])).toBe('spec');
    for (const stage of ['built', 'proven', 'done']) expect(firstTab(stage, ['design', 'spec'])).toBe('spec');
    expect(firstTab('plans', plain)).toBe('spec');
    expect(firstTab('done', plain)).toBe('task');
    expect(firstTab('triage', ALL)).toBe('task');
    expect(firstTab('parked', ALL)).toBe('task');
    expect(firstTab('work', [])).toBe('fields');
  });

  it('is the answer for a Discovery that ended, and what it comes from for a task whose spec is not written yet', () => {
    const ended = ['task', 'discovery', 'result', 'history', 'fields'] as const;
    for (const stage of ['built', 'proven', 'done']) {
      expect(firstTab(stage, ended, true)).toBe('discovery');
      expect(firstTab(stage, ['task', 'design', 'result'], true)).toBe('design');
      expect(firstTab(stage, ['task', 'result'], true)).toBe('result');
      expect(firstTab(stage, ended)).toBe('result');
    }
    expect(firstTab('work', ['task', 'discovery'], true)).toBe('task');
    expect(firstTab('spec', ['task', 'from-discovery'])).toBe('from-discovery');
    expect(firstTab('spec', ['task', 'spec', 'from-discovery'])).toBe('spec');
  });
});

describe('all the fields of a task', () => {
  const names = ferretNamer(new Map([['ferret-1', 'nova']]));
  const rows = (extra: Record<string, unknown> = {}): Record<string, string> =>
    Object.fromEntries(
      taskFields(boardTask('F3', { owner: 'ferret-1', ...extra }), names, () => 'Garden shed').map(row => [
        row.label,
        row.value,
      ]),
    );

  it('says of a helper’s task which one it is a part of, and that it was triaged there', () => {
    const work = (kind: string) => ({ work: { kind: 'make', stage: 'work', origin: { kind, of: 'F12' } } });
    expect(rows(work('part'))['Part of']).toBe('&F12, triaged there');
    expect(rows(work('discovery'))['Part of']).toBeUndefined();
  });

  it('says where the task is now, in the one line its card says', () => {
    expect(rows({ loopNow: 'Waits for the computer, 2 ahead of it' })).toMatchObject({
      Now: 'Waits for the computer, 2 ahead of it',
    });
    expect(rows()).not.toHaveProperty('Now');
  });

  it('says who, what and when in words, and leaves out what the task has not got', () => {
    const plain = rows();
    expect(plain).toMatchObject({
      Number: '&F3',
      Project: 'Garden shed',
      Type: 'Feature',
      Work: 'Make: changes something that stays',
      'Worked on by': 'Nova',
      'Answers for it': 'Nova',
    });
    for (const absent of [
      'Part of',
      'Priority',
      'Deadline',
      'Emergency',
      'Waits for',
      'Other waits',
      'Went back',
      'Files it touches',
    ])
      expect(plain[absent], absent).toBeUndefined();
  });

  it('says the rest when it is there', () => {
    expect(
      rows({
        work: { kind: 'find-out', stage: 'work', emergency: true, deadline: '2026-08-03T10:00:00.000Z' },
        askedBy: 'person',
        visibility: 'private',
        blocked: { on: 'external', reason: 'the paint shop', since: '2026-08-01T10:00:00.000Z' },
        files: ['a.ts', 'b.ts'],
      }),
    ).toMatchObject({
      Work: 'Discovery: answers a question',
      Emergency: 'yes',
      'Asked by': 'you',
      'On the board': 'hidden: a ferret’s own task',
      'Waits for': 'the paint shop',
      'Files it touches': 'a.ts, b.ts',
    });
  });
});
