import { describe, expect, test } from 'bun:test';
import { checkItemWords, checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { stuckRunItems } from '../../daemon/lib/items/stuck-run-items.ts';
import { standstillLine, type StuckRun } from '../../daemon/lib/rounds/step-failing.ts';

const stuck = (sinceMs: number, over: Partial<StuckRun> = {}): StuckRun => ({
  task: 'F1',
  generation: 1,
  line: 'Stuck since 4:05 PM: Ferretry could not carry out a step of this round. It keeps trying by itself.',
  kind: 'step',
  sinceMs,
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
        return row && { raiseKey: row.key };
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

describe('the owner reads every standstill item in his words', () => {
  test('each kind and each cause, with the longest task name and the longest line', async () => {
    const lines = [
      standstillLine(1000, { kind: 'step' }),
      standstillLine(1000, { kind: 'lead-record' }),
      standstillLine(1000, { kind: 'busy', cause: 'load' }),
      standstillLine(1000, { kind: 'busy', cause: 'memory' }),
      standstillLine(1000, { kind: 'busy', cause: 'daemon-memory' }),
      standstillLine(1000, { kind: 'busy', cause: 'disk' }),
    ];
    const runs: StuckRun[] = [
      stuck(1000, { kind: 'step', line: lines[0] }),
      stuck(1000, { kind: 'lead-record', line: lines[1] }),
      stuck(1000, { kind: 'busy', cause: 'load', line: lines[2] }),
      stuck(1000, { kind: 'busy', cause: 'memory', line: lines[3] }),
      stuck(1000, { kind: 'busy', cause: 'daemon-memory', line: lines[4] }),
      stuck(1000, { kind: 'busy', cause: 'disk', line: lines[5], task: 'F123456789' }),
    ];
    for (const run of runs) {
      const { a, items } = make();
      await items.reconcile({ stuck: [run], recovered: [], active: new Set([run.task]) });
      const raised = [...a.rows.values()][0]?.raised as { title: string; why: string; context: string };
      expect(raised).toBeDefined();
      checkItemWords({ title: raised.title, why: raised.why, context: raised.context });
      checkNoticeWords({ title: raised.title, why: raised.why, context: raised.context });
    }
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
