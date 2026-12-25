import { expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import type { FerretFold } from '../../../daemon/lib/context/fold-state.ts';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';
import { SessionSpendReader } from '../../../daemon/lib/context/session-spend.ts';
import { CATALOG, message, T0, usage } from '../../support/context-fixtures.ts';

type Events = ConstructorParameters<typeof FoldReads>[0]['events'];

/** A computer clock set BACK: a time that lies in the future is OLD, so the figure is asked for again, not held until the clock catches up. */
test('R1-1 (a): the clock is set back an hour: the figure of a running ferret is read again within the ordinary wait', async () => {
  let now = T0 * 1000;
  let reads = 0;
  const kept = new Map<string, FerretFold>();
  const events: Events = async (_ferret, options) => {
    reads += 1;
    const from = options.from ?? 0;
    return ok({
      v: 1,
      spendFromOffset: 0,
      file: 'f',
      from,
      end: from,
      size: from,
      events: from === 0 ? [message(1, 'user', 10), usage(2, { messageId: 'm1' })] : [],
    });
  };
  const yieldToLoop = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 0));
  const readsOf = new FoldReads({
    events,
    store: {
      read: async ferret => kept.get(ferret),
      write: async (ferret, fold) => void kept.set(ferret, JSON.parse(JSON.stringify(fold)) as FerretFold),
    },
    nowMs: () => now,
    yieldToLoop,
    pageBytes: 1024 * 1024,
  });
  const reader = new SessionSpendReader({
    reads: readsOf,
    list: async () => [],
    rates: async () => CATALOG,
    nowMs: () => now,
    yieldToLoop,
  });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 60; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
  };
  reader.spend(['s'], undefined, { first: true });
  await settle();
  const before = reads;
  expect(before).toBeGreaterThan(0);
  now -= 3_600_000;
  reader.spend(['s'], undefined, { first: true });
  await settle();
  expect(reads).toBeGreaterThan(before);
});
