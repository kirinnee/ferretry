import { describe, expect, test } from 'bun:test';
import type { AskId, RaiseInput } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { AsksOptIn, AsksThreads } from '../../../daemon/adapters/asks.ts';
import { FerretsHelpers, FerretsLiveness, FerretsNames, FerretsParents } from '../../../daemon/adapters/ferrets.ts';
import {} from '../../../daemon/lib/board/index.ts';
import { approvalProblem } from '../../../daemon/lib/board/opt-in.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/serial.ts';
import {} from '../../support/board.ts';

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

  /** An item as Asks reads it: the row says `agenda`, the question and the reply stand in its rounds, a reply names an option by its id. */
  const item = (rounds: readonly unknown[], extra: object = {}) =>
    new AsksOptIn({
      show: async () =>
        ({
          id: 'A7',
          type: 'agenda',
          state: 'answered',
          title: 'Track this on the board?',
          raisedBy: 'agent',
          from: 'f1',
          ...extra,
        }) as never,
      readAgenda: async () => ({ agenda: { rounds } }) as never,
    });
  const TRACK = {
    action: {
      type: 'choice',
      options: [
        { id: 'yes', label: 'Yes' },
        { id: 'no', label: 'No' },
      ],
      recommended: 'yes',
      why: 'w',
    },
    after: 'I make it.',
  };
  const reply = (choice: string | undefined, by = 'host') => ({
    at: '2026-12-28T15:00:00.000Z',
    by,
    answer: { effect: 'choose', ...(choice === undefined ? {} : { choice }) },
  });

  test('an item (a file) answered Yes by the owner reads like the yes/no it replaces, and the rule takes it', async () => {
    const read = await item([{ ...TRACK, reply: reply('yes') }]).answered('f1', 'A7');
    expect(read).toEqual({
      raisedBy: 'ferret',
      raisedByFerret: 'f1',
      subject: 'Track this on the board?',
      options: ['Yes', 'No'],
      answer: { by: 'owner', choice: 'Yes' },
    });
    expect(approvalProblem('A7', read, 'f1', undefined)).toBeNull();
  });

  test('no other reply on an item is that Yes: a No, a lead’s, words, one not answered, or one the ferret wrote on after it', async () => {
    const said = async (rounds: readonly unknown[], extra?: object) =>
      approvalProblem('A7', await item(rounds, extra).answered('f1', 'A7'), 'f1', undefined);
    expect(await said([{ ...TRACK, reply: reply('no') }])).toContain('did not answer Yes');
    expect(await said([{ ...TRACK, reply: reply('yes', 'lead-1') }])).toContain('was not answered by the owner');
    expect(await said([{ ...TRACK, reply: reply(undefined) }])).toContain('did not answer Yes');
    expect(await said([TRACK])).toContain('was not answered by the owner');
    // He said Yes to another question; the ferret then wrote this title over it with a round of its own.
    expect(
      await said([
        { ...TRACK, reply: reply('yes') },
        { action: { type: 'got-it' }, after: 'x' },
      ]),
    ).toContain('is not a yes/no question');
    expect(await said([{ ...TRACK, reply: reply('yes') }], { title: 'Paint it blue?' })).toContain('does not ask');
    expect(await said([{ ...TRACK, reply: reply('yes') }], { raisedBy: 'daemon', from: undefined })).toContain(
      'is not an ask you raised',
    );
    expect(await item([{ ...TRACK, reply: reply('yes') }], { state: 'open' }).answered('f1', 'A7')).toBeUndefined();
    const gone = new AsksOptIn({
      show: async () => ({ type: 'agenda', state: 'answered', title: 'x', raisedBy: 'agent', from: 'f1' }) as never,
    });
    expect((await gone.answered('f1', 'A7'))?.options).toEqual([]);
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

  test('an agenda on the topic of another ferret brings no topic: that topic’s word was given to its lead', async () => {
    const on = (topic: () => object | undefined) =>
      ({
        show: async (ref: string) =>
          ref === 'A30' ? { state: 'open', type: 'agenda', raisedBy: 'agent', from: 'f1' } : topic(),
        readAgenda: async () => ({ topic: 'A12' }),
      }) as never;
    expect(await new AsksThreads(on(() => ({ from: 'f1' }))).open('f1', 'A30')).toHaveProperty('topicId', 'A12');
    const down = () => {
      throw new Error('down');
    };
    for (const topic of [() => ({ from: 'f2' }), () => ({}), () => undefined, down])
      expect(await new AsksThreads(on(topic)).open('f1', 'A30')).not.toHaveProperty('topicId');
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

  test('a name that cannot be looked up is the id, and a lead that cannot be is an error, never "no lead"', async () => {
    const failing = {
      get: async () => {
        throw new Error('ferrets are down');
      },
    };

    await expect(new FerretsHelpers(failing).leadOf('lead')).rejects.toThrow('ferrets are down');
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
