import { describe, expect, test } from 'bun:test';
import { owedWord, stuckWord } from '../../daemon/lib/items/words.ts';
import { endedLeads } from '../../daemon/lib/rounds/ended-leads.ts';
import type { StuckRun } from '../../daemon/lib/rounds/step-failing.ts';

type Entry = {
  seq: number;
  createdAt: number;
  task: string;
  lead: string;
  recipient: string;
  tries: number;
  sent: boolean;
};
const entry = (over: Partial<Entry> = {}): Entry => ({
  seq: 7,
  createdAt: 1000,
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
  test('an ended lead with a wake that was tried and not delivered is named once for each task, by the first thing that is owed', async () => {
    const found = await endedLeads({
      ledger: ledgerOf([entry({ seq: 9, createdAt: 3000 }), entry({ seq: 8, createdAt: 2000, task: 'F2' }), entry()]),
      ferrets: ferretsOf({ 'lead-1': STOPPED }),
    });
    expect(found.owed).toEqual([
      { task: 'F1', lead: 'lead-1', name: 'Nova', seq: 7, sinceMs: 1000 },
      { task: 'F2', lead: 'lead-1', name: 'Nova', seq: 8, sinceMs: 2000 },
    ]);
    expect(found.unread('F1')).toBe(false);
  });

  test('a running lead and a gone lead are not named; a lead whose record cannot be read is not named, and nothing is known of its task alone', async () => {
    const entries = [
      entry({ lead: 'a', recipient: 'a' }),
      entry({ lead: 'b', recipient: 'b' }),
      entry({ lead: 'c', recipient: 'c', task: 'F3' }),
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
    expect(found.owed).toEqual([]);
    expect([found.unread('F1'), found.unread('F3')]).toEqual([false, true]);
  });

  test('a message for a reviewer, one never tried and one already sent do not count', async () => {
    const found = await endedLeads({
      ledger: ledgerOf([entry({ recipient: 'reviewer-1' }), entry({ tries: 0 }), entry({ sent: true })]),
      ferrets: ferretsOf({ 'lead-1': STOPPED }),
    });
    expect(found.owed).toEqual([]);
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
    expect(found.owed).toEqual([]);
    expect(found.unread('F1')).toBe(true);
  });

  test('a lead that is in no list of all ferrets is gone and not named; of one that is missing while they are read nothing is known', async () => {
    for (const complete of [true, false]) {
      const found = await endedLeads({ ledger: ledgerOf([entry()]), ferrets: ferretsOf({}, complete) });
      expect([found.owed, found.unread('F1')]).toEqual([[], !complete]);
    }
  });
});

describe('what Loops has to say, for the Board to pass on', () => {
  test('a result that waits: the same as long as the same thing is owed, whoever reads it knows whose work it is', () => {
    const owed = { task: 'F1', lead: 'lead-1', name: 'Nova', seq: 7, sinceMs: 1000 };
    const word = owedWord(owed, 2000);
    expect(word).toMatchObject({ task: 'F1', ferret: 'lead-1', key: 'F1:lead-1:7', since: '1970-01-01T00:00:01.000Z' });
    expect(owedWord({ ...owed, seq: 8 }, 2000).key).not.toBe(word.key);
    // Many that waited since long ago start no ferret, at an update too: whoever runs hears them, else they stand on their tasks.
    expect([word, owedWord(owed, 1000 + 61 * 60_000)].map(each => each.startsNobody)).toEqual([undefined, true]);
    expect(word.line).toContain('&F1');
    expect(word.leadLine).toContain('Nova');
    expect(word.leadLine).toContain('you decide');
    expect(word.toRead).toContain('press Resume');
  });

  test('a loop that stands still: its lead hears why and decides, nobody is started, and what no ferret can change goes to the task at once', () => {
    const run: StuckRun = {
      ...{ task: 'F1', generation: 2, kind: 'step', sinceMs: 9000, lead: 'lead-1', from: 1000 },
      line: 'Stuck since 4:05 PM: Ferretry could not carry out a step of this round. It keeps trying by itself.',
    };
    const word = stuckWord(run);
    expect(word).toMatchObject({ key: 'F1:g2:1000', since: '1970-01-01T00:00:01.000Z', startsNobody: true });
    expect(word.forNobody).toBeUndefined();
    for (const text of [word.line, word.leadLine, word.toRead]) expect(text).toContain(run.line);
    expect(word.line).toContain('decide how the work goes on');
    // The same standstill is seen anew after a restart, and is the same thing to say; one after a step that worked is another.
    expect(stuckWord({ ...run, sinceMs: 12_000 }).key).toBe(word.key);
    expect(stuckWord({ ...run, from: 5000 }).key).not.toBe(word.key);
    const noRoom = stuckWord({ ...run, kind: 'busy', cause: 'load' });
    expect(noRoom.forNobody).toBe(true);
    expect(noRoom.what).not.toBe(word.what);
  });
});
