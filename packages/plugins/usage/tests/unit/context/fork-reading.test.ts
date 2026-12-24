/**
 * A FORK reads whole when its copied part is named by its `spendFrom` boundary and it still sits in that conversation: Ferrets then
 * counts ONE transcript for it, and Usage counts only what was written after the boundary. Given a second conversation (a fresh one
 * in place) it is partial again. The copied part belongs to the source ferret and is never counted twice. Fixture values only.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { ok } from '@ferretry/std';
import { FoldReads, type FoldStore, generationKey } from '../../../daemon/lib/context/fold-reads.ts';
import type { FerretFold, LoginTimeline } from '../../../daemon/lib/context/fold-state.ts';
import { SessionSpendReader } from '../../../daemon/lib/context/session-spend.ts';
import { CATALOG, T0, usage } from '../../support/context-fixtures.ts';

const FORK = 'fork' as FerretId;
const HOUR = 3_600_000;
const SUMMARY = {
  id: FORK,
  name: 'fork',
  harness: 'claude-code',
  state: 'working',
  login: 'login-a',
} as unknown as FerretSummary;

function reading(transcripts: number) {
  const stored = new Map<string, FerretFold>();
  const store: FoldStore = {
    read: async ferret => stored.get(ferret),
    write: async (ferret, fold) => void stored.set(ferret, JSON.parse(JSON.stringify(fold)) as FerretFold),
  };
  const timeline = async (): Promise<LoginTimeline> => ({ first: 'login-a', moves: [], transcripts });
  const copied = usage(1_000, { messageId: 'copied' });
  const own = usage(3_000, { messageId: 'own' });
  const reads = new FoldReads({
    logins: timeline,
    events: async (_ferret, options) =>
      ok({
        v: 1,
        // The boundary sits between the copied call and the fork's own.
        spendFromOffset: 2_000_000,
        file: 'fork-conversation',
        checkpoint: 'prefix',
        from: options.from ?? 0,
        end: 100,
        size: 100,
        events: (options.from ?? 0) === 0 ? [copied, own] : [],
      }),
    store,
    nowMs: () => T0 + 24 * HOUR,
    yieldToLoop: async () => undefined,
    pageBytes: 100,
  });
  const reader = new SessionSpendReader({
    reads,
    list: async () => [SUMMARY],
    rates: async () => CATALOG,
    nowMs: () => T0 + 24 * HOUR,
    yieldToLoop: async () => undefined,
  });
  return {
    generation: async () => generationKey(await timeline()),
    read: async () => {
      for (let asks = 0; asks < 4; asks += 1) {
        reader.spend([FORK]);
        for (let rounds = 0; rounds < 2_000 && reader.busy; rounds += 1) await new Promise(r => setTimeout(r, 0));
        const answer = reader.spend([FORK]).get(FORK);
        if (answer?.status !== 'pending') return answer;
      }
      return reader.spend([FORK]).get(FORK);
    },
  };
}

describe('a fork read by the real Usage reader', () => {
  test('one transcript: read whole, its own call counted and the copied part not', async () => {
    const answer = await reading(1).read();
    expect(answer).toMatchObject({ status: 'read', calls: 1 });
  });

  test('a second conversation: partial again, with the reason', async () => {
    const answer = await reading(2).read();
    expect(answer).toMatchObject({ status: 'partial', calls: 1 });
    expect(answer && 'note' in answer ? answer.note : '').toContain(
      'an earlier conversation of this ferret is not counted',
    );
  });
});
