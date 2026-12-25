import { describe, expect, test } from 'bun:test';
import { leadEndedItems, leadEndedSentence } from '../../daemon/lib/items/lead-ended-items.ts';
import { endedLeads } from '../../daemon/lib/rounds/ended-leads.ts';

type Entry = { task: string; lead: string; recipient: string; tries: number; sent: boolean };
const entry = (over: Partial<Entry> = {}): Entry => ({
  task: 'F1',
  lead: 'lead-1',
  recipient: 'lead-1',
  tries: 1,
  sent: false,
  ...over,
});
const ledgerOf = (entries: Entry[]) => ({ pending: async () => entries as never });
const ferretsOf = (records: Record<string, { name: string; state: string } | undefined>) => ({
  get: async (id: string) => records[id] as never,
});

describe('the leads that have ended while their rounds have something to tell them', () => {
  test('an ended lead with a wake that was tried and not delivered is named, with its tasks once each', async () => {
    const list = await endedLeads({
      ledger: ledgerOf([entry(), entry({ task: 'F2' }), entry({ task: 'F1' })]),
      ferrets: ferretsOf({ 'lead-1': { name: 'Nova', state: 'stopped' } }),
    });
    expect(list).toEqual([{ lead: 'lead-1', name: 'Nova', tasks: ['F1', 'F2'] }]);
  });

  test('a running lead, a gone lead and a lead whose record cannot be read are not named', async () => {
    const entries = [
      entry({ lead: 'a', recipient: 'a' }),
      entry({ lead: 'b', recipient: 'b' }),
      entry({ lead: 'c', recipient: 'c' }),
    ];
    const list = await endedLeads({
      ledger: ledgerOf(entries),
      ferrets: {
        get: async (id: string) => {
          if (id === 'c') throw new Error('the records are loading');
          return (id === 'a' ? { name: 'Ada', state: 'running' } : undefined) as never;
        },
      },
    });
    expect(list).toEqual([]);
  });

  test('a message for a reviewer, one never tried and one already sent do not count', async () => {
    const list = await endedLeads({
      ledger: ledgerOf([entry({ recipient: 'reviewer-1' }), entry({ tries: 0 }), entry({ sent: true })]),
      ferrets: ferretsOf({ 'lead-1': { name: 'Nova', state: 'stopped' } }),
    });
    expect(list).toEqual([]);
  });

  test('a store that is down names nobody', async () => {
    const list = await endedLeads({
      ledger: {
        pending: async () => {
          throw new Error('down');
        },
      },
      ferrets: ferretsOf({}),
    });
    expect(list).toEqual([]);
  });
});

/** An in-memory agenda: what was raised, what stands open, what was closed. */
const agenda = () => {
  const rows = new Map<
    string,
    { id: string; key: string; state: 'open' | 'answered'; raised: Record<string, unknown> }
  >();
  let id = 0;
  return {
    rows,
    asks: {
      find: async (query: { key?: string; keyPrefix?: string; state?: readonly string[] }) => ({
        rows: [...rows.values()]
          .filter(
            row =>
              (query.key === undefined || row.key === query.key) &&
              (query.keyPrefix === undefined || row.key.startsWith(query.keyPrefix)),
          )
          .filter(row => query.state === undefined || query.state.includes(row.state))
          .map(row => ({ id: row.id, ref: row.id })),
      }),
      show: async (itemId: string) =>
        [...rows.values()].find(row => row.id === itemId) && {
          raiseKey: [...rows.values()].find(row => row.id === itemId)?.key,
        },
      raise: async (input: Record<string, unknown>, options: { raiseKey: string }) => {
        id += 1;
        rows.set(options.raiseKey, { id: `i${String(id)}`, key: options.raiseKey, state: 'open', raised: input });
        return {} as never;
      },
      close: async (itemId: string) => {
        for (const row of rows.values()) if (row.id === itemId) row.state = 'answered';
        return {} as never;
      },
    },
  };
};

describe('one item for each ended lead', () => {
  const nova = { lead: 'lead-1', name: 'Nova', tasks: ['F1', 'F2'] };

  test('one item for a lead with two tasks, with the sentence and the page of the ferret, and not raised twice', async () => {
    const a = agenda();
    const items = leadEndedItems({ asks: () => a.asks as never });
    await items.reconcile([nova]);
    await items.reconcile([nova]);
    expect(a.rows.size).toBe(1);
    const raised = [...a.rows.values()][0]?.raised as { title: string; why: string; context: string };
    expect(raised.title).toBe('Nova has ended');
    expect(raised.why).toBe(leadEndedSentence('Nova'));
    expect(raised.context).toContain('the rounds of F1, F2');
    expect(raised.context).toContain('Open :Nova and press Resume.');
    expect(raised.context).not.toContain('Send');
  });

  test('it closes by itself when the lead is no longer in the list (it runs again, or nothing is owed)', async () => {
    const a = agenda();
    const items = leadEndedItems({ asks: () => a.asks as never });
    await items.reconcile([nova]);
    await items.reconcile([]);
    expect([...a.rows.values()].map(row => row.state)).toEqual(['answered']);
  });

  test('the Board that answers "asked" or "running" holds the item: none of ours is raised, an open one is closed', async () => {
    const a = agenda();
    const asked: string[] = [];
    const mine = leadEndedItems({ asks: () => a.asks as never });
    await mine.reconcile([nova]);
    expect(a.rows.size).toBe(1);
    const items = leadEndedItems({
      asks: () => a.asks as never,
      askToStart: async need => {
        asked.push(`${need.lead}:${need.tasks.join(',')}:${need.why}`);
        return 'asked';
      },
    });
    await items.reconcile([nova]);
    expect(asked).toEqual(['lead-1:F1,F2:The rounds of F1, F2 wait.']);
    expect([...a.rows.values()].map(row => row.state)).toEqual(['answered']);
  });

  test('a Board that throws leaves our sentence and the page link standing', async () => {
    const a = agenda();
    const warnings: string[] = [];
    const items = leadEndedItems({
      asks: () => a.asks as never,
      askToStart: async () => {
        throw new Error('not built');
      },
      warn: what => warnings.push(what),
    });
    await items.reconcile([nova]);
    expect(a.rows.size).toBe(1);
    expect(warnings).toEqual(['the press to start an ended lead could not be asked for']);
  });

  test('without the agenda nothing happens, and a second lead is its own item', async () => {
    await leadEndedItems({ asks: () => undefined }).reconcile([nova]);
    const a = agenda();
    const items = leadEndedItems({ asks: () => a.asks as never });
    await items.reconcile([nova, { lead: 'lead-2', name: 'Ada', tasks: ['F3'] }]);
    expect([...a.rows.keys()].sort()).toEqual(['loops.lead-ended:lead-1', 'loops.lead-ended:lead-2']);
  });
});
