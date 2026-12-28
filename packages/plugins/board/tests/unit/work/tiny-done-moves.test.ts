import { describe, expect, it } from 'bun:test';
import type { AgendaRound } from '@ferretry/core-asks/contract/v2';
import { type PrLink, PrLinkSchema, type Task, type TaskId } from '../../../contract/index.ts';
import { answeredCommit } from '../../../daemon/lib/work/not-committed.ts';
import { quickStart } from '../../../daemon/lib/work/quick-path.ts';
import { AGENT_ASK, boardTask, NOW } from '../../support/board.ts';
import { workTask, workWorld } from '../../support/work.ts';

/** What the untriaged tasks here are a part of: a triaged task at work. */
const PART = { of: 'F9' as TaskId, reads: false };

const HIM = { kind: 'owner' } as const;

/** F2: a tiny task its ferret works on. */
const tiny = (over: Partial<Task> = {}): Task => {
  const fresh = boardTask({ ask: AGENT_ASK, id: 'F2', assignee: 'child' });
  return { ...fresh, laneId: 'doing', work: quickStart(fresh, NOW, [], PART)?.work as Task['work'], ...over };
};
const openPr: PrLink = PrLinkSchema.parse({
  ...{ url: 'https://github.com/o/r/pull/2', number: 2, repo: 'o/r', state: 'open', draft: false },
  ...{ checks: 'passing', checksRevision: 'a'.repeat(40), mergedAt: null, mergeSha: null, releasedIn: null },
  polledAt: NOW,
});
const staged = (task: Task | undefined) =>
  (task?.history ?? []).flatMap(event => (event.type === 'staged' ? [[event.to, event.reason]] : []));

describe('a tiny task whose result he has', () => {
  it('should be built and done, and its history should not claim a word of the ferret', async () => {
    const { store, board } = workWorld([tiny()]);
    await board.resultTold('F2');
    expect(store.cards.get('F2')?.laneId).toBe('done');
    expect(staged(store.cards.get('F2'))).toEqual([
      ['built', 'the owner has the result'],
      ['done', 'the owner has the result'],
    ]);
  });
  it('should end just so while it waits for a slot', async () => {
    const task = tiny();
    const { store, board } = workWorld([{ ...task, work: { ...task.work, stage: 'stalled', resumeTo: 'work' } }]);
    await board.resultTold('F2');
    expect(staged(store.cards.get('F2')).map(([to]) => to)).toEqual(['built', 'done']);
    expect(store.cards.get('F2')?.work.resumeTo).toBeUndefined();
  });
  it('should wait for its open pull request, with the done kept on it', async () => {
    const task = tiny();
    const { store, board } = workWorld([{ ...task, links: { ...task.links, prs: [openPr] } }]);
    await board.resultTold('F2');
    expect(store.cards.get('F2')?.work).toMatchObject({ stage: 'work', doneSignalledAt: NOW });
  });
  it('should leave a larger task where it is', async () => {
    const { store, board } = workWorld([workTask({ kind: 'make', stage: 'work' }, { id: 'F2' })]);
    await board.resultTold('F2');
    expect(store.cards.get('F2')?.work.stage).toBe('work');
  });
});

describe('one word ends a tiny task', () => {
  it('should build it and finish it when it is staged done from work, once for a repeated request', async () => {
    const { store, work } = workWorld([tiny()]);
    await work.move('F2', { stage: 'done' }, HIM, 'r1');
    await work.move('F2', { stage: 'done' }, HIM, 'r1');
    expect(staged(store.cards.get('F2')).map(([to]) => to)).toEqual(['built', 'done']);
  });
  it('should still ask a larger task to be built first', async () => {
    const { store, work } = workWorld([workTask({ kind: 'make', stage: 'work' }, { id: 'F2' })]);
    const refused = await work.move('F2', { stage: 'done' }, HIM).then(
      () => undefined,
      (error: Error) => error,
    );
    expect(refused).toBeInstanceOf(Error);
    expect(store.cards.get('F2')?.work.stage).toBe('work');
  });
});

describe('what he pressed on the question of the commit', () => {
  const options = [
    { id: 'commit-it', label: 'Commit it' },
    { id: 'leave-it', label: 'Leave it' },
  ];
  const round = (choice?: string, action: object = { type: 'choice', options }) =>
    ({
      action,
      ...(choice === undefined ? {} : { reply: { answer: { type: 'choice', choice } } }),
    }) as unknown as AgendaRound;
  it('should be the commit, or that it is left', () => {
    expect(answeredCommit(round('commit-it'))).toEqual({ answered: 'commit' });
    expect(answeredCommit(round('leave-it'))).toEqual({ answered: 'left' });
  });
  it('should be nothing before he pressed, and on any other question', () => {
    expect(answeredCommit(round())).toEqual({});
    expect(answeredCommit(undefined)).toEqual({});
    expect(answeredCommit(round(undefined, { type: 'ack' }))).toEqual({});
    expect(answeredCommit(round('blue', { type: 'choice', options: [{ id: 'blue', label: 'Blue' }] }))).toEqual({});
  });
});
