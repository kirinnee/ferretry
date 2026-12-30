/** `fy task merge`, and what `fy task show` says of it. */
import { describe, expect, test } from 'bun:test';
import type { TaskMergeResponse } from '../../../contract/index.ts';
import { joinedLines, leadsHere } from '../../../cli/lib/joined-lines.ts';
import { mergeTasks, type TaskMergeOptions } from '../../../cli/lib/task-merge.ts';
import { boardTask } from './fixtures.ts';

const run = async (from: readonly string[], options: TaskMergeOptions, left: readonly string[] = []) => {
  const calls: unknown[] = [];
  const out: string[] = [];
  const answer = {
    into: 'F2',
    tasks: from.length === 0 ? ['F8'] : ['F8', 'F9'].slice(0, from.length),
    left,
  } as TaskMergeResponse;
  const gateway = {
    join: async (into: string, request: unknown) => (calls.push(['join', into, request]), answer),
    undo: async (old: string, request: unknown) => (calls.push(['undo', old, request]), answer),
  };
  const failed = await mergeTasks(
    gateway,
    { success: (text: string) => void out.push(text) } as never,
    from,
    options,
  ).then(
    () => undefined,
    (error: unknown) => (error as Error).message,
  );
  return { calls, out: out.join('\n'), failed };
};

describe('fy task merge', () => {
  test('sends the tasks and the reason, and prints what did not go along and the way back', async () => {
    const said = await run(['&F8', 'F9'], { into: '&F2', why: ' one bed ' }, ['&F8 itself waited on &F1.']);
    expect(said.calls).toEqual([['join', 'F2', { from: ['F8', 'F9'], why: 'one bed' }]]);
    expect(said.out).toBe(
      '&F8, &F9 joined into &F2. For 30 days it can be taken back: fy task merge --undo F8 · fy task merge --undo F9\n- &F8 itself waited on &F1.',
    );
  });

  test('--undo takes one task, with a reason or without', async () => {
    const said = await run([], { undo: '&F8' });
    expect([said.calls, said.out]).toEqual([
      [['undo', 'F8', {}]],
      '&F8 stands by itself again. What came to &F2 after the join stays there.',
    ]);
    expect((await run([], { undo: 'F8', why: 'two things' })).calls).toEqual([['undo', 'F8', { why: 'two things' }]]);
  });

  test('--json prints the answer as it is', async () => {
    const answer = { into: 'F2', tasks: ['F8'], left: [] };
    expect(JSON.parse((await run(['F8'], { into: 'F2', why: 'x', json: true })).out)).toEqual(answer);
    expect(JSON.parse((await run([], { undo: 'F8', json: true })).out)).toEqual(answer);
  });

  test.each<[readonly string[], TaskMergeOptions, string]>([
    [[], { into: 'F2', why: 'x' }, 'name the tasks that go'],
    [['F8'], { why: 'x' }, '--into F2'],
    [['F8'], { into: 'F2' }, 'say why'],
    [['F8'], { into: 'F2', why: '  ' }, 'say why'],
    [['F8'], { undo: 'F8' }, '--undo takes one task'],
    [[], { undo: 'F8', into: 'F2' }, '--undo takes one task'],
    [['beans'], { into: 'F2', why: 'x' }, 'beans'],
  ])('%p %p is refused before anything is sent', async (from, options, words) => {
    const said = await run(from, options);
    expect(said.failed).toContain(words);
    expect(said.calls).toEqual([]);
  });
});

const JOIN = { by: 'wren', at: '2026-12-30T05:00:00.000Z', why: 'one bed', until: '2027-01-29T05:00:00.000Z' };

describe('fy task show', () => {
  test('says where a task went', () => {
    const task = {
      ...boardTask({ id: 'F8' }),
      joinedInto: { ...JOIN, id: 'F5', title: 'Estate', first: 'F2' },
    } as never;
    expect(joinedLines(task)).toEqual([
      {
        title: 'Joined into &F5 "Estate"',
        body: 'wren on Dec 29, 2026, 9:00 PM: one bed\nby way of &F2\nto take it back until Jan 28, 2027, 9:00 PM: fy task merge --undo F8',
      },
    ]);
    expect(
      joinedLines({ ...boardTask({ id: 'F8' }), joinedInto: { ...JOIN, id: 'F2', title: 'Garden' } } as never)[0]?.body,
    ).not.toContain('by way of');
    expect(leadsHere(task, boardTask({ id: 'F5' }))).toBe(
      '&F8 was joined into &F5. &F8 itself: fy task show F8 --itself',
    );
  });

  test('says what came to a task, with its words and what had ended', () => {
    const from = {
      ...JOIN,
      id: 'F8',
      title: 'Bean bed',
      brief: 'By the fence.',
      ask: { text: 'Dig a bed.', source: 'chat, Monday' },
    };
    const url = 'https://github.com/example/garden/pull/1';
    const [full, bare] = joinedLines({
      ...boardTask({ id: 'F2' }),
      joinedFrom: [
        { ...from, branch: 'feat/beans', ended: [{ url, number: 1, state: 'merged' }] },
        { ...from, brief: '', ended: [] },
      ],
    } as never);
    expect(full?.title).toBe('From &F8 "Bean bed"');
    for (const line of [
      'Dig a bed.',
      '— chat, Monday',
      'brief:\nBy the fence.',
      'branch  feat/beans',
      `pr      ${url}  (merged before the join)`,
      'fy task show F8 --itself',
    ])
      expect(full?.body).toContain(line);
    expect(bare?.body).not.toContain('brief:');
    expect(joinedLines(boardTask({ id: 'F2' }))).toEqual([]);
  });
});
