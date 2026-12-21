import { describe, expect, test } from 'bun:test';
import { callProblems, gapsOf, holdProblems, timeCallsSync } from '@ferretry/std/testing/gaps';
import { ok } from '@ferretry/std';
import type { FerretFold } from '../../../daemon/lib/context/fold-state.ts';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';
import { SessionSpendReader } from '../../../daemon/lib/context/session-spend.ts';
import { CATALOG, message, T0, usage } from '../../support/context-fixtures.ts';

const MiB = 1024 * 1024;

// What a list of sessions waits for when it asks for their spend: nothing. The answer's wording and numbers are
// tests/unit/context/session-spend.test.ts; this file holds only the time and the event loop, on 60 sessions, one of them 200 MB.

const sessions = Array.from({ length: 60 }, (_, n) => `s${String(n)}`);

const readerOver = (events: FoldReadsEvents) => {
  const kept = new Map<string, FerretFold>();
  const nowMs = (): number => T0;
  const yieldToLoop = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 0));
  const reads = new FoldReads({
    events,
    store: {
      read: async ferret => kept.get(ferret),
      write: async (ferret, fold) => void kept.set(ferret, JSON.parse(JSON.stringify(fold)) as FerretFold),
    },
    nowMs,
    yieldToLoop,
    pageBytes: 4 * MiB,
  });
  return new SessionSpendReader({
    reads,
    list: async () => [],
    rates: async () => CATALOG,
    nowMs,
    yieldToLoop,
  });
};

type FoldReadsEvents = ConstructorParameters<typeof FoldReads>[0]['events'];

/** The 'big' ferret is a 200 MB transcript, every other one 16 MiB: a turn in every 4 MiB page. */
const bigTranscript: FoldReadsEvents = async (ferret, options) => {
  const size = (ferret === 'big' ? 200 : 16) * MiB;
  const from = options.from ?? 0;
  const end = Math.min(size, from + (options.maxBytes ?? 0));
  const page = Math.floor(from / (4 * MiB));
  return ok({
    v: 1,
    spendFromOffset: 0,
    file: 'f',
    from,
    end,
    size,
    events: end > from ? [message(page, 'user', 10), usage(page + 1, { messageId: `m${String(page)}` })] : [],
  });
};

describe('usage context: session spend never waits and never holds the loop', () => {
  test('a call for 60 sessions is answered in milliseconds, whatever the transcripts are doing', () => {
    // A transcript that never answers: the call must not wait for it.
    const stuck: FoldReadsEvents = () => new Promise<never>(() => undefined);
    const { durations, last } = timeCallsSync(() => readerOver(stuck).spend(sessions));
    expect(last.size).toBe(60);
    expect(callProblems(durations, 25)).toEqual([]);
  });

  test('reading all 61 transcripts in the background holds the event loop for no more than a slice', async () => {
    const reader = readerOver(bigTranscript);
    const asked = [...sessions, 'big'];
    const run = await gapsOf(async () => {
      reader.spend(asked);
      for (let rounds = 0; rounds < 100_000 && reader.busy; rounds += 1)
        await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(holdProblems(run.gaps, 50)).toEqual([]);
    expect([...reader.spend(asked).values()].every(entry => entry.status === 'read')).toBe(true);
  }, 120_000);
});
