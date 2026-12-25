/** A task that sleeps until a time or until something happens: what wakes it, who may put it to sleep, and where it stands meanwhile. */
import { describe, expect, test } from 'bun:test';
import {
  openNonCardBlocks,
  type SnoozeEnd,
  snoozeLine,
  snoozeTime,
  snoozeWhy,
  type Task,
  type TaskActionRequest,
  type TaskActor,
  waitsOnWorld,
  WorkBlockSchema,
  workLaneOfTask,
} from '../../../contract/index.ts';
import { buildSnoozeAction } from '../../../cli/lib/board-request.ts';
import { parseSnoozeTime } from '../../../cli/lib/snooze-time.ts';
import { BoardIndex } from '../../../daemon/lib/board/graph.ts';
import { applyAction } from '../../../daemon/lib/board/task-actions.ts';
import { judgeSnooze, type SnoozeFacts } from '../../../daemon/lib/work/snooze.ts';
import { requireOwnerSaid } from '../../../daemon/lib/work/snooze-service.ts';
import { AGENT_ASK, boardTask, ferretActor, MACHINE, NOW } from '../../support/board.ts';

const OWNER: TaskActor = { kind: 'owner' };
const LATER = '2026-11-02T17:00:00.000Z';
const TIME: SnoozeEnd = { kind: 'time', at: LATER };
const PR: SnoozeEnd = { kind: 'merged', repo: 'o/r', number: 41 };
const DONE: SnoozeEnd = { kind: 'done', task: 'F9' };
const NEXT: SnoozeEnd = { kind: 'release' };

const act = (task: Task, action: TaskActionRequest, actor: TaskActor = OWNER, others: readonly Task[] = []): Task => {
  const standing = actor.kind === 'owner' ? 'owner-human' : actor.kind === 'daemon' ? 'daemon' : 'owner';
  const made = applyAction(task, action, {
    now: NOW,
    actor,
    standing,
    index: new BoardIndex([task, ...others], MACHINE),
  });
  if (made.task === null) throw new Error('nothing was written');
  return made.task;
};
const snooze = (ends: SnoozeEnd[], more: { why?: string; asked?: string } = {}): TaskActionRequest => ({
  action: 'snooze',
  ends,
  why: 'waits for the new logo',
  ...more,
});
const facts = (over: Partial<SnoozeFacts> = {}): SnoozeFacts => ({
  now: NOW,
  pr: () => undefined,
  task: () => 'open',
  releases: () => undefined,
  ...over,
});
const judge = (ends: readonly SnoozeEnd[], over: Partial<SnoozeFacts> = {}) =>
  judgeSnooze({ since: NOW, ends: [...ends] }, facts(over));

describe('what wakes it', () => {
  test('a time: not a minute before, at the time, and long after it (a computer that was off)', () => {
    expect(judge([TIME], { now: '2026-11-02T16:59:00.000Z' }).kind).toBe('asleep');
    expect(judge([TIME], { now: LATER })).toEqual({ kind: 'woke', end: TIME, reason: 'its time has come' });
    expect(judge([TIME], { now: '2026-12-02T17:00:00.000Z' }).kind).toBe('woke');
  });

  test('a pull request: merged wakes, open and unread wait, closed without a merge can never come', () => {
    expect(judge([PR], { pr: () => 'merged' })).toMatchObject({ kind: 'woke', reason: 'pull request 41 is merged' });
    expect(judge([PR], { pr: () => 'open' }).kind).toBe('asleep');
    expect(judge([PR]).kind).toBe('asleep');
    expect(judge([PR], { pr: () => 'closed' })).toMatchObject({
      kind: 'never',
      reasons: ['pull request 41 was closed without a merge'],
    });
  });

  test('a task: done wakes, ended without being done can never come', () => {
    expect(judge([DONE], { task: () => 'done' })).toMatchObject({ kind: 'woke', reason: '&F9 is done' });
    expect(judge([DONE], { task: () => 'ended' })).toMatchObject({ kind: 'never' });
  });

  test('a release: the next one is published after the snooze; a named version counts from itself up', () => {
    const at = (version: string, publishedAt: string) => ({ releases: () => [{ version, publishedAt }] });
    expect(judge([NEXT], at('5.0.1', '2026-10-30T09:59:00.000Z')).kind).toBe('asleep');
    expect(judge([NEXT], at('5.0.2', '2026-10-30T10:01:00.000Z')).kind).toBe('woke');
    const named: SnoozeEnd = { kind: 'release', version: '5.1.0' };
    expect(judge([named], at('5.0.9', LATER)).kind).toBe('asleep');
    expect(judge([named], at('5.1.0', '2026-10-01T00:00:00.000Z')).kind).toBe('woke');
    expect(judge([named], at('5.2.0', LATER)).kind).toBe('woke');
  });

  test('of several the first that came wakes; a dead one is no trouble while another can still come', () => {
    expect(judge([PR, DONE], { pr: () => 'closed' })).toEqual({ kind: 'asleep', states: ['dead', 'waiting'] });
    expect(judge([PR, DONE], { pr: () => 'closed', task: () => 'done' }).kind).toBe('woke');
    expect(judge([PR, DONE], { pr: () => 'closed', task: () => 'ended' }).kind).toBe('never');
  });
});

describe('where it stands meanwhile', () => {
  test('in Parked with its stage unmoved, held back by one block, and back in its lane when it wakes', () => {
    const ready = boardTask({ laneId: 'ready' });
    const asleep = act(ready, snooze([TIME]));
    expect(asleep.laneId).toBe('parked');
    expect(asleep.work.stage).toBe('work');
    expect(waitsOnWorld(asleep)).toBe(true);
    expect(openNonCardBlocks(asleep).map(block => block.kind)).toEqual(['snoozed']);
    expect(WorkBlockSchema.safeParse(asleep.work).success).toBe(true);
    const woken = act(asleep, { action: 'wake', reason: 'pull request 41 is merged' }, { kind: 'daemon' });
    expect(woken.laneId).toBe('ready');
    expect(woken.work.snooze).toBeUndefined();
    expect(waitsOnWorld(woken)).toBe(false);
    expect(woken.history.at(-1)).toMatchObject({
      type: 'unblocked',
      kind: 'snoozed',
      reason: 'pull request 41 is merged',
    });
    expect(() => act(woken, { action: 'wake' })).toThrow('&F1 is not snoozed');
  });

  test('built work keeps its lane, and is not put to sleep', () => {
    const built = boardTask({ laneId: 'built' });
    expect(() => act(built, snooze([TIME]))).toThrow('is built already');
    const sleeping = act(boardTask({ laneId: 'ready' }), snooze([TIME])).work;
    expect(workLaneOfTask({ work: { ...sleeping, stage: 'built' }, assignee: null })).toBe('built');
    expect(() => act(boardTask({ laneId: 'done' }), snooze([TIME]))).toThrow('is finished');
  });

  test('a second snooze replaces the first', () => {
    const twice = act(act(boardTask(), snooze([TIME])), snooze([PR]));
    expect(twice.work.snooze?.ends).toEqual([PR]);
  });
});

describe('who may put it to sleep', () => {
  const nova = ferretActor('nova');
  const mine = boardTask({ ask: AGENT_ASK, askedBy: 'agent' });
  const owners = boardTask({ askedBy: 'person' });

  test('a ferret needs the owner’s words for a task the owner asked for; the owner needs none', () => {
    expect(() => act(owners, snooze([TIME]), nova)).toThrow('the owner asked for &F1');
    const asked = act(owners, snooze([TIME], { asked: 'it can wait' }), nova).work.snooze;
    expect(asked && snoozeWhy(asked)).toBe(
      'Snoozed by nova: waits for the new logo (you said: "it can wait")',
    );
    const own = act(owners, snooze([TIME], { why: 'Monday' })).work.snooze;
    expect(own && snoozeWhy(own)).toBe('You asked: Monday');
    expect(act(mine, snooze([TIME]), nova).work.snooze?.by).toEqual({ kind: 'ferret', ferret: 'nova', name: 'nova' });
  });

  test('the admin token is held to a ferret’s rules: it may be a ferret without its credential', () => {
    const token: TaskActor = { kind: 'owner', via: 'admin-token' };
    expect(() => act(owners, snooze([TIME]), token)).toThrow('the owner asked for &F1');
    expect(act(mine, snooze([TIME]), token).work.snooze?.by.kind).toBe('ferret');
  });

  test('longer than 14 days is the owner’s to say; an end that comes sooner makes it short', () => {
    const far: SnoozeEnd = { kind: 'time', at: '2026-11-20T10:00:00.000Z' };
    expect(() => act(mine, snooze([far]), nova)).toThrow('longer than 14 days');
    expect(act(mine, snooze([far], { asked: 'after the summer' }), nova).work.snooze?.ends).toEqual([far]);
    expect(act(mine, snooze([far, TIME]), nova).work.snooze?.ends).toHaveLength(2);
    expect(act(mine, snooze([far])).work.snooze?.ends).toEqual([far]);
  });

  test('the words must be the owner’s: found with the ferret or its lead, never guessed, never one word', async () => {
    const task = boardTask();
    const looked: string[] = [];
    const toLead = async (ferret: string, _task: unknown, quote: string) => {
      looked.push(ferret);
      return ferret === 'lead' && quote === 'it can wait';
    };
    await requireOwnerSaid(task, 'it can wait', ['nova', 'lead'], toLead);
    expect(looked).toEqual(['nova', 'lead']);
    const refusal = async (quote: string, said?: typeof toLead) =>
      await requireOwnerSaid(task, quote, ['nova', undefined], said).then(
        () => 'let through',
        (error: unknown) => (error as Error).message,
      );
    expect(await refusal('it can wait', toLead)).toContain('stands in no message the owner wrote');
    expect(await refusal('ok', async () => true)).toContain('at least two words');
    expect(await refusal('it can wait')).toContain('could not read the owner');
    expect(await refusal('it can wait', async () => await Promise.reject(new Error('off')))).toContain('could not read');
  });

  test('a time that has passed, itself and a task that does not exist are refused', () => {
    expect(() => act(mine, snooze([{ kind: 'time', at: NOW }]))).toThrow('has passed');
    expect(() => act(mine, snooze([{ kind: 'done', task: 'F1' }]))).toThrow('cannot wait for itself');
    expect(() => act(mine, snooze([DONE]))).toThrow('no task &F9');
    expect(act(mine, snooze([DONE]), OWNER, [boardTask({ id: 'F9' })]).work.snooze?.ends).toEqual([DONE]);
  });

  test('a version that could never be reached is refused, and a typed "v" is dropped', () => {
    const ends = (typed: string) => {
      const built = buildSnoozeAction({ untilRelease: typed, why: 'x' }, () => 0);
      return built.action === 'snooze' ? built.ends : [];
    };
    expect(ends('v5.1.0')).toEqual([{ kind: 'release', version: '5.1.0' }]);
    expect(ends('next')).toEqual([{ kind: 'release' }]);
    expect(() => ends('soon')).toThrow('a version like 5.1.0');
  });

  test('a block cannot pretend to be a snooze', () => {
    expect(() => act(mine, { action: 'block', kind: 'snoozed', reason: 'x' })).toThrow('fy task snooze');
  });
});

describe('the words', () => {
  test('one end is named, more are counted, and a time reads in the reader’s zone', () => {
    const zone = 'America/Los_Angeles';
    expect(snoozeTime('2026-12-28T17:00:00.000Z', zone)).toBe('Mon 28 Dec, 9:00 AM');
    expect(snoozeLine({ ends: [{ kind: 'time', at: '2026-12-28T17:00:00.000Z' }] }, zone)).toBe(
      'Waits until Mon 28 Dec, 9:00 AM',
    );
    expect(snoozeLine({ ends: [PR] })).toBe('Waits until pull request 41 is merged');
    expect(snoozeLine({ ends: [DONE, NEXT, PR] })).toBe('Waits until &F9 is done, or 2 more');
    expect(snoozeLine({ ends: [NEXT] })).toBe('Waits until the next release');
  });
});

describe('the time as it is typed', () => {
  // Thursday 24 December 2026, 4:30 PM, in whatever zone the tests run in.
  const now = new Date(2026, 11, 24, 16, 30).getTime();
  const read = (text: string): Date => new Date(parseSnoozeTime(text, now));

  test.each([
    ['Mon 9 AM', new Date(2026, 11, 28, 9)],
    ['Monday, 9:00', new Date(2026, 11, 28, 9)],
    ['Dec 28 9am', new Date(2026, 11, 28, 9)],
    ['tomorrow 9 AM', new Date(2026, 11, 25, 9)],
    ['17:00', new Date(2026, 11, 24, 17)],
    ['9 AM', new Date(2026, 11, 25, 9)],
    ['Thu 4 PM', new Date(2026, 11, 31, 16)],
    ['3 Jan 12 pm', new Date(2027, 0, 3, 12)],
    ['in 3h', new Date(2026, 11, 24, 19, 30)],
  ])('%s', (text, at) => {
    expect(read(text)).toEqual(at);
  });

  test.each(['20 Dec 9:00', 'today 9 AM'])('%s has passed', text => {
    expect(() => read(text)).toThrow('has passed');
  });

  test.each(['9', 'soon', '31 Feb 9:00', '25:00', '13 PM', ''])('"%s" is refused with the forms on offer', text => {
    expect(() => read(text)).toThrow('is not a time: use "Mon 9 AM"');
  });
});
