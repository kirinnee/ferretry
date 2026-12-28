import { describe, expect, test } from 'bun:test';
import { checkItemWords, checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { leadEndedItems } from '../../daemon/lib/items/lead-ended-items.ts';
import { endedLeads, leadNow, type EndedLead, type LeadNow } from '../../daemon/lib/rounds/ended-leads.ts';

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
type Rec = { name: string; state: string; stateAt: string } | undefined;
const ferretsOf = (records: Record<string, Rec>, complete = true) => ({
  get: async (id: string) => records[id] as never,
  rosterComplete: async () => complete,
});
const STOPPED = { name: 'Nova', state: 'stopped', stateAt: '1970-01-01T00:00:01.000Z' };

describe('the leads that have ended while their rounds have something to tell them', () => {
  test('an ended lead with a wake that was tried and not delivered is named, with its tasks once each and WHICH end it is', async () => {
    const found = await endedLeads({
      ledger: ledgerOf([entry(), entry({ task: 'F2' }), entry({ task: 'F1' })]),
      ferrets: ferretsOf({ 'lead-1': STOPPED }),
    });
    expect(found.leads).toEqual([{ lead: 'lead-1', name: 'Nova', tasks: ['F1', 'F2'], stop: '1000' }]);
    expect(found.complete).toBe(true);
  });

  test('a running lead and a gone lead are not named; a lead whose record cannot be read is not named and says the look was not complete', async () => {
    const entries = [
      entry({ lead: 'a', recipient: 'a' }),
      entry({ lead: 'b', recipient: 'b' }),
      entry({ lead: 'c', recipient: 'c' }),
    ];
    const found = await endedLeads({
      ledger: ledgerOf(entries),
      ferrets: {
        get: async (id: string) => {
          if (id === 'c') throw new Error('the records are loading');
          return (
            id === 'a' ? { name: 'Ada', state: 'running', stateAt: '1970-01-01T00:00:05.000Z' } : undefined
          ) as never;
        },
        rosterComplete: async () => true,
      },
    });
    expect(found.leads).toEqual([]);
    expect(found.complete).toBe(false);
  });

  test('a message for a reviewer, one never tried and one already sent do not count', async () => {
    const found = await endedLeads({
      ledger: ledgerOf([entry({ recipient: 'reviewer-1' }), entry({ tries: 0 }), entry({ sent: true })]),
      ferrets: ferretsOf({ 'lead-1': STOPPED }),
    });
    expect(found.leads).toEqual([]);
  });

  test('a store that is down names nobody and says it could not look', async () => {
    const found = await endedLeads({
      ledger: {
        pending: async () => {
          throw new Error('down');
        },
      },
      ferrets: ferretsOf({}),
    });
    expect(found).toEqual({ leads: [], complete: false });
  });

  test('where a lead stands: running, stopped at a moment, gone only in a complete roster, otherwise unknown', async () => {
    expect(
      await leadNow(ferretsOf({ x: { name: 'X', state: 'running', stateAt: '1970-01-01T00:00:01.000Z' } }), 'x'),
    ).toEqual({
      state: 'running',
    });
    expect(await leadNow(ferretsOf({ x: STOPPED }), 'x')).toEqual({ state: 'stopped', stop: '1000' });
    expect(await leadNow(ferretsOf({}, true), 'x')).toEqual({ state: 'gone' });
    expect(await leadNow(ferretsOf({}, false), 'x')).toEqual({ state: 'unknown' });
  });
});

/** An in-memory agenda: what was raised, what stands open, what was closed (with its reason). */
const agenda = () => {
  const rows = new Map<
    string,
    {
      id: string;
      key: string;
      state: 'open' | 'answered' | 'dismissed';
      raised: Record<string, unknown>;
      reason?: string;
    }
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
          .map(row => ({ id: row.id, ref: row.id, state: row.state })),
      }),
      /** The owner ANSWERS a reply item (real Asks: state 'answered', no close reason). */
      answer: (itemId: string) => {
        for (const row of rows.values()) if (row.id === itemId) row.state = 'answered';
      },
      dismiss: (itemId: string) => {
        for (const row of rows.values())
          if (row.id === itemId) {
            row.state = 'dismissed';
            row.reason = 'dismissed';
          }
      },
      show: async (itemId: string) => {
        const row = [...rows.values()].find(each => each.id === itemId);
        return row && { raiseKey: row.key, closeReason: row.reason };
      },
      raise: async (input: Record<string, unknown>, options: { raiseKey: string }) => {
        id += 1;
        rows.set(options.raiseKey, { id: `i${String(id)}`, key: options.raiseKey, state: 'open', raised: input });
        return {} as never;
      },
      close: async (itemId: string, how: { reason: string }) => {
        for (const row of rows.values())
          if (row.id === itemId) {
            row.state = 'dismissed';
            row.reason = how.reason;
          }
        return {} as never;
      },
    },
  };
};

describe('one item for each END of a lead', () => {
  const nova = (stop = '1000'): EndedLead => ({ lead: 'lead-1', name: 'Nova', tasks: ['F1', 'F2'], stop });
  let standing: LeadNow = { state: 'stopped', stop: '1000' };
  const make = (a: ReturnType<typeof agenda>, extra: Record<string, unknown> = {}) =>
    leadEndedItems({ asks: () => a.asks as never, leadNow: async () => standing, ...extra });

  test('one item for a lead with two tasks, in plain words, with the way to resume it, and not raised twice for the same end', async () => {
    standing = { state: 'stopped', stop: '1000' };
    const a = agenda();
    const items = make(a);
    await items.reconcile({ leads: [nova()] });
    await items.reconcile({ leads: [nova()] });
    expect(a.rows.size).toBe(1);
    const raised = [...a.rows.values()][0]?.raised as { title: string; why: string; context: string };
    expect(raised.title).toBe('Nova has ended, and 2 tasks are waiting for it');
    expect(raised.why).toBe('Resume Nova so that it gets the result of the last round.');
    expect(raised.context).toContain('The result of the last round waits for it.');
    expect(raised.context).toContain('Open :Nova, then press Resume.');
    expect(raised.context).not.toContain('Send');
  });

  test('the owner reads the item in his words, even for the longest name and the most tasks', async () => {
    standing = { state: 'stopped', stop: '1000' };
    for (const lead of [
      nova(),
      {
        lead: 'lead-2',
        name: 'A-very-long-callsign-that-goes-on-and-on-and-on-and-on-and-on-forever',
        tasks: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'],
        stop: '1000',
      },
    ]) {
      const a = agenda();
      await make(a).reconcile({ leads: [lead] });
      const raised = [...a.rows.values()][0]?.raised as { title: string; why: string; context: string };
      expect(raised).toBeDefined();
      checkItemWords({ title: raised.title, why: raised.why, context: raised.context });
      checkNoticeWords({ title: raised.title, why: raised.why, context: raised.context });
    }
  });

  test('a restart that could not read the lead closes nothing and brings nothing twice; the item is still there afterwards', async () => {
    standing = { state: 'stopped', stop: '1000' };
    const a = agenda();
    const items = make(a);
    await items.reconcile({ leads: [nova()] });
    standing = { state: 'unknown' };
    await items.reconcile({ leads: [] });
    expect([...a.rows.values()].map(row => row.state)).toEqual(['open']);
    standing = { state: 'stopped', stop: '1000' };
    await items.reconcile({ leads: [nova()] });
    expect(a.rows.size).toBe(1);
    expect([...a.rows.values()].map(row => row.state)).toEqual(['open']);
  });

  test('ended, resumed, ended again = two items, the first closed as withdrawn and only the second open', async () => {
    standing = { state: 'stopped', stop: '1000' };
    const a = agenda();
    const items = make(a);
    await items.reconcile({ leads: [nova('1000')] });
    standing = { state: 'running' };
    await items.reconcile({ leads: [] });
    standing = { state: 'stopped', stop: '2000' };
    await items.reconcile({ leads: [nova('2000')] });
    const rows = [...a.rows.values()];
    expect(rows.map(row => row.key)).toEqual(['loops.lead-ended:lead-1:1000:1', 'loops.lead-ended:lead-1:2000:1']);
    expect(rows.map(row => row.state)).toEqual(['dismissed', 'open']);
    expect(rows[0]?.reason).toBe('withdrawn');
  });

  test('nothing waits any more: a COMPLETE look that does not name the lead closes the item; a look that could not finish does not', async () => {
    standing = { state: 'stopped', stop: '1000' };
    const a = agenda();
    const items = make(a);
    await items.reconcile({ leads: [nova()], complete: true });
    await items.reconcile({ leads: [], complete: false });
    expect([...a.rows.values()].map(row => row.state)).toEqual(['open']);
    await items.reconcile({ leads: [], complete: true });
    expect([...a.rows.values()].map(row => row.state)).toEqual(['dismissed']);
  });

  test('an item Loops withdrew itself comes again as the next number when the same end waits again; one the owner put away does not', async () => {
    standing = { state: 'stopped', stop: '1000' };
    const a = agenda();
    const items = make(a);
    await items.reconcile({ leads: [nova()], complete: true });
    await items.reconcile({ leads: [], complete: true });
    expect([...a.rows.values()].map(row => row.state)).toEqual(['dismissed']);
    await items.reconcile({ leads: [nova()], complete: true });
    expect([...a.rows.keys()]).toEqual(['loops.lead-ended:lead-1:1000:1', 'loops.lead-ended:lead-1:1000:2']);
    expect([...a.rows.values()].map(row => row.state)).toEqual(['dismissed', 'open']);
    // the owner puts the second away: never again for this end, even when it is named again
    a.asks.dismiss([...a.rows.values()][1]?.id ?? '');
    await items.reconcile({ leads: [nova()], complete: true });
    expect(a.rows.size).toBe(2);
  });

  test('an item the owner ANSWERED ends it: the same end named again brings no second', async () => {
    standing = { state: 'stopped', stop: '1000' };
    const a = agenda();
    const items = make(a);
    await items.reconcile({ leads: [nova()], complete: true });
    a.asks.answer([...a.rows.values()][0]?.id ?? '');
    for (let look = 0; look < 3; look += 1) await items.reconcile({ leads: [nova()], complete: true });
    expect(a.rows.size).toBe(1);
    expect([...a.rows.values()].map(row => row.state)).toEqual(['answered']);
  });

  test('it closes when the lead is gone', async () => {
    standing = { state: 'stopped', stop: '1000' };
    const a = agenda();
    const items = make(a);
    await items.reconcile({ leads: [nova()] });
    standing = { state: 'gone' };
    await items.reconcile({ leads: [] });
    expect([...a.rows.values()].map(row => row.state)).toEqual(['dismissed']);
  });

  test('the Board that answers "asked" or "running" holds the item: none of ours is raised, an open one is closed', async () => {
    standing = { state: 'stopped', stop: '1000' };
    const a = agenda();
    const asked: string[] = [];
    await make(a).reconcile({ leads: [nova()] });
    expect(a.rows.size).toBe(1);
    const items = make(a, {
      askToStart: async (need: { lead: string; tasks: string[]; why: string }) => {
        asked.push(`${need.lead}:${need.tasks.join(',')}:${need.why}`);
        return 'asked';
      },
    });
    await items.reconcile({ leads: [nova()] });
    expect(asked).toEqual(['lead-1:F1,F2:The rounds of F1, F2 wait.']);
    expect([...a.rows.values()].map(row => row.state)).toEqual(['dismissed']);
  });

  test('a Board that throws leaves our sentence and the page link standing', async () => {
    standing = { state: 'stopped', stop: '1000' };
    const a = agenda();
    const warnings: string[] = [];
    const items = make(a, {
      askToStart: async () => {
        throw new Error('not built');
      },
      warn: (what: string) => warnings.push(what),
    });
    await items.reconcile({ leads: [nova()] });
    expect(a.rows.size).toBe(1);
    expect(warnings).toEqual(['the press to start an ended lead could not be asked for']);
  });

  test('without the agenda nothing happens, and a second lead is its own item', async () => {
    standing = { state: 'stopped', stop: '1000' };
    await leadEndedItems({ asks: () => undefined, leadNow: async () => standing }).reconcile({ leads: [nova()] });
    const a = agenda();
    await make(a).reconcile({ leads: [nova(), { lead: 'lead-2', name: 'Ada', tasks: ['F3'], stop: '7' }] });
    expect([...a.rows.keys()].sort()).toEqual(['loops.lead-ended:lead-1:1000:1', 'loops.lead-ended:lead-2:7:1']);
  });
});

describe('the ended-lead item names its one task by its own title', () => {
  const raisedFor = async (lead: EndedLead, titleOf?: (task: string) => Promise<string | undefined>) => {
    const a = agenda();
    await leadEndedItems({
      asks: () => a.asks as never,
      leadNow: async () => ({ state: 'stopped', stop: '1000' }),
      ...(titleOf === undefined ? {} : { titleOf }),
    }).reconcile({ leads: [lead] });
    return [...a.rows.values()][0]?.raised as { title: string; why: string; context: string };
  };
  const one: EndedLead = { lead: 'lead-1', name: 'Nova', tasks: ['F1'], stop: '1000' };

  test('one task: its title first, then that its lead ended; several tasks are counted as before', async () => {
    const raised = await raisedFor(one, async () => 'Tidy the sign-in page');
    expect(raised.title).toBe('Tidy the sign-in page waits: Nova has ended');
    checkItemWords({ title: raised.title, why: raised.why, context: raised.context });
    checkNoticeWords({ title: raised.title, why: raised.why, context: raised.context });
    expect((await raisedFor({ ...one, tasks: ['F1', 'F2'] }, async () => 'Tidy the sign-in page')).title).toBe(
      'Nova has ended, and 2 tasks are waiting for it',
    );
  });

  test('a long title and a long callsign still make a title of at most 50 characters the owner can read', async () => {
    const lead: EndedLead = { ...one, name: 'A-very-long-callsign-that-goes-on-and-on-and-on', tasks: ['F123456789'] };
    const raised = await raisedFor(lead, async () => 'Rework the whole sign-in page for a guest with a pass');
    expect(raised.title.length).toBeLessThanOrEqual(50);
    expect(raised.title).not.toContain('F123456789');
    checkItemWords({ title: raised.title, why: raised.why, context: raised.context });
    checkNoticeWords({ title: raised.title, why: raised.why, context: raised.context });
  });

  test('no title (none, blank, a Board that is off or throws) leaves the plain sentence', async () => {
    for (const titleOf of [
      undefined,
      async () => undefined,
      async () => '  ',
      async () => {
        throw new Error('the Board is off');
      },
    ])
      expect((await raisedFor(one, titleOf)).title).toBe('Nova has ended, and its task is waiting for it');
  });
});

describe('a title cut very short still says which task, and a callsign with no room for it says the plain sentence', () => {
  const lead = (name: string): EndedLead => ({ lead: 'lead-1', name, tasks: ['F1'], stop: '1000' });
  const raisedFor = async (name: string, title: string) => {
    const a = agenda();
    await leadEndedItems({
      asks: () => a.asks as never,
      leadNow: async () => ({ state: 'stopped', stop: '1000' }),
      titleOf: async () => title,
    }).reconcile({ leads: [lead(name)] });
    return [...a.rows.values()][0]?.raised as { title: string; why: string; context: string };
  };
  const LONG = 'Rework the whole sign-in page so that a guest with a pass comes straight in';

  test('the least room (12 characters for the title) keeps its first words and the whole sentence after them', async () => {
    // ' waits: <callsign> has ended' leaves 12 characters of 50 for a callsign of 20 letters.
    const name = 'Aurora-the-long-name';
    expect(name).toHaveLength(20);
    const raised = await raisedFor(name, LONG);
    expect(raised.title).toBe(`Rework the… waits: ${name} has ended`);
    expect(raised.title.length).toBeLessThanOrEqual(50);
    checkItemWords({ title: raised.title, why: raised.why, context: raised.context });
    checkNoticeWords({ title: raised.title, why: raised.why, context: raised.context });
  });

  test('one letter more of callsign and the title would name nothing: the plain sentence, itself a whole sentence', async () => {
    const name = 'Aurora-the-long-names';
    const raised = await raisedFor(name, LONG);
    expect(raised.title).toBe(`${name} has ended, and its task is…`);
    expect(raised.title.length).toBeLessThanOrEqual(50);
    checkItemWords({ title: raised.title, why: raised.why, context: raised.context });
    checkNoticeWords({ title: raised.title, why: raised.why, context: raised.context });
  });

  test('a single word as long as a line is cut where it stands, and the sentence after it is whole', async () => {
    const raised = await raisedFor('Nova', 'Reconfiguration-of-the-sign-in-page-for-visiting-guests-and-their-passes');
    expect(raised.title.length).toBeLessThanOrEqual(50);
    expect(raised.title).toBe('Reconfiguration-of-the-sign… waits: Nova has ended');
  });
});
