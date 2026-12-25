/** The question a snooze puts to the owner: raised once, closed when it is over, and answered by one write from the recorded answer. */
import { describe, expect, test } from 'bun:test';
import { AgendaCreateSchema, type ApplyingAnswer } from '@ferretry/core-asks/contract/v2';
import type { TaskActionRequest, TaskId, WorkSnooze } from '../../../contract/index.ts';
import { SnoozeAsks, type SnoozeAsksPorts } from '../../../daemon/adapters/snooze-asks.ts';
import { BoardError, BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { boardTask, NOW } from '../../support/board.ts';

const snooze: WorkSnooze = {
  since: NOW,
  by: { kind: 'ferret', ferret: 'nova', name: 'nova' },
  why: 'waits for the new logo',
  ends: [{ kind: 'merged', repo: 'o/r', number: 41 }],
};
const task = boardTask({
  title: 'A title that is a good deal longer than one line of a phone',
  work: { kind: 'make', stage: 'work', snooze },
});
const ENTRY = `snooze:F1:${NOW}`;
const REASONS = ['pull request 41 was closed without a merge'];

const answer = (choice: string | undefined, over: Record<string, unknown> = {}): ApplyingAnswer =>
  ({
    answerId: 'ans-1',
    by: 'host',
    answer: { effect: 'choose', ...(choice === undefined ? {} : { choice }) },
    ...over,
  }) as never;

const KEYS = new Map([
  ['A9', `board.${ENTRY}`],
  ['A4', 'board.spec:F1:v1'],
]);

const rig = (over: Partial<SnoozeAsksPorts> = {}) => {
  const raised: { input: unknown; key: string | undefined }[] = [];
  const closed: string[] = [];
  const acts: { request: TaskActionRequest; id: string }[] = [];
  const asks = new SnoozeAsks({
    asks: {
      raiseAgenda: async (input: unknown, meta: { raiseKey?: string }) => (
        raised.push({ input, key: meta.raiseKey }), 'A9'
      ),
      // As Asks answers: a row carries no key, only the full read does.
      find: async (query: { key?: string; keyPrefix?: string }) => ({
        rows: [...KEYS]
          .filter(([, key]) => key === query.key || (query.keyPrefix !== undefined && key.startsWith(query.keyPrefix)))
          .map(([id]) => ({ id })),
        next: null,
      }),
      show: async (id: string) => ({ id, raiseKey: KEYS.get(id) }),
      close: async (id: string) => void closed.push(id),
    } as never,
    standing: async () => ({ ferret: 'board', id: 'A7' }),
    get: async () => task,
    act: async (_id, request, id) => void acts.push({ request, id }),
    ...over,
  });
  return { asks, raised, closed, acts };
};

describe('raising it', () => {
  test('one valid agenda, keyed by the task and its snooze, with what happened and who put it off', async () => {
    const { asks, raised } = rig();
    expect(await asks.raise(task, snooze, REASONS)).toBe(true);
    expect(raised[0]?.key).toBe(`board.${ENTRY}`);
    const { agenda } = AgendaCreateSchema.parse(raised[0]?.input);
    expect(agenda.title.length).toBeLessThanOrEqual(50);
    expect(agenda.premise).toBe('It waited for pull request 41 to merge. Pull request 41 was closed without a merge.');
    expect(agenda.context).toContain(task.title);
    expect(agenda.rounds[0]).toMatchObject({
      action: { recommended: 'leave' },
      after: expect.stringMatching(/^No answer: it stays asleep, nothing is lost\./u),
    });
    expect(agenda.context).toContain('Snoozed by nova: waits for the new logo');
  });

  test('several waits are named together', async () => {
    const { asks, raised } = rig();
    const ends = [
      { kind: 'merged', repo: 'o/r', number: 41 },
      { kind: 'done', task: 'F9' },
    ] as WorkSnooze['ends'];
    await asks.raise(task, { ...snooze, ends }, [...REASONS, '&F9 ended without being done']);
    expect(AgendaCreateSchema.parse(raised[0]?.input).agenda.premise).toBe(
      'It waited for pull request 41 to merge or for &F9 to be done. Pull request 41 was closed without a merge. &F9 ended without being done.',
    );
  });

  test('with nowhere to ask it says so', async () => {
    expect(await rig({ standing: async () => undefined }).asks.raise(task, snooze, REASONS)).toBe(false);
  });

  test('a question that is over is closed; the open ones are found again after a restart', async () => {
    const { asks, closed } = rig();
    expect(await asks.open()).toEqual(new Map([['F1' as TaskId, NOW]]));
    await asks.settle('F1' as TaskId, NOW);
    expect(closed).toEqual(['A9']);
  });
});

describe('answering it', () => {
  test('before the answer is recorded nothing is written; recorded, it is one write named by the answer', async () => {
    const { asks, acts } = rig();
    expect(await asks.apply(ENTRY, answer('wake'), false)).toBe('applied');
    expect(acts).toEqual([]);
    expect(await asks.apply(ENTRY, answer('wake'), true)).toBe('applied');
    expect(await asks.apply(ENTRY, answer('drop'), true)).toBe('applied');
    expect(await asks.apply(ENTRY, answer('leave'), true)).toBe('applied');
    expect(acts.map(each => [each.request.action, each.id])).toEqual([
      ['wake', 'board.snooze-wake.ans-1'],
      ['drop', 'board.snooze-drop.ans-1'],
    ]);
  });

  test('only the owner answers, only with a choice it offers, and only while the task sleeps on that snooze', async () => {
    const { asks } = rig();
    expect(await asks.apply('spec:F1:v1', answer('wake'), false)).toBeUndefined();
    expect(await asks.apply(ENTRY, answer('wake', { by: 'ferret:nova' }), false)).toMatchObject({ kind: 'final' });
    expect(await asks.apply(ENTRY, answer('later'), false)).toMatchObject({ kind: 'final' });
    expect(await asks.apply(ENTRY, answer(undefined, { answer: { effect: 'dismiss' } }), false)).toBe('applied');
    expect(await rig({ get: async () => boardTask() }).asks.apply(ENTRY, answer('wake'), false)).toMatchObject({
      kind: 'gone',
    });
  });

  test('a board that cannot be written is tried again; a task that woke meanwhile is not', async () => {
    const failing = async (error: Error) =>
      await rig({ act: async () => await Promise.reject(error) }).asks.apply(ENTRY, answer('wake'), true);
    expect(await failing(new BoardUnavailableError('busy'))).toMatchObject({ kind: 'transient' });
    expect(await failing(new BoardError('invalid', '&F1 is not snoozed'))).toMatchObject({ kind: 'gone' });
    expect(await failing(new BoardError('forbidden', 'no'))).toMatchObject({ kind: 'final' });
  });
});
