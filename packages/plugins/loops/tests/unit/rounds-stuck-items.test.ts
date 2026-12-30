import { describe, expect, test } from 'bun:test';
import { checkItemWords, checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { stuckRunItems } from '../../daemon/lib/items/stuck-run-items.ts';
import { standstillLine, type StuckRun } from '../../daemon/lib/rounds/step-failing.ts';

const stuck = (sinceMs: number, over: Partial<StuckRun> = {}): StuckRun => ({
  task: 'F1',
  generation: 1,
  line: 'Waiting since 4:05 PM: the disk of this computer is nearly full.',
  kind: 'busy',
  cause: 'disk',
  sinceMs,
  lead: 'lead-1',
  startedAt: 500,
  ...over,
});

const agenda = () => {
  const rows = new Map<
    string,
    { id: string; key: string; state: 'open' | 'answered'; reason?: string; raised?: unknown }
  >();
  let n = 0;
  return {
    rows,
    failFind: false,
    asks: {
      find: async function (this: unknown, query: { key?: string; keyPrefix?: string; state?: readonly string[] }) {
        if ((agendaState as { failFind: boolean }).failFind) throw new Error('asks are not there yet');
        return {
          rows: [...rows.values()]
            .filter(
              row =>
                (query.key === undefined || row.key === query.key) &&
                (query.keyPrefix === undefined || row.key.startsWith(query.keyPrefix)) &&
                (query.state === undefined || query.state.includes(row.state)),
            )
            .map(row => ({ id: row.id })),
        };
      },
      show: async (id: string) => {
        const row = [...rows.values()].find(each => each.id === id);
        return row && { raiseKey: row.key, title: (row.raised as { title: string }).title };
      },
      raise: async (input: unknown, options: { raiseKey: string }) => {
        n += 1;
        rows.set(options.raiseKey, { id: `i${String(n)}`, key: options.raiseKey, state: 'open', raised: input });
        return {} as never;
      },
      close: async (id: string, how: { reason: string }) => {
        for (const row of rows.values())
          if (row.id === id) {
            row.state = 'answered';
            row.reason = how.reason;
          }
        return {} as never;
      },
    },
  };
};
let agendaState: ReturnType<typeof agenda>;
const make = () => {
  agendaState = agenda();
  return { a: agendaState, items: stuckRunItems({ asks: () => agendaState.asks as never }) };
};
const ACTIVE = new Set(['F1']);
const states = (a: ReturnType<typeof agenda>) => [...a.rows.values()].map(row => row.state);

describe('what Loops asks the owner about a standstill', () => {
  test('the full disk alone, in plain words, with what to do', async () => {
    const { a, items } = make();
    const line = standstillLine(1000, { kind: 'busy', cause: 'disk' });
    await items.reconcile({ stuck: [stuck(1000, { line, task: 'F123456789' })], recovered: [], active: ACTIVE });
    const raised = [...a.rows.values()][0]?.raised as { title: string; why: string; context: string };
    expect(raised.context).toContain('Free some space on this computer');
    checkItemWords({ title: raised.title, why: raised.why, context: raised.context });
    checkNoticeWords({ title: raised.title, why: raised.why, context: raised.context });
  });

  test('every other one is for the lead of the run: no item', async () => {
    const { a, items } = make();
    const others: Partial<StuckRun>[] = [
      { kind: 'step', cause: undefined },
      { kind: 'lead-record', cause: undefined },
      ...(['load', 'memory', 'daemon-memory'] as const).map(cause => ({ cause })),
    ];
    await items.reconcile({ stuck: others.map(other => stuck(1000, other)), recovered: [], active: ACTIVE });
    expect(a.rows.size).toBe(0);
  });

  test('an item of an older program about another standstill is closed, and the one about the disk stays', async () => {
    const { a, items } = make();
    await a.asks.raise({ title: 'A task has stopped moving' }, { raiseKey: 'loops.stuck:F1:g1:1:1' });
    await a.asks.raise({ title: 'A task waits: the disk is nearly full' }, { raiseKey: 'loops.stuck:F2:g1:1:1' });
    await items.reconcile({ stuck: [], recovered: [], active: new Set(['F1', 'F2']) });
    expect([...a.rows.values()].map(row => [row.state, row.reason])).toEqual([
      ['answered', 'superseded'],
      ['open', undefined],
    ]);
  });
});

describe('one agenda item for a run that stands still', () => {
  test('one item, not raised twice; a restart (a new start time for the same standstill) brings no second while it is open', async () => {
    const { a, items } = make();
    await items.reconcile({ stuck: [stuck(1000)], recovered: [], active: ACTIVE });
    await items.reconcile({ stuck: [stuck(1000)], recovered: [], active: ACTIVE });
    await items.reconcile({ stuck: [stuck(9000)], recovered: [], active: ACTIVE });
    expect(a.rows.size).toBe(1);
    expect(states(a)).toEqual(['open']);
  });

  test('stuck, moves, stuck again = two items, one open; the first closes as withdrawn', async () => {
    const { a, items } = make();
    await items.reconcile({ stuck: [stuck(1000)], recovered: [], active: ACTIVE });
    await items.reconcile({ stuck: [], recovered: ['F1'], active: ACTIVE });
    await items.reconcile({ stuck: [stuck(5000)], recovered: [], active: ACTIVE });
    expect(a.rows.size).toBe(2);
    expect(states(a)).toEqual(['answered', 'open']);
    expect([...a.rows.values()][0]?.reason).toBe('withdrawn');
  });

  test('open item, new daemon, one working step = closed; an empty list alone closes nothing', async () => {
    const { a, items } = make();
    await items.reconcile({ stuck: [stuck(1000)], recovered: [], active: ACTIVE });
    await items.reconcile({ stuck: [], recovered: [], active: ACTIVE });
    expect(states(a)).toEqual(['open']);
    await items.reconcile({ stuck: [], recovered: ['F1'], active: ACTIVE });
    expect(states(a)).toEqual(['answered']);
  });

  test('a look at the agenda that fails loses nothing: the next look closes it', async () => {
    const { a, items } = make();
    await items.reconcile({ stuck: [stuck(1000)], recovered: [], active: ACTIVE });
    a.failFind = true;
    await items.reconcile({ stuck: [], recovered: ['F1'], active: ACTIVE });
    expect(states(a)).toEqual(['open']);
    a.failFind = false;
    await items.reconcile({ stuck: [], recovered: ['F1'], active: ACTIVE });
    expect(states(a)).toEqual(['answered']);
  });

  test('a run that is over closes its item; a list of active runs that could not be read does not', async () => {
    const { a, items } = make();
    await items.reconcile({ stuck: [stuck(1000)], recovered: [], active: ACTIVE });
    await items.reconcile({ stuck: [], recovered: [], active: undefined });
    expect(states(a)).toEqual(['open']);
    await items.reconcile({ stuck: [], recovered: [], active: new Set() });
    expect(states(a)).toEqual(['answered']);
  });
});

describe('the item names the task by its own title', () => {
  const raisedFor = async (run: StuckRun, titleOf: ((task: string) => Promise<string | undefined>) | undefined) => {
    agendaState = agenda();
    const items = stuckRunItems({
      asks: () => agendaState.asks as never,
      ...(titleOf === undefined ? {} : { titleOf }),
    });
    await items.reconcile({ stuck: [run], recovered: [], active: new Set([run.task]) });
    return [...agendaState.rows.values()][0]?.raised as { title: string; why: string; context: string };
  };
  const TITLE = 'Tidy the sign-in page';

  test('it says which task: the title first, never the id, cut at a word', async () => {
    // 19 characters are left for the title next to " waits: the disk is nearly full": cut at a word.
    expect((await raisedFor(stuck(1000), async () => TITLE)).title).toBe(
      'Tidy the sign-in… waits: the disk is nearly full',
    );
    const long = 'Rework the whole sign-in page so that a guest with a pass from last month comes straight in';
    const raised = await raisedFor({ ...stuck(1000), task: 'F123456789' }, async () => long);
    expect(raised.title.length).toBeLessThanOrEqual(50);
    expect(raised.title).not.toContain('F123456789');
    expect(raised.title).toMatch(/… waits: the disk is nearly full$/u);
    checkItemWords({ title: raised.title, why: raised.why, context: raised.context });
    checkNoticeWords({ title: raised.title, why: raised.why, context: raised.context });
  });

  test('no title (none, blank, a Board that is off or throws) leaves the plain sentence', async () => {
    for (const titleOf of [
      undefined,
      async () => undefined,
      async () => '   ',
      async () => {
        throw new Error('the Board is off');
      },
    ])
      expect((await raisedFor(stuck(1000), titleOf)).title).toBe('A task waits: the disk is nearly full');
  });
});
