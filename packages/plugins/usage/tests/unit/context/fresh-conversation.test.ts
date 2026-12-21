/**
 * A FRESH CONVERSATION IN PLACE keeps the ferret's id but replaces its transcript, and the fold cannot carry the old one
 * across (it is read by cursor into ONE file). What the session spent before is then NOT in its figures, and it must say so:
 * the session reads as partial with the reason, never as a fully read session that quietly lost its earlier charges.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import { err, ok } from '@ferretry/std';
import { buildLiveCost } from '../../../daemon/lib/context/live-cost.ts';
import { FoldReads, type FoldStore } from '../../../daemon/lib/context/fold-reads.ts';
import type { FerretFold } from '../../../daemon/lib/context/fold-state.ts';
import { SessionSpendReader } from '../../../daemon/lib/context/session-spend.ts';
import { CATALOG, T0, usage } from '../../support/context-fixtures.ts';

const NAME = 'wren' as FerretId;
const HOUR = 3_600_000;
const SUMMARY = {
  id: NAME,
  name: 'wren',
  harness: 'claude-code',
  state: 'working',
  login: 'login-a',
} as unknown as FerretSummary;

interface Conversation {
  readonly file: string;
  readonly checkpoint: string;
  readonly events: readonly ContextEvent[];
}

class World {
  now = T0 + 24 * HOUR;
  conversation: Conversation = {
    file: 'conversation-1',
    checkpoint: 'prefix-1',
    events: [usage(T0 / 1000 + 23 * 3_600, { messageId: 'a' }), usage(T0 / 1000 + 23 * 3_600 + 60, { messageId: 'b' })],
  };
  readonly stored = new Map<string, FerretFold>();
  readonly store: FoldStore = {
    read: async ferret => this.stored.get(ferret),
    write: async (ferret, fold) => void this.stored.set(ferret, JSON.parse(JSON.stringify(fold)) as FerretFold),
  };
  readonly reads = new FoldReads({
    events: async (_ferret, options) => {
      if (options.checkpoint !== undefined && options.checkpoint !== this.conversation.checkpoint)
        return err({ code: 'log_cursor_stale', message: 'another transcript' });
      const from = options.from ?? 0;
      return ok({
        v: 1,
        spendFromOffset: 0,
        file: this.conversation.file,
        checkpoint: this.conversation.checkpoint,
        from,
        end: 100,
        size: 100,
        events: from === 0 ? [...this.conversation.events] : [],
      });
    },
    store: this.store,
    nowMs: () => this.now,
    yieldToLoop: async () => undefined,
    pageBytes: 100,
  });
  readonly reader = new SessionSpendReader({
    reads: this.reads,
    list: async () => [SUMMARY],
    rates: async () => CATALOG,
    nowMs: () => this.now,
    yieldToLoop: async () => undefined,
  });
  /** Asks until the reader has an answer: a transcript that changed under a read drops that read, and the next ask reads again. */
  async read() {
    for (let asks = 0; asks < 4; asks += 1) {
      this.reader.spend([NAME]);
      for (let rounds = 0; rounds < 2_000 && this.reader.busy; rounds += 1)
        await new Promise(resolve => setTimeout(resolve, 0));
      const answer = this.reader.spend([NAME]).get(NAME);
      if (answer?.status !== 'pending') return answer;
    }
    return this.reader.spend([NAME]).get(NAME);
  }
  /** What the live cost says of the session now, session and aggregate. */
  cost() {
    return buildLiveCost({
      ferrets: [SUMMARY],
      spend: this.reader.spend([NAME]),
      windowsOf: key => this.reader.windowsOf(key),
      nowMs: this.now,
      mayRead: () => true,
    });
  }
  /** The ferret starts a fresh conversation in place: the same id, another transcript with one call. */
  startFresh(): void {
    this.conversation = {
      file: 'conversation-2',
      checkpoint: 'prefix-2',
      events: [usage(T0 / 1000 + 24 * 3_600 - 60, { messageId: 'c' })],
    };
    this.now += 2 * HOUR;
  }
}

describe('a fresh conversation in place after known spend', () => {
  test('is a whole read before the transcript changes, and says it is incomplete after, with the reason', async () => {
    // Arrange
    const w = new World();
    expect(await w.read()).toMatchObject({ status: 'read', calls: 2 });
    expect(w.cost().coverage.partial).toBe(0);

    // Act
    w.startFresh();
    const after = await w.read();

    // Assert
    expect(after).toMatchObject({ status: 'partial', calls: 1 });
    expect(after && 'note' in after ? after.note : '').toContain(
      'an earlier conversation of this ferret is not counted',
    );
  });

  test('carries that into the session and the aggregate totals: partial coverage, a floor, and the sentence that says why', async () => {
    // Arrange
    const w = new World();
    await w.read();
    w.startFresh();
    await w.read();

    // Act
    const cost = w.cost();

    // Assert
    expect(cost.coverage).toMatchObject({ sessions: 1, read: 1, partial: 1 });
    expect(cost.coverage.why).toContain('partly read');
    expect(cost.sessions[0]).toMatchObject({ status: 'partial', total: { calls: 1 } });
    expect(cost.sessions[0]?.note).toContain('an earlier conversation of this ferret is not counted');
  });

  test('stays incomplete on later reads of the same new transcript (it is not forgotten once read)', async () => {
    const w = new World();
    await w.read();
    w.startFresh();
    await w.read();
    w.now += 2 * HOUR;

    expect(await w.read()).toMatchObject({ status: 'partial', calls: 1 });
  });

  test('a ferret whose transcript never changed is never marked', async () => {
    const w = new World();
    await w.read();
    w.now += 2 * HOUR;

    expect(await w.read()).toMatchObject({ status: 'read', calls: 2 });
  });
});
