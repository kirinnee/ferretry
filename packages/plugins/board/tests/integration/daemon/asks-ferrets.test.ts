import { describe, expect, test } from 'bun:test';
import type { ApplyingAnswer, AskId, RaiseInput } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { gateReference } from '../../../contract/index.ts';
import {
  AsksTaskObligations,
  AsksTaskAskReader,
  AsksOptIn,
  AsksThreads,
  entryOfKey,
  gateAnswerOf,
} from '../../../daemon/adapters/asks.ts';
import { FerretsHelpers, FerretsLiveness, FerretsNames, FerretsParents } from '../../../daemon/adapters/ferrets.ts';
import { type GateAskDraft, TaskAskLinks } from '../../../daemon/lib/board/index.ts';
import { approvalProblem } from '../../../daemon/lib/board/opt-in.ts';
import { KeyedSerial } from '../../../daemon/lib/lanes/serial.ts';
import { boardTask } from '../../support/board.ts';

const gate = (taskId: string, entry = 1) => gateReference({ cardId: taskId, laneId: 'plan', entry });

const gateDraft = (taskId: string, entry = 1, ferret = 'f1'): GateAskDraft => ({
  entry: gate(taskId, entry),
  input: {
    kind: 'choice',
    title: `Approve the plan for ${taskId}`,
    why: 'the plan waits for you',
    options: [{ label: 'Yes' }, { label: 'No' }],
    about: { kind: 'task', ref: taskId },
    from: ferret,
    raisedBy: 'daemon',
  },
});

/** One machine's asks and the views of it the board's tests speak through. */
const machine = () => {
  const store = new StubAsksV2Store();
  const board = store.view('board');
  const owner = store.view('agenda');
  let requests = 0;
  const answerAs = async (ask: string, choice: string, by = 'host', text?: string) => {
    requests += 1;
    await owner.answer(
      ask as AskId,
      { effect: 'choose', choice, ...(text === undefined ? {} : { text }) },
      { requestId: `own-${String(requests)}`, by },
    );
  };
  /** A ferret raises an ask of its own (a ferret's view is its own id). */
  const raiseBy = async (ferret: string, n: number, extra: Partial<RaiseInput> = {}) =>
    await store
      .view(ferret)
      .raise(
        { kind: 'task', title: `ask ${String(n)}`, why: 'because', raisedBy: 'agent', from: ferret, ...extra },
        { requestId: `${ferret}-${String(n)}` },
      );
  return { store, board, owner, answerAs, raiseBy };
};

describe('a card gate as an ask in Asks v2', () => {
  test('withdrawing a gate closes its one open ask as withdrawn, and leaves other gates open', async () => {
    const { board } = machine();
    const obligations = new AsksTaskObligations(board, async () => new Map());
    await obligations.raise(gateDraft('F1'));
    await obligations.raise(gateDraft('F2', 1, 'f2'));

    await obligations.withdraw(gate('F1'), 'withdrawn');

    expect((await obligations.open()).map(entry => entry.cardId)).toEqual(['F2']);
    expect((await board.find({ state: ['dismissed'] })).rows).toHaveLength(1);
  });

  test('raising the same gate entry twice is one ask, and an entry already answered is never asked again', async () => {
    const { board, answerAs } = machine();
    const obligations = new AsksTaskObligations(board, async () => new Map());

    expect(await obligations.raise(gateDraft('F1'))).toBe(true);
    expect(await obligations.raise(gateDraft('F1'))).toBe(false);
    const [raised] = await obligations.open();
    await answerAs(raised!.ask, 'Yes');

    expect(await obligations.raise(gateDraft('F1'))).toBe(false);
    expect(await obligations.answered('F1' as never)).toEqual(new Set([gate('F1')]));
  });

  test('a gate withdrawn and then due again is asked once more, under the next generation of its key', async () => {
    const { board, store } = machine();
    const obligations = new AsksTaskObligations(board, async () => new Map());
    await obligations.raise(gateDraft('F1'));
    await obligations.withdraw(gate('F1'), 'withdrawn');
    expect(await obligations.open('F1' as never)).toEqual([]);

    expect(await obligations.raise(gateDraft('F1'))).toBe(true);
    expect(await obligations.raise(gateDraft('F1'))).toBe(false);

    const [again] = await obligations.open('F1' as never);
    expect(again?.entry).toBe(gate('F1'));
    expect(store.asks.get(again!.ask)?.full.raiseKey).toBe(`board.${gate('F1')}:r2`);
    expect(entryOfKey(`board.${gate('F1')}:r2`)).toBe(gate('F1'));
    // …and a third time after another withdrawal.
    await obligations.withdraw(gate('F1'), 'superseded');
    expect(await obligations.raise(gateDraft('F1'))).toBe(true);
    expect(store.asks.get((await obligations.open('F1' as never))[0]!.ask)?.full.raiseKey).toBe(
      `board.${gate('F1')}:r3`,
    );
  });

  test('an answered gate the owner is asked again about waits on that new ask, and after the last allowed retry is not asked again', async () => {
    const { board, store, answerAs } = machine();
    const obligations = new AsksTaskObligations(board, async () => new Map());
    await obligations.raise(gateDraft('F1'));
    const [first] = await obligations.open('F1' as never);
    await answerAs(first!.ask, 'Yes');

    // The board gave up on the answer and asks again: the retry ask is open, so the gate waits on it and is asked no more.
    expect(await obligations.askAgain(gateDraft('F1'))).toBe(true);
    expect(await obligations.askAgain(gateDraft('F1'))).toBe(false);
    expect(await obligations.raise(gateDraft('F1'))).toBe(false);
    const [retry] = await obligations.open('F1' as never);
    expect(store.asks.get(retry!.ask)?.full.raiseKey).toBe(`board.${gate('F1')}:retry1`);

    // Every retry the owner answers makes room for the next, up to the bound, and then the gate is asked no more.
    let last = retry!;
    for (let again = 2; again <= 16; again += 1) {
      await answerAs(last.ask, 'Yes');
      expect(await obligations.askAgain(gateDraft('F1'))).toBe(true);
      [last] = (await obligations.open('F1' as never)) as [typeof last];
    }
    await answerAs(last.ask, 'Yes');
    expect(await obligations.askAgain(gateDraft('F1'))).toBe(false);
    expect(await obligations.open('F1' as never)).toEqual([]);
  });

  test('a gate asked and withdrawn more times than the key space allows is an error, never a silent new ask', async () => {
    const { board } = machine();
    const obligations = new AsksTaskObligations(board, async () => new Map());
    for (let n = 1; n <= 256; n += 1) {
      expect(await obligations.raise(gateDraft('F1'))).toBe(true);
      await obligations.withdraw(gate('F1'), 'withdrawn');
    }
    await expect(obligations.raise(gateDraft('F1'))).rejects.toThrow('asked and withdrawn 256 times');
  });

  test('the open gates are listed with the card each names, optionally for one card, and other asks are left out', async () => {
    const { board, raiseBy } = machine();
    const obligations = new AsksTaskObligations(board, async () => new Map());
    await obligations.raise(gateDraft('F1'));
    await obligations.raise(gateDraft('F2', 1, 'f2'));
    // The daemon's own ask about a task that is not a gate, and a ferret's ask about one: neither is a gate.
    await board.raise({ ...gateDraft('F3').input }, { requestId: 'not-a-gate', raiseKey: 'not-a-gate' });
    await raiseBy('f1', 1, { about: { kind: 'task', ref: 'F1' } });

    const all = await obligations.open();
    const one = await obligations.open('F2' as never);

    expect(all.map(entry => entry.cardId).sort()).toEqual(['F1', 'F2']);
    expect(one).toEqual([{ entry: gate('F2'), ask: expect.any(String), ferret: 'f2', cardId: 'F2' }]);
  });

  test('a gate for a bug, an infra task or a chore is filed like a feature’s', async () => {
    const { board } = machine();
    const obligations = new AsksTaskObligations(board, async () => new Map());
    for (const id of ['B12', 'I3', 'C9']) await obligations.raise(gateDraft(id));

    expect([...(await obligations.openAll()).keys()].sort()).toEqual(['B12', 'C9', 'I3']);
    expect((await obligations.open('B12' as never)).map(entry => entry.entry)).toEqual([gate('B12')]);
  });

  test('every open gate is grouped under the card it names, and a card with two gates holds both', async () => {
    const { board } = machine();
    const obligations = new AsksTaskObligations(board, async () => new Map());
    await obligations.raise(gateDraft('F1', 1));
    await obligations.raise(gateDraft('F1', 2));
    await obligations.raise(gateDraft('F2', 1, 'f2'));

    const byTask = await obligations.openAll();

    expect([...byTask.keys()].sort()).toEqual(['F1', 'F2']);
    expect(
      byTask
        .get('F1' as never)
        ?.map(entry => entry.entry)
        .sort(),
    ).toEqual([gate('F1', 1), gate('F1', 2)]);
    expect(byTask.get('F2' as never)?.map(entry => entry.ferret)).toEqual(['f2']);
  });

  test('a look at one card is one indexed read, and a raise looks only at its own key', async () => {
    const { board } = machine();
    const finds: unknown[] = [];
    const counting = {
      raise: board.raise.bind(board),
      show: board.show.bind(board),
      close: board.close.bind(board),
      find: async (query: Parameters<typeof board.find>[0]) => {
        finds.push(query);
        return await board.find(query);
      },
    };
    const obligations = new AsksTaskObligations(counting, async () => new Map());

    await obligations.raise(gateDraft('F1'));
    expect(finds).toHaveLength(1);
    expect(finds[0]).toMatchObject({ key: `board.${gate('F1')}` });
    await obligations.open('F1' as never);
    expect(finds[1]).toMatchObject({ in: 'task:F1' });
    expect(finds).toHaveLength(2);
  });
});

describe('the open card asks, read for the cards they are about', () => {
  test('the gate asks name their card in one read; a plain ask and a notice are left out', async () => {
    const { board, raiseBy } = machine();
    const obligations = new AsksTaskObligations(board, async () => new Map());
    await obligations.raise(gateDraft('F1'));
    await raiseBy('f1', 1, { kind: 'notice', about: { kind: 'task', ref: 'F1' } });
    await obligations.raise(gateDraft('F2', 1, 'f2'));
    const reader = new AsksTaskAskReader(obligations, board);

    const open = await reader.open();

    expect(
      open.map(ask => ({ ferret: ask.ferret, cardId: ask.cardId })).sort((a, b) => a.cardId.localeCompare(b.cardId)),
    ).toEqual([
      { ferret: 'f1', cardId: 'F1' },
      { ferret: 'f2', cardId: 'F2' },
    ]);
  });
});

describe('the asks a card carries, through the real Asks reader', () => {
  test('a card shows the gate asks on any ferret’s board, and an answered one is gone', async () => {
    const { board, answerAs } = machine();
    const obligations = new AsksTaskObligations(board, async () => new Map());
    await obligations.raise(gateDraft('F1', 1, 'owner'));
    await obligations.raise(gateDraft('F1', 2, 'stranger'));
    await obligations.raise(gateDraft('F2', 1, 'helper'));
    const links = new TaskAskLinks(new AsksTaskAskReader(obligations, board), { warn: () => undefined });
    const tasks = [
      boardTask({ id: 'F1', owner: 'owner' }),
      boardTask({ id: 'F2', owner: 'owner', assignee: 'helper' }),
    ];

    const found = await links.asksFor(tasks);

    expect(
      found
        .get('F1')
        ?.open.map(ref => ref.ferret)
        .sort(),
    ).toEqual(['owner', 'stranger']);
    expect(found.get('F1')?.asking).toEqual(found.get('F1')?.open ?? []);
    expect(found.get('F2')?.open.map(ref => ref.ferret)).toEqual(['helper']);
    const [first] = found.get('F1')?.open ?? [];
    await answerAs(first!.id, 'Yes');
    // Asks publishes `asks.v2.changed` for the answer, which Board's subscriber turns into this.
    links.invalidate();
    expect((await links.asksFor(tasks)).get('F1')?.open).toHaveLength(1);
  });
});

describe('the asks a ferret raised about a task', () => {
  test('task show lists the open ferret-raised asks and the gate ask, and not the answered one', async () => {
    const { board, raiseBy, answerAs } = machine();
    const obligations = new AsksTaskObligations(board, async () => new Map());
    await obligations.raise(gateDraft('F9', 1, 'lanie'));
    const about = { about: { kind: 'task', ref: 'F9' } } as const;
    const open = await raiseBy('lanie', 1, about);
    await raiseBy('lanie', 2, { about: { kind: 'task', ref: 'F2' } });
    await raiseBy('lanie', 3, { ...about, kind: 'notice' });
    const answered = await raiseBy('lanie', 4, { ...about, kind: 'yesno' });
    await answerAs(answered, 'Yes');
    const links = new TaskAskLinks(new AsksTaskAskReader(obligations, board), { warn: () => undefined });

    const found = await links.asksFor([boardTask({ id: 'F9', owner: 'lanie' })]);

    const [gateAsk] = await obligations.open('F9' as never);
    expect(found.get('F9')?.open).toEqual([
      { ferret: 'lanie', id: gateAsk!.ask },
      { ferret: 'lanie', id: open },
    ]);
    expect(found.get('F9')?.asking).toEqual([{ ferret: 'lanie', id: gateAsk!.ask }]);
  });

  test('asks that cannot be read cost the card its asks, never the board read', async () => {
    const { board } = machine();
    const obligations = new AsksTaskObligations(board, async () => new Map());
    const warnings: string[] = [];
    const links = new TaskAskLinks(
      new AsksTaskAskReader(obligations, { find: async () => Promise.reject(new Error('no asks')) }),
      { warn: message => warnings.push(message) },
    );

    const found = await links.asksFor([boardTask({ id: 'F9', owner: 'lanie' })]);

    expect(found.get('F9')).toBeUndefined();
    expect(warnings.length).toBeGreaterThan(0);
  });
});

describe('the opt-in rule’s reading of an answered ask', () => {
  const raise = async (
    machineOf: ReturnType<typeof machine>,
    raisedBy: 'agent' | 'daemon' | 'human',
    kind: RaiseInput['kind'] = 'yesno',
  ) => {
    const input: RaiseInput = {
      kind,
      title: 'Use the board for this project?',
      why: 'a question',
      raisedBy,
      ...(raisedBy === 'agent' ? { from: 'f1' } : {}),
    };
    // A daemon or an owner raise comes from a plugin or a transport view; a ferret's from its own.
    const view = raisedBy === 'agent' ? machineOf.store.view('f1') : machineOf.store.view('agenda');
    return await view.raise(input, { requestId: `raise-${raisedBy}-${kind}` });
  };

  test('an ask that is unknown or still open reads as nothing', async () => {
    const world = machine();
    const optIn = new AsksOptIn(world.board);
    const open = await raise(world, 'agent');

    expect(await optIn.answered('f1', 'A99')).toBeUndefined();
    expect(await optIn.answered('f1', 'not an id')).toBeUndefined();
    expect(await optIn.answered('f1', open)).toBeUndefined();
  });

  test('a yes/no a ferret raised and the owner answered reads with its labels and the choice', async () => {
    const world = machine();
    const ref = await raise(world, 'agent');
    await world.answerAs(ref, 'Yes');

    expect(await new AsksOptIn(world.board).answered('f1', ref)).toEqual({
      raisedBy: 'ferret',
      raisedByFerret: 'f1',
      subject: 'Use the board for this project?',
      options: ['Yes', 'No'],
      answer: { by: 'owner', choice: 'Yes' },
    });
  });

  test('an ask the daemon raised that closed with no answer reads without one, and a non-yes/no has no labels', async () => {
    const world = machine();
    const ref = await raise(world, 'daemon', 'task');
    await world.store.view('agenda').close(ref, { reason: 'dismissed' }, { requestId: 'close-1', by: 'host' });

    expect(await new AsksOptIn(world.board).answered('f1', ref)).toEqual({
      raisedBy: 'daemon',
      subject: 'Use the board for this project?',
      options: [],
    });
  });

  test('a lead’s Yes to its sub-ferret’s question is not the owner’s: the answer reads as someone else’s', async () => {
    const world = machine();
    world.store.leads.set('f1', 'lead-1');
    const ref = await world.store
      .view('f1')
      .raise(
        { kind: 'yesno', title: 'Track this on the board?', why: 'a question', raisedBy: 'agent', from: 'f1' },
        { requestId: 'track' },
      );
    await world.store.view('lead-1').answer(ref, { effect: 'choose', choice: 'Yes' }, { requestId: 'lead-yes' });

    expect((await new AsksOptIn(world.board).answered('f1', ref))?.answer).toEqual({ by: 'other', choice: 'Yes' });
    // …so the rule refuses it as an approval (the owner did not answer).
    expect(approvalProblem(ref, await new AsksOptIn(world.board).answered('f1', ref), 'f1', undefined)).toContain(
      'was not answered by the owner',
    );
  });

  test('composed with the board’s switch and name, the rule reads all three halves', async () => {
    const world = machine();
    const ref = await raise(world, 'agent');
    await world.answerAs(ref, 'No');
    const composed = new AsksOptIn(world.board).with({
      isOn: async project => project === 'p1',
      nameOf: async () => 'Badge',
    });

    expect(await composed.isOn('p1' as never)).toBe(true);
    expect(await composed.nameOf('p1' as never)).toBe('Badge');
    expect((await composed.answered('f1', ref))?.answer).toEqual({ by: 'owner', choice: 'No' });
  });
});

describe('the asks a card may be made to carry out', () => {
  test('only an open ask is a thread, described by who raised it, and linking one is refused in words', async () => {
    const world = machine();
    const threads = new AsksThreads(world.board);
    const byFerret = await world.raiseBy('f1', 1);
    const [gateOf] = [
      await world.store.view('agenda').raise(gateDraft('F1').input, { requestId: 'gate', raiseKey: 'g' }),
    ];
    const notice = await world.store
      .view('agenda')
      .raise(
        { kind: 'notice', title: 'FYI', why: 'because', raisedBy: 'daemon' },
        { requestId: 'notice', raiseKey: 'n' },
      );
    const closed = await world.raiseBy('f1', 2);
    await world.store.view('agenda').close(closed, { reason: 'dismissed' }, { requestId: 'close-2', by: 'host' });

    expect(await threads.open('f1', byFerret)).toEqual({
      raisedBy: 'ferret',
      raisedByFerret: 'f1',
      gate: false,
      notice: false,
      topic: false,
      card: null,
    });
    expect(await threads.open('f1', gateOf!)).toMatchObject({ raisedBy: 'daemon', gate: true, notice: false });
    expect(await threads.open('f1', notice)).toMatchObject({ raisedBy: 'daemon', gate: false, notice: true });
    expect(await threads.open('f1', closed)).toBeUndefined();
    expect(await threads.open('f1', 'A99')).toBeUndefined();
    // the topic is what links an agenda to its task (it is carried when the task is made): nothing more to write in Asks
    expect(await threads.link()).toEqual({ ok: true });
  });

  test('an agenda names its own topic, and an old item that names itself has none', async () => {
    const agenda = { state: 'open', type: 'agenda', raisedBy: 'agent', from: 'f1' };
    const read = (topic: string) => ({ show: async () => agenda, readAgenda: async () => ({ topic }) }) as never;
    expect(await new AsksThreads(read('A12')).open('f1', 'A30')).toMatchObject({ topicId: 'A12', topic: false });
    expect(await new AsksThreads(read('A30')).open('f1', 'A30')).not.toHaveProperty('topicId');
    const broken = {
      show: async () => agenda,
      readAgenda: async () => Promise.reject(new Error('down')),
    } as never;
    expect(await new AsksThreads(broken).open('f1', 'A30')).not.toHaveProperty('topicId');
    expect(await new AsksThreads({ show: async () => agenda } as never).open('f1', 'A30')).not.toHaveProperty(
      'topicId',
    );
  });

  test('a topic is a thread of many tasks, and says so', async () => {
    const topic = { state: 'open', type: 'topic', raisedBy: 'agent', from: 'f1' };
    const threads = new AsksThreads({ show: async () => topic } as never);
    expect(await threads.open('f1', 'A1')).toEqual({
      raisedBy: 'ferret',
      raisedByFerret: 'f1',
      gate: false,
      notice: false,
      topic: true,
      card: null,
    });
  });
});

describe('the answer Asks is applying for a gate', () => {
  const applying = (answer: Partial<ApplyingAnswer> & Pick<ApplyingAnswer, 'ask'>): ApplyingAnswer => ({
    answerId: 'an_000000000000000000000001' as never,
    by: 'host',
    answer: { effect: 'choose', choice: 'Yes', text: 'ship it' },
    at: '2026-12-09T00:00:00.000Z' as never,
    raiseKey: `board.${gate('F1')}`,
    ...answer,
  });

  test('is shaped with the choice and words, as the owner’s, and is nothing once its ask is gone', async () => {
    const { board } = machine();
    await new AsksTaskObligations(board, async () => new Map()).raise(gateDraft('F1'));
    const [open] = await new AsksTaskObligations(board, async () => new Map()).open();
    const ref = open!.ask as AskId;

    expect(await gateAnswerOf(board, applying({ ask: ref }))).toMatchObject({
      ask: { ferret: 'f1', id: ref },
      entry: gate('F1'),
      choice: 'Yes',
      text: 'ship it',
      human: true,
      caller: { kind: 'owner', via: 'admin-token' },
    });
    const device = await gateAnswerOf(board, applying({ ask: ref, by: 'device:dev_a', answer: { effect: 'done' } }));
    expect(device).toMatchObject({ human: true, caller: { kind: 'owner' } });
    expect(device).not.toHaveProperty('choice');
    expect(device).not.toHaveProperty('text');
    // A lead's answer over its sub-ferret is not a human's: the board refuses it.
    expect(await gateAnswerOf(board, applying({ ask: ref, by: 'lead-1' }))).toMatchObject({ human: false });
    // The generation of a re-asked gate's key is not part of its entry.
    expect(await gateAnswerOf(board, applying({ ask: ref, raiseKey: `board.${gate('F1')}:r2` }))).toMatchObject({
      entry: gate('F1'),
    });
    expect(await gateAnswerOf(board, applying({ ask: 'A99' as never }))).toBeUndefined();
  });
});

describe('the ferrets as the board’s one liveness read', () => {
  const world = () => {
    const ferrets = new FakeFerrets();
    ferrets.add({ id: ferretId('lead'), name: 'Lead One' });
    ferrets.add({ id: ferretId('helper'), parent: ferretId('lead') });
    return ferrets;
  };

  test('parents, helpers and names read from Ferrets and fall back to the id for a ferret it does not know', async () => {
    const ferrets = world();

    expect(await new FerretsParents(ferrets).parentOf('helper')).toBe('lead');
    expect(await new FerretsParents(ferrets).parentOf('ghost')).toBeUndefined();
    const helpers = new FerretsHelpers(ferrets);
    expect(await helpers.leadOf('helper')).toBe('lead');
    expect(await helpers.leadOf('ghost')).toBeUndefined();
    expect(await helpers.addressOf('lead')).toBe('Lead One');
    expect(await helpers.addressOf('ghost')).toBe('ghost');
    expect(await new FerretsNames(ferrets).nameOf('lead')).toBe('Lead One');
    expect(await new FerretsNames(ferrets).nameOf('ghost')).toBe('ghost');
  });

  test('a lookup that fails reads as an unknown ferret instead of failing the board', async () => {
    const failing = {
      get: async () => {
        throw new Error('ferrets are down');
      },
    };

    expect(await new FerretsHelpers(failing).leadOf('lead')).toBeUndefined();
    expect(await new FerretsHelpers(failing).addressOf('lead')).toBe('lead');
    expect(await new FerretsNames(failing).nameOf('lead')).toBe('lead');
  });

  test('the roster carries each ferret’s state, lead and focus card, and a focus that cannot be read is no card', async () => {
    const ferrets = world();
    ferrets.setState(ferretId('helper'), 'working');
    const focus = { focusOfAll: async () => new Map([['lead', { id: 'F1' } as never]]) };
    const liveness = new FerretsLiveness(ferrets, focus, new KeyedSerial());

    const roster = await liveness.roster();

    expect([...roster.held].sort()).toEqual(['helper', 'lead']);
    expect(roster.sessions.get('lead')).toMatchObject({ id: 'lead', status: 'idle', focusCard: { id: 'F1' } });
    expect(roster.sessions.get('lead')).not.toHaveProperty('lead');
    expect(roster.sessions.get('helper')).toMatchObject({ status: 'working', focusCard: null, lead: 'lead' });

    // A focus file that cannot be read at all is no task for anyone, and the roster still stands.
    const damaged = new FerretsLiveness(
      ferrets,
      { focusOfAll: async () => Promise.reject(new Error('damaged')) },
      new KeyedSerial(),
    );
    expect((await damaged.roster()).sessions.get('lead')).toMatchObject({ focusCard: null });
  });

  test('settled reads the named ferrets fresh inside one section, skipping those that cannot be read', async () => {
    const ferrets = world();
    const liveness = new FerretsLiveness(ferrets, { focusOfAll: async () => new Map() }, new KeyedSerial());

    const seen = await liveness.settled(['lead', 'ghost'], async fresh => [...fresh.held]);

    expect(seen).toEqual(['lead']);
    const throwing = new FerretsLiveness(
      {
        list: ferrets.list.bind(ferrets),
        get: async () => {
          throw new Error('ferrets are down');
        },
      },
      { focusOfAll: async () => new Map() },
      new KeyedSerial(),
    );
    expect(await throwing.settled(['lead'], async fresh => fresh.held.size)).toBe(0);
  });
});
