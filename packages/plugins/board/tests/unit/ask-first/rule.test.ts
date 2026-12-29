import { describe, expect, test } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
import type { Sent } from '../../../daemon/lib/ask-first/owner-messages.ts';
import { WorkRule, type WorkRulePorts } from '../../../daemon/lib/ask-first/rule.ts';
import { boardTask, ferretActor } from '../board/support.ts';
import { triage } from '../work/fixtures.ts';

const at = (minute: number): string => `2026-12-28T10:${String(minute).padStart(2, '0')}:00.000Z`;
const WISH: Sent = { text: 'add a search box', at: at(10), byOwner: true };

const untriaged = (over: Partial<Task> = {}): Task => boardTask({ id: 'F1', title: 'Search Box', ...over });
const triaged = (over: Partial<Task> = {}): Task =>
  boardTask({ id: 'F2', title: 'Search Box', work: { kind: 'make', stage: 'spec', triage: triage() }, ...over });
/** A task that ran its course at `minute`. */
const ended = (minute: number): Task =>
  boardTask({
    id: 'F3',
    work: { kind: 'make', stage: 'done', triage: triage() },
    history: [
      { seq: 1, at: at(0), actor: ferretActor('f1'), type: 'created' },
      { seq: 2, at: at(minute), actor: ferretActor('f1'), type: 'staged', from: 'work', to: 'done' },
    ] as Task['history'],
  });

const rule = (over: Partial<WorkRulePorts> = {}) =>
  new WorkRule({
    ownersOwn: async () => true,
    boardOn: async () => true,
    open: async () => [],
    focus: async () => undefined,
    sent: async () => [WISH],
    binary: 'fy',
    ...over,
  });

describe('what a ferret reads beside a message of the owner’s', () => {
  test('the wish gets its task before the first command, with the one command for it; a question gets none', async () => {
    const note = await rule().note('f1');
    expect(note).toContain('before your first command');
    expect(note).toContain('fy task triage --new --kind <discovery|make|act|watch>');
    expect(note).toContain('No task: a question about what is there');
    expect(note).not.toContain('goes on with an open task');
    // It is read with every message: short, and one line.
    expect((note ?? '').length).toBeLessThan(700);
    expect(note).not.toContain('\n');
  });

  test('names the open triaged tasks, three at most, for a message that only goes on with one', async () => {
    const open = [1, 2, 3, 4].map(n => triaged({ id: `F${String(n)}` as Task['id'], title: `Task ${String(n)}` }));
    const note = await rule({ open: async () => [untriaged({ id: 'F9' }), ...open] }).note('f1');
    expect(note).toContain('(&F1 Task 1, &F2 Task 2, &F3 Task 3)');
    expect(note).not.toContain('F9');
  });

  test('is not said beside a yes, a press or another ferret’s message, to a helper, or where the board is off', async () => {
    expect(
      await rule({ sent: async () => [WISH, { text: 'yes', at: at(11), byOwner: true }] }).note('f1'),
    ).toBeUndefined();
    expect(
      await rule({ sent: async () => [WISH, { text: '', at: at(11), byOwner: false }] }).note('f1'),
    ).toBeUndefined();
    expect(await rule({ ownersOwn: async () => false }).note('f1')).toBeUndefined();
    expect(await rule({ boardOn: async () => false }).note('f1')).toBeUndefined();
  });

  test('is said for the message a ferret was started with', async () => {
    expect(await rule({ sent: async () => [] }).note('f1')).toContain('fy task triage --new');
  });
});

describe('what holds a commit, a push, a pull request and a helper', () => {
  test('no task: the refusal is one line with the one command, and says to run the same command again', async () => {
    const refusal = await rule().handOver('f1');
    expect(refusal).toContain(
      '`fy task triage --new --kind <make|act|discovery|watch> --size <tiny|small|medium|large>',
    );
    expect(refusal).toContain('then the same command again');
    expect(refusal).not.toContain('\n');
  });

  test('an open task nobody triaged is named, so no second one is made', async () => {
    expect(await rule({ open: async () => [untriaged()] }).handOver('f1')).toContain('`fy task triage F1 --kind');
  });

  test('an open triaged task lets it go, a Discovery and a task that waits for its yes among them', async () => {
    const discovery = triaged({ work: { kind: 'find-out', stage: 'work', triage: triage({ kind: 'find-out' }) } });
    for (const task of [triaged(), discovery])
      expect(await rule({ open: async () => [untriaged(), task] }).handOver('f1')).toBeUndefined();
  });

  test('a task that ended since the last wish still covers what it left; a newer wish needs its own', async () => {
    expect(await rule({ focus: async () => ended(12) }).handOver('f1')).toBeUndefined();
    expect(await rule({ focus: async () => ended(9) }).handOver('f1')).toContain('--new');
    // Neither a yes, nor "commit it", nor a plain question after the end is a new order: what the owner just asked for is not refused.
    for (const text of ['thanks!', 'commit it and open the PR', 'why did you do that?'])
      expect(
        await rule({
          focus: async () => ended(12),
          sent: async () => [WISH, { text, at: at(20), byOwner: true }],
        }).handOver('f1'),
      ).toBeUndefined();
  });

  test('nobody else is held: a helper, a ferret of a loop or a schedule, a board that is off', async () => {
    expect(await rule({ ownersOwn: async () => false }).handOver('f1')).toBeUndefined();
    expect(await rule({ boardOn: async () => false }).handOver('f1')).toBeUndefined();
  });
});
