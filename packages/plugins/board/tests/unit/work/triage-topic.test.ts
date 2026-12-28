import { describe, expect, test } from 'bun:test';
import type { BoardCaller } from '../../../daemon/lib/board/authority.ts';
import { putOnTopicAt } from '../../../daemon/lib/work/threads.ts';
import { TOPIC, workTask, workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const lead: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const WATCH = triage({ kind: 'watch', size: 'small' });
/** The ferret's open asks: the topic `A7`, an item on it, and one somebody else raised. */
const ASKS: Readonly<Record<string, object>> = {
  A7: { raisedBy: 'ferret', raisedByFerret: 'lead', gate: false, notice: false, card: null, topic: true },
  A8: { raisedBy: 'ferret', raisedByFerret: 'lead', gate: false, notice: false, card: null, topicId: 'A7' },
  A9: { raisedBy: 'ferret', raisedByFerret: 'f7', gate: false, notice: false, card: null, topic: true },
  A10: { raisedBy: 'owner', gate: false, notice: false, card: null, topic: true },
};
const world = (work = {}, over = {}, options = {}) =>
  workWorld([workTask({ stage: 'triage', ...work }, { id: 'F1' as never, owner: 'lead', ...over })], {
    threads: { open: async (_ferret, id) => ASKS[id] as never, link: async () => ({ ok: true }) },
    ...options,
  });
const triaged = (its: ReturnType<typeof world>, topic: string, caller: BoardCaller = lead) =>
  its.work.triage('F1' as never, { triage: WATCH, topic }, caller);

describe('the topic of a task, given with its triage', () => {
  test('it stands on that topic from the same write on, and its story says so', async () => {
    const its = world();
    await triaged(its, 'A7');
    const task = its.store.cards.get('F1' as never);
    expect(task?.work.topic).toEqual(TOPIC);
    expect(task?.history.slice(-2).map(event => (event.type === 'note' ? event.text : event.type))).toEqual([
      'triaged',
      'put on the topic #T7 at its triage',
    ]);
    expect(putOnTopicAt(task as never)).toBe(task?.history.at(-1)?.at as string);
    // The same topic once more is nothing new.
    await triaged(its, 'A7');
    expect(its.store.cards.get('F1' as never)?.history.filter(event => event.type === 'note')).toHaveLength(1);
  });

  test.each([
    ['A1', 'one that is not there, or closed', '#T1 is not an open topic you raised'],
    ['A9', 'one of another ferret', '#T9 is not an open topic you raised'],
    ['A10', 'one of the owner', '#T10 is not an open topic you raised'],
    ['A8', 'an item that is no topic', '^A8 is no topic'],
  ])('%s, %s: refused, nothing is written, and the same triage goes without it', async (topic, _which, words) => {
    const its = world();
    const before = its.store.cards.get('F1' as never);
    const refused = await triaged(its, topic).then(
      () => 'taken',
      (error: Error) => error.message,
    );
    expect(refused).toContain(words);
    if (topic !== 'A8')
      expect(refused).toEndWith(': triage without --topic, and ask in your item whether &F1 belongs there');
    expect(its.store.cards.get('F1' as never)).toEqual(before as never);

    await its.work.triage('F1' as never, { triage: WATCH }, lead);
    const task = its.store.cards.get('F1' as never);
    expect(task?.work.triage?.kind).toBe('watch');
    expect(task?.work.topic).toBeUndefined();
  });

  test('never from one topic to another, and never a task under another one', async () => {
    const other = { topic: { ferret: 'lead', id: 'A5' } };
    await expect(triaged(world(other), 'A7')).rejects.toThrow(
      '&F1 is on #T5 already: leave --topic out (`fy topic move T5 F1 --to T7` moves it)',
    );
    await expect(triaged(world({}, other), 'A7')).rejects.toThrow('&F1 is on #T5 already');
    const under = workWorld(
      [
        workTask({ stage: 'work', triage: triage() }, { id: 'F2' as never, owner: 'lead' }),
        workTask(
          { stage: 'triage' },
          { id: 'F1' as never, owner: 'lead', parent: { id: 'F2', machineId: 'm1' } as never },
        ),
      ],
      { threads: { open: async () => ASKS['A7'] as never, link: async () => ({ ok: true }) } },
    );
    await expect(triaged(under as never, 'A7')).rejects.toThrow(
      '&F1 is on the topic of &F2, the task above it: leave --topic out',
    );
  });

  test('a person names none, and without the Agenda there is none to name', async () => {
    await expect(triaged(world(), 'A7', { kind: 'owner' } as never)).rejects.toThrow(
      '--topic names a thread on a ferret',
    );
    await expect(triaged(world({}, {}, { threads: undefined }), 'A7')).rejects.toThrow(
      '#T7 is not an open topic you raised',
    );
  });
});
