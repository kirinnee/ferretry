import { describe, expect, test } from 'bun:test';
import { entryId, FakeAsks } from '@ferretry/core-asks/contract/testing';
import type { AskDraft } from '@ferretry/core-asks/contract';
import { gateReference, type TaskId } from '../../../contract/index.ts';
import { AsksTaskObligations, TASK_SOURCE, TaskAskIndex } from '../../../daemon/adapters/asks.ts';

const gate = (taskId: string, entry = 1) => gateReference({ cardId: taskId, laneId: 'plan', entry });
const task = (id: string) => id as TaskId;

const gateDraft = (taskId: string, ferret: string, entry = 1): AskDraft => ({
  source: TASK_SOURCE,
  ref: {},
  entry: entryId(gate(taskId, entry)),
  kind: 'yesno',
  subject: `Approve the plan for ${taskId}`,
  why: 'the plan waits for you',
  raisedBy: { kind: 'daemon' },
  ferret,
});

/** Asks with every read counted: a read naming no ferret opens EVERY agenda ledger, one naming a ferret opens that one. */
const counted = () => {
  const asks = new FakeAsks();
  const reads = { everyLedger: 0, oneLedger: [] as string[] };
  const note = (filter: { readonly ferret?: unknown }) => {
    if (filter.ferret === undefined) reads.everyLedger += 1;
    else reads.oneLedger.push(String(filter.ferret));
  };
  const hidden = new Set<string>();
  const view = {
    raise: asks.raise.bind(asks),
    close: asks.close.bind(asks),
    open: async (...args: Parameters<typeof asks.open>) => {
      note(args[0]);
      return (await asks.open(...args)).filter(ask => !hidden.has(ask.ferret ?? ''));
    },
    answers: async (...args: Parameters<typeof asks.answers>) => {
      note(args[0]);
      return (await asks.answers(...args)).filter(answer => !hidden.has(answer.ferret));
    },
  };
  const index = new TaskAskIndex(view as never);
  const obligations = new AsksTaskObligations(view as never, index);
  return { asks, reads, index, obligations, hidden };
};

/** 40 ledgers, each holding one task's gate ask, F1 answered on f1 and F2 open on f2. */
const board = async () => {
  const world = counted();
  for (let n = 1; n <= 40; n += 1) await world.asks.raise(gateDraft(`F${String(n)}`, `f${String(n)}`));
  world.asks.answerAs({ ferret: 'f1', id: 'A1' as never }, 'approve');
  return world;
};

describe('one task’s look at its asks reads only the ledgers that changed', () => {
  test('after the first look, a task write reads no ledger at all (the base read every ledger twice per write)', async () => {
    const { obligations, reads } = await board();
    await obligations.answered(task('F2'));
    expect(reads.everyLedger).toBe(2);

    for (let write = 0; write < 50; write += 1) {
      expect((await obligations.answered(task('F1'))).has(gate('F1'))).toBe(true);
      expect((await obligations.open(task('F2'))).map(own => own.ferret)).toEqual(['f2']);
    }

    expect(reads.everyLedger).toBe(2);
    expect(reads.oneLedger).toEqual([]);
  });

  test('an Asks change of one ledger reads that ledger alone, once, however many looks follow', async () => {
    const { obligations, index, reads, asks } = await board();
    await obligations.open(task('F2'));
    asks.answerAs({ ferret: 'f2', id: 'A1' as never }, 'approve');
    index.changed('f2');
    index.changed('f2');

    expect((await obligations.answered(task('F2'))).has(gate('F2'))).toBe(true);
    expect(await obligations.open(task('F2'))).toEqual([]);

    expect(reads.everyLedger).toBe(2);
    expect(reads.oneLedger.sort()).toEqual(['f2', 'f2']);
  });

  test('a raise is read back at once, with no event and no scan of the other ledgers', async () => {
    const { obligations, reads } = await board();
    await obligations.open(task('F2'));
    const before = { ...reads, oneLedger: [...reads.oneLedger] };

    expect(await obligations.raise(gateDraft('F90', 'f90'), { checked: true })).toBe(true);
    expect((await obligations.open(task('F90'))).map(own => own.ferret)).toEqual(['f90']);
    expect(await obligations.raise(gateDraft('F90', 'f90'))).toBe(false);

    expect(reads.everyLedger).toBe(before.everyLedger);
    expect(new Set(reads.oneLedger)).toEqual(new Set(['f90']));
  });

  test('a withdraw is read back at once: the ask is closed and its task holds no open ask', async () => {
    const { obligations, asks, reads } = await board();
    await obligations.withdraw(gate('F3'), 'withdrawn');

    expect(await obligations.open(task('F3'))).toEqual([]);
    expect((await asks.open({ ferret: 'f3' as never })).length).toBe(0);
    expect(reads.everyLedger).toBe(2);
  });

  test('a mark that arrives while a ledger is being read keeps it dirty, so the look sees the later state', async () => {
    const asks = new FakeAsks();
    await asks.raise(gateDraft('F1', 'f1'));
    let hold: (() => void) | undefined;
    let held = false;
    const gatedOpen = async (...args: Parameters<typeof asks.open>) => {
      const found = await asks.open(...args);
      if (args[0].ferret !== undefined && !held) {
        held = true;
        await new Promise<void>(release => (hold = release));
      }
      return found;
    };
    const view = { open: gatedOpen, answers: asks.answers.bind(asks) };
    const index = new TaskAskIndex(view);
    await index.of(task('F1'));

    index.changed('f1');
    const look = index.of(task('F1'));
    while (hold === undefined) await new Promise(resolve => setTimeout(resolve, 1));
    asks.answerAs({ ferret: 'f1', id: 'A1' as never }, 'approve');
    index.changed('f1');
    hold();
    const seen = await look;

    expect(seen.open).toEqual([]);
    expect(seen.answered.has(gate('F1'))).toBe(true);
  });

  test('a read that fails throws and the ledger stays dirty until a read succeeds', async () => {
    const asks = new FakeAsks();
    await asks.raise(gateDraft('F1', 'f1'));
    let failing = false;
    const view = {
      open: async (...args: Parameters<typeof asks.open>) => {
        if (failing && args[0].ferret !== undefined) throw new Error('ledger unreadable');
        return await asks.open(...args);
      },
      answers: asks.answers.bind(asks),
    };
    const index = new TaskAskIndex(view);
    await index.of(task('F1'));

    failing = true;
    index.changed('f1');
    await expect(index.of(task('F1'))).rejects.toThrow('ledger unreadable');
    failing = false;

    expect((await index.of(task('F1'))).open).toHaveLength(1);
  });

  test('a first read that fails throws, and the next look tries again from nothing', async () => {
    const asks = new FakeAsks();
    await asks.raise(gateDraft('F1', 'f1'));
    let failing = true;
    const view = {
      open: async (...args: Parameters<typeof asks.open>) => {
        if (failing) throw new Error('agendas unreadable');
        return await asks.open(...args);
      },
      answers: asks.answers.bind(asks),
    };
    const index = new TaskAskIndex(view);

    await expect(index.of(task('F1'))).rejects.toThrow('agendas unreadable');
    failing = false;

    expect((await index.of(task('F1'))).open.map(own => own.ferret)).toEqual(['f1']);
  });

  test('an ask that is no card gate, or a ledger entry another ferret owns, is no ask of a task when its ledger is read again', async () => {
    const world = counted();
    await world.asks.raise(gateDraft('F1', 'f1'));
    await world.asks.raise({ ...gateDraft('F1', 'f1'), entry: entryId('not-a-card-gate') });
    await world.obligations.open(task('F1'));
    world.index.changed('f1');

    const own = await world.obligations.open(task('F1'));

    expect(own.map(ask => ask.entry)).toEqual([gate('F1')]);
    expect(world.reads.oneLedger).toEqual(['f1', 'f1']);
  });

  test('every open task ask is listed with no task named, from the index', async () => {
    const { obligations } = await board();

    const all = await obligations.open();

    expect(all).toHaveLength(39);
    expect(new Set(all.map(own => own.cardId)).size).toBe(39);
  });
});

describe('the sweep’s full read heals what no event said', () => {
  test('a ledger changed with no event is picked up by the next sweep read, and not before', async () => {
    const { obligations, asks, reads } = await board();
    await obligations.open(task('F2'));
    asks.answerAs({ ferret: 'f2', id: 'A1' as never }, 'approve');

    expect(await obligations.open(task('F2'))).toHaveLength(1);
    const open = await obligations.openAll();
    const answered = await obligations.answeredAll();

    expect(open.has(task('F2'))).toBe(false);
    expect(answered.get(task('F2'))?.has(gate('F2'))).toBe(true);
    expect(await obligations.open(task('F2'))).toEqual([]);
    // The sweep reads every ledger ONCE for open and once for answers, as before: its answered half reuses that read.
    expect(reads.everyLedger).toBe(4);
  });

  test('a ledger that is gone drops out of the index, by its own event and by the sweep read', async () => {
    const { obligations, index, hidden } = await board();
    expect(await obligations.open(task('F5'))).toHaveLength(1);
    expect(await obligations.open(task('F6'))).toHaveLength(1);

    hidden.add('f5');
    index.changed('f5');
    expect(await obligations.open(task('F5'))).toEqual([]);

    hidden.add('f6');
    expect(await obligations.open(task('F6'))).toHaveLength(1);
    expect((await obligations.openAll()).has(task('F6'))).toBe(false);
    expect(await obligations.open(task('F6'))).toEqual([]);
  });

  test('a ledger first heard of in the sweep read is found with no event of its own', async () => {
    const { obligations, asks } = await board();
    await obligations.open(task('F2'));
    await asks.raise(gateDraft('F77', 'f77'));

    expect(await obligations.open(task('F77'))).toEqual([]);
    expect((await obligations.openAll()).get(task('F77'))?.map(own => own.ferret)).toEqual(['f77']);
    expect(await obligations.open(task('F77'))).toHaveLength(1);
  });
});
