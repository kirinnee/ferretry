import { describe, expect, it } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import { AgendaAgentClearer } from '../../../daemon/lib/clear-agents.ts';
import { raiseAsk } from './support.ts';

const CLEARED = 'cleared by the owner (agenda clear --agents)';

/** An ask the owner has about a TASK (a card's gate): the owner's, never a ferret's backlog. */
const raiseTaskAsk = async (store: StubAsksV2Store, ferret: string, key: string) =>
  await store.view(ferret).raise(
    {
      kind: 'task',
      title: `Card ${key}`,
      why: 'a card asks',
      about: { kind: 'task', ref: 'F1' },
      from: ferret,
      raisedBy: 'daemon',
    },
    { requestId: `raise:${key}` as never, raiseKey: `test:${key}` },
  );

/** The ferrets that have a board, the ones the clearer may reach, and the asks whose dismissal is refused. */
const build = (
  options: {
    readonly refuse?: readonly string[];
    readonly unreadable?: readonly string[];
    /** The questions of each ferret that are asked with another ferret's open one. */
    readonly standing?: Readonly<Record<string, readonly string[]>>;
  } = {},
) => {
  const store = new StubAsksV2Store();
  const agenda = store.view('agenda');
  const refused = new Set(options.refuse ?? []);
  const closed: Array<{
    id: string;
    reason: string;
    note: string | undefined;
    requestId: string;
    by: string | undefined;
    /** Said only when the ferret was stopped: an ask another ferret's question stands with was not judged by itself. */
    withItsFerret?: true;
  }> = [];
  const unreadable = new Set(options.unreadable ?? []);
  const ended: string[] = [];
  // The clearer reads and closes through Agenda's own view; a test may refuse one dismissal or one board read.
  const asks: Pick<AsksApiV2, 'find' | 'close' | 'standingItems' | 'endStanding'> = {
    standingItems: async ferret => (options.standing?.[ferret] ?? []).filter(id => !ended.includes(id)) as never,
    endStanding: async ref => {
      if (refused.has(String(ref))) throw new Error('refused');
      ended.push(String(ref));
      return true;
    },
    find: async query => {
      if (unreadable.has(String(query.in).replace('ferret:', ''))) throw new Error('unreadable');
      return await agenda.find(query);
    },
    close: async (ref, input, meta) => {
      if (refused.has(String(ref))) throw new Error('refused');
      await agenda.close(ref, input, meta);
      closed.push({
        id: String(ref),
        reason: input.reason,
        note: input.note,
        requestId: String(meta.requestId),
        by: meta.by,
        ...(input.withItsFerret === undefined ? {} : { withItsFerret: true as const }),
      });
    },
  };
  const ferretsWithBoards: string[] = [];
  const agents = { agentFerrets: async () => ferretsWithBoards as FerretId[] };
  return {
    store,
    closed,
    ended,
    clearer: new AgendaAgentClearer(agents, asks),
    // The clearer only needs find and close; `ownerAction` is for the machine's own agenda.
    ferrets: ferretsWithBoards,
  };
};

describe('AgendaAgentClearer', () => {
  const seed = async (world: ReturnType<typeof build>) => {
    world.ferrets.push('a', 'b', 'quiet', 'broken', 'cardsOnly');
    await raiseAsk(world.store, 'a', 'a1');
    await raiseAsk(world.store, 'a', 'a2');
    await raiseTaskAsk(world.store, 'a', 'c1');
    await raiseAsk(world.store, 'b', 'b1');
    await raiseAsk(world.store, 'broken', 'x1');
    await raiseTaskAsk(world.store, 'cardsOnly', 'c2');
  };
  const openOn = async (world: ReturnType<typeof build>, ferret: string) =>
    (await world.store.view('agenda').find({ in: `ferret:${ferret}`, state: ['open'] })).rows
      .map(row => String(row.id))
      .sort();

  it('counts what a clear would dismiss without changing anything, never counting a task’s ask', async () => {
    const world = build({ unreadable: ['broken'] });
    await seed(world);
    expect(await world.clearer.preview()).toEqual({ cleared: 3, ferrets: 2 });
    expect(await openOn(world, 'a')).toHaveLength(3);
  });

  it('what the program itself asks about a ferret stays open and is not counted, when the ferret is stopped or its list is cleared', async () => {
    const closed: string[] = [];
    const rows = [
      { id: 'A1', type: 'agenda', about: { kind: 'ferret', ref: 'a' }, raisedBy: 'daemon' },
      { id: 'A2', type: 'agenda', about: { kind: 'machine' }, from: 'a', raisedBy: 'agent' },
    ];
    const clearer = new AgendaAgentClearer({ agentFerrets: async () => ['a' as FerretId] }, {
      find: async () => ({ rows, next: null }),
      close: async (ref: string) => void closed.push(ref),
    } as never);
    expect(await clearer.preview()).toEqual({ cleared: 1, ferrets: 1 });
    expect(await clearer.ofFerret('a' as FerretId, { dryRun: true, by: 'host' })).toEqual({ cleared: 1, ferrets: 1 });
    await clearer.ofFerret('a' as FerretId, { dryRun: false, by: 'host' });
    await clearer.clear();
    expect(closed).toEqual(['A2', 'A2']);
  });

  it('a topic is no item: a clear neither counts nor closes it', async () => {
    const closed: string[] = [];
    const rows = [
      { id: 'A1', type: 'topic', about: { kind: 'ferret', ref: 'a' }, raisedBy: 'agent' },
      { id: 'A2', type: 'agenda', about: { kind: 'ferret', ref: 'a' }, raisedBy: 'agent' },
    ];
    const clearer = new AgendaAgentClearer({ agentFerrets: async () => ['a' as FerretId] }, {
      find: async () => ({ rows, next: null }),
      close: async (ref: string) => void closed.push(ref),
    } as never);
    expect(await clearer.preview()).toEqual({ cleared: 1, ferrets: 1 });
    expect(await clearer.clear()).toEqual({ cleared: 1, ferrets: 1 });
    expect(closed).toEqual(['A2']);
  });

  it('M2: a ferret’s OWN ask that names a task is its backlog: a clear dismisses it', async () => {
    const world = build();
    world.ferrets.push('a');
    await world.store.view('a').raise(
      {
        kind: 'task',
        title: 'Mine',
        why: 'about a task',
        about: { kind: 'task', ref: 'F1' },
        from: 'a',
        raisedBy: 'agent',
      },
      { requestId: 'raise:own' as never, raiseKey: 'test:own' },
    );
    expect(await world.clearer.clear()).toEqual({ cleared: 1, ferrets: 1 });
  });

  describe('one ferret that a person stops', () => {
    const NOTE = 'not needed any more: the owner stopped its ferret';

    it('counts its open items, whatever its mode, and changes nothing on a dry run', async () => {
      const world = build();
      await raiseAsk(world.store, 'lead', 'l1');
      await raiseAsk(world.store, 'lead', 'l2');
      await raiseTaskAsk(world.store, 'lead', 'c1');
      await raiseAsk(world.store, 'other', 'o1');
      expect(await world.clearer.ofFerret('lead' as FerretId, { dryRun: true, by: 'host' })).toEqual({
        cleared: 2,
        ferrets: 1,
      });
      expect(await world.clearer.ofFerret('none' as FerretId, { dryRun: true, by: 'host' })).toEqual({
        cleared: 0,
        ferrets: 0,
      });
      expect(world.closed).toEqual([]);
    });

    it('closes each as dismissed, never as an answer, and leaves the task’s ask and other ferrets’ alone', async () => {
      const world = build();
      await raiseAsk(world.store, 'lead', 'l1');
      await raiseTaskAsk(world.store, 'lead', 'c1');
      await raiseAsk(world.store, 'other', 'o1');
      expect(await world.clearer.ofFerret('lead' as FerretId, { dryRun: false, by: 'device:d1' })).toEqual({
        cleared: 1,
        ferrets: 1,
      });
      expect(world.closed).toEqual([
        {
          id: 'A1',
          reason: 'dismissed',
          note: NOTE,
          requestId: 'agenda.stopped:A1',
          by: 'device:d1',
          withItsFerret: true,
        },
      ]);
      expect(await openOn(world, 'lead')).toEqual(['A2']);
      expect(await openOn(world, 'other')).toEqual(['A3']);
    });

    it('a question that is asked with another ferret’s open one is counted and ended too, and one that would not end is an error', async () => {
      const world = build({ standing: { lead: ['A8', 'A9'], other: ['A7'], stuck: ['A6'] }, refuse: ['A6'] });
      await raiseAsk(world.store, 'lead', 'l1');
      const two = { cleared: 3, ferrets: 1 };
      expect(await world.clearer.ofFerret('lead' as FerretId, { dryRun: true, by: 'host' })).toEqual(two);
      expect(world.ended).toEqual([]);
      expect(await world.clearer.ofFerret('lead' as FerretId, { dryRun: false, by: 'host' })).toEqual(two);
      expect(world.ended).toEqual(['A8', 'A9']);
      await expect(world.clearer.ofFerret('stuck' as FerretId, { dryRun: false, by: 'host' })).rejects.toThrow(
        'refused',
      );
    });

    it('an item that stays open is an error, after the others were closed; an unreadable list is one too', async () => {
      const world = build({ refuse: ['A1'], unreadable: ['broken'] });
      await raiseAsk(world.store, 'lead', 'l1');
      await raiseAsk(world.store, 'lead', 'l2');
      await expect(world.clearer.ofFerret('lead' as FerretId, { dryRun: false, by: 'host' })).rejects.toThrow(
        'refused',
      );
      expect(await openOn(world, 'lead')).toEqual(['A1']);
      await expect(world.clearer.ofFerret('broken' as FerretId, { dryRun: true, by: 'host' })).rejects.toThrow(
        'unreadable',
      );
    });

    it('an item that somebody closed in the same moment is no error', async () => {
      const row = { id: 'A1', type: 'agenda', about: { kind: 'ferret', ref: 'lead' }, raisedBy: 'agent' };
      let reads = 0;
      const clearer = new AgendaAgentClearer({ agentFerrets: async () => [] }, {
        find: async () => ({ rows: reads++ === 0 ? [row] : [], next: null }),
        close: async () => {
          throw new Error('it is closed');
        },
      } as never);
      expect(await clearer.ofFerret('lead' as FerretId, { dryRun: false, by: 'host' })).toEqual({
        cleared: 1,
        ferrets: 1,
      });
    });
  });

  it('dismisses every open ask of the agent ferrets as the owner, and counts what actually went', async () => {
    const world = build({ unreadable: ['broken'], refuse: ['A2'] });
    await seed(world);
    expect(await world.clearer.clear()).toEqual({ cleared: 2, ferrets: 2 });
    // The refused ask and the task's ask stay open; the dismissed ones are closed, as the owner's own act.
    expect(await openOn(world, 'a')).toEqual(['A2', 'A3']);
    expect(await openOn(world, 'b')).toEqual([]);
    const shown = await world.store.view('agenda').show('A1' as never);
    expect(shown?.state).toBe('dismissed');
  });

  it('sends each dismissal as the owner, with the clear’s words and a request id made from the ask, so a retry replays', async () => {
    const world = build({ unreadable: ['broken'] });
    await seed(world);
    await world.clearer.clear();
    // A1, A2 (ferret a) and A4 (ferret b): the task's ask (A3) and the unreadable board's (A5) are never touched.
    expect(world.closed.sort((left, right) => left.id.localeCompare(right.id))).toEqual([
      { id: 'A1', reason: 'dismissed', note: CLEARED, requestId: 'agenda.clear:A1', by: 'host' },
      { id: 'A2', reason: 'dismissed', note: CLEARED, requestId: 'agenda.clear:A2', by: 'host' },
      { id: 'A4', reason: 'dismissed', note: CLEARED, requestId: 'agenda.clear:A4', by: 'host' },
    ]);
    // Asked again: those asks are closed, so a second clear finds nothing to dismiss.
    expect(await world.clearer.clear()).toEqual({ cleared: 0, ferrets: 0 });
  });

  it('ends the questions of the agent ferrets that are asked with another ferret’s, and counts what went', async () => {
    const world = build({ standing: { a: ['A8'], b: ['A9'], person: ['A7'] }, refuse: ['A9'] });
    world.ferrets.push('a', 'b');
    expect(await world.clearer.preview()).toEqual({ cleared: 2, ferrets: 2 });
    expect(await world.clearer.clear()).toEqual({ cleared: 1, ferrets: 1 });
    expect(world.ended).toEqual(['A8']);
  });

  it('counts no ferret whose every close was refused', async () => {
    const world = build({ refuse: ['A1'] });
    world.ferrets.push('a');
    await raiseAsk(world.store, 'a', 'a1');
    expect(await world.clearer.clear()).toEqual({ cleared: 0, ferrets: 0 });
  });
});
