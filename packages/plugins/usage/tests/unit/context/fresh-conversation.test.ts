/**
 * A FRESH CONVERSATION IN PLACE keeps the ferret's id but replaces its transcript, and the fold cannot carry the old one
 * across (it is read by cursor into ONE file). What the session spent before is then NOT in its figures, and it must say so:
 * the session reads as partial with the reason, never as a fully read session that quietly lost its earlier charges.
 *
 * The reason comes from Ferrets' durable launch records (how many conversations they name), not from what a disposable fold
 * happens to remember, so it holds for a cold cache, after a daemon restart and for a recompute (`fresh`).
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import { err, ok } from '@ferretry/std';
import { buildLiveCost } from '../../../daemon/lib/context/live-cost.ts';
import { FoldReads, type FoldStore, generationKey } from '../../../daemon/lib/context/fold-reads.ts';
import type { FerretFold, LoginTimeline } from '../../../daemon/lib/context/fold-state.ts';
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
  /** How many conversations the ferret's launch records name. */
  transcripts = 1;
  /** What the launch history answers: each read of it takes the next entry (the last one repeats); `'unreadable'` is no answer. */
  history: ('unreadable' | number | LoginTimeline)[] = [];
  samples = 0;
  stored = new Map<string, FerretFold>();
  readonly store: FoldStore = {
    read: async ferret => this.stored.get(ferret),
    write: async (ferret, fold) => void this.stored.set(ferret, JSON.parse(JSON.stringify(fold)) as FerretFold),
  };
  /** The launch history now, as Ferrets answers it (each ask takes the next `history` entry). */
  readonly timeline = async (): Promise<LoginTimeline | undefined> => {
    const step = this.history[Math.min(this.samples, this.history.length - 1)];
    this.samples += 1;
    if (step === 'unreadable') return undefined;
    if (typeof step === 'object') return step;
    return { first: 'login-a', moves: [], transcripts: step ?? this.transcripts };
  };
  /** The generation of the launch evidence the cost route passes with every ask. */
  async generations(): Promise<ReadonlyMap<string, string>> {
    return new Map([[NAME as string, generationKey(await this.timeline())]]);
  }
  readonly reads = new FoldReads({
    logins: async () => await this.timeline(),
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
  /** The ferret starts a fresh conversation in place: the same id, another transcript with one call, and a launch record. */
  startFresh(): void {
    this.transcripts = 2;
    this.conversation = {
      file: 'conversation-2',
      checkpoint: 'prefix-2',
      events: [usage(T0 / 1000 + 24 * 3_600 - 60, { messageId: 'c' })],
    };
    this.now += 2 * HOUR;
  }
}

describe('a fresh conversation in place after known spend', () => {
  test('is a whole read before the ferret opens another conversation, and says it is incomplete after, with the reason', async () => {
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

  test('says so on a COLD read after the fresh relaunch: no fold ever held the earlier conversation', async () => {
    // Arrange: the daemon first reads this session after the relaunch.
    const w = new World();
    w.startFresh();

    // Act
    const answer = await w.read();

    // Assert
    expect(answer).toMatchObject({ status: 'partial', calls: 1 });
    expect(answer && 'note' in answer ? answer.note : '').toContain(
      'an earlier conversation of this ferret is not counted',
    );
  });

  test('says so after a daemon restart: the cache is gone, the launch records are not', async () => {
    // Arrange: a whole read, then the daemon restarts (an empty cache and a new reader) after the fresh relaunch.
    const w = new World();
    await w.read();
    w.startFresh();
    w.stored = new Map();
    const restarted = new World();
    restarted.conversation = w.conversation;
    restarted.transcripts = w.transcripts;
    restarted.now = w.now;

    // Act
    const answer = await restarted.read();

    // Assert
    expect(answer).toMatchObject({ status: 'partial', calls: 1 });
  });

  test('says so on a recompute (fresh=1, the Context view) as well', async () => {
    // Arrange
    const w = new World();
    w.startFresh();

    // Act: a fresh read forgets the cache and reads the transcript again from the start.
    const read = await w.reads.read(NAME, CATALOG, true, { bytes: 1_000, deadline: Number.MAX_SAFE_INTEGER });

    // Assert
    expect(read.status).toBe('partial');
    expect(read.note).toContain('an earlier conversation of this ferret is not counted');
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

  test('a ferret whose launches name one conversation is never marked, however often it is read', async () => {
    const w = new World();
    await w.read();
    w.now += 2 * HOUR;

    expect(await w.read()).toMatchObject({ status: 'read', calls: 2 });
  });

  test('an unreadable launch history is PARTIAL with a reason, never "one conversation", even when the transcript reads fine', async () => {
    // Arrange: a cold read after a fresh relaunch, where the transcript is whole but Ferrets cannot answer for its history.
    const w = new World();
    w.startFresh();
    w.history = ['unreadable'];

    // Act
    const answer = await w.read();
    const cost = w.cost();

    // Assert
    expect(answer).toMatchObject({ status: 'partial', calls: 1 });
    expect(answer && 'note' in answer ? answer.note : '').toContain('launch history could not be read');
    expect(cost.coverage).toMatchObject({ read: 1, partial: 1 });
    expect(cost.sessions[0]?.note).toContain('launch history could not be read');
  });

  test('a read that straddles a relaunch is taken again against the history as it stands after, never the old one', async () => {
    // Arrange: the history said one conversation when the read began and two when it ended (a fresh relaunch landed meanwhile).
    const w = new World();
    w.startFresh();
    w.history = [1, 2];

    // Act
    const answer = await w.read();

    // Assert
    expect(answer).toMatchObject({ status: 'partial', calls: 1 });
    expect(answer && 'note' in answer ? answer.note : '').toContain(
      'an earlier conversation of this ferret is not counted',
    );
  });

  test('a floor that settled (an earlier conversation, read to its end) says so; a whole read and a floor that can still heal never do', async () => {
    // Settled: the earlier conversation is not counted and never will be.
    const settled = new World();
    settled.startFresh();
    expect(await settled.read()).toMatchObject({ status: 'partial', incompleteBecause: 'earlier-conversation' });
    // A whole read is not a floor at all.
    expect(await new World().read()).not.toHaveProperty('incompleteBecause');
    // An unreadable or a changing launch history can still be put right by a later read: not settled.
    const unreadable = new World();
    unreadable.startFresh();
    unreadable.history = ['unreadable'];
    expect(await unreadable.read()).not.toHaveProperty('incompleteBecause');
    const changing = new World();
    changing.startFresh();
    changing.history = Array.from({ length: 60 }, (_, n) => n + 1);
    expect(await changing.read()).not.toHaveProperty('incompleteBecause');
  });

  test('a history that keeps changing under the read is PARTIAL with that reason', async () => {
    const w = new World();
    w.startFresh();
    w.history = Array.from({ length: 60 }, (_, n) => n + 1);

    const answer = await w.read();

    expect(answer).toMatchObject({ status: 'partial' });
    expect(answer && 'note' in answer ? answer.note : '').toContain('launches changed while it was being read');
  });

  test('a launch history that does not change is sampled and the read is whole, as before', async () => {
    const w = new World();
    w.history = [1];

    expect(await w.read()).toMatchObject({ status: 'read', calls: 2 });
  });

  test('a read crossing launch-list eviction books the calls to the logins AFTER it: the same first login and move count is still a different history', async () => {
    // Arrange: the retained list started as [unknown, then login-b] and, once the oldest launch was evicted, reads
    // [unknown, then login-c]: the first login and the number of moves are the same, the content is not.
    const w = new World();
    const early = T0 - HOUR;
    const before: LoginTimeline = { first: undefined, moves: [{ at: early, to: 'login-b' }], transcripts: 1 };
    const after: LoginTimeline = { first: undefined, moves: [{ at: early, to: 'login-c' }], transcripts: 1 };
    w.history = [before, after];

    // Act
    const answer = await w.read();

    // Assert: the fold the first pass built is discarded, never carried on past the change.
    expect(answer).toMatchObject({ status: 'read', calls: 2 });
    const logins = Object.keys(w.stored.get(NAME)?.windows ?? {}).map(key => key.split('|')[1]);
    expect(new Set(logins)).toEqual(new Set(['login-c']));
  });

  test('a fold booked under one history is never carried into a request that sees another, even when nothing was read in between', async () => {
    const w = new World();
    const early = T0 - HOUR;
    w.history = [{ first: undefined, moves: [{ at: early, to: 'login-b' }], transcripts: 1 }];
    expect(await w.read()).toMatchObject({ status: 'read', calls: 2 });
    w.reads.forget(NAME);
    w.samples = 0;
    w.history = [{ first: undefined, moves: [{ at: early, to: 'login-c' }], transcripts: 1 }];

    await w.read();

    const logins = Object.keys(w.stored.get(NAME)?.windows ?? {}).map(key => key.split('|')[1]);
    expect(new Set(logins)).toEqual(new Set(['login-c']));
  });

  test('a stopped, fully read session restarted fresh is PENDING at once, before its old recheck deadline: never the old figures as complete', async () => {
    // Arrange: read whole while stopped (its recheck is five minutes away), then it restarts fresh into another conversation.
    const w = new World();
    w.history = [1];
    expect(await w.read()).toMatchObject({ status: 'read', calls: 2 });
    w.transcripts = 2;
    w.history = [2];
    w.samples = 0;
    w.conversation = {
      file: 'conversation-2',
      checkpoint: 'prefix-2',
      events: [usage(T0 / 1000 + 24 * 3_600 - 60, { messageId: 'c' })],
    };
    w.now += 60_000;

    // Act: asked well before the old entry was due again, WITH the generation of the launch evidence
    const asked = w.reader.spend([NAME], await w.generations()).get(NAME);

    // Assert: not the old figures, and a read is queued at once
    expect(asked).toMatchObject({ status: 'pending' });
    expect(w.reader.busy).toBe(true);
    const settled = await w.read();
    expect(settled).toMatchObject({ status: 'partial', calls: 1 });
    expect(settled && 'note' in settled ? settled.note : '').toContain('an earlier conversation');
  });

  test('an ordinary resume on the SAME login still advances the generation: the cached stopped session is pending, never the old read', async () => {
    // Arrange: read whole while stopped; then a same-login resume (the history says the same, but the launch count moved) and the
    // transcript grew by a call.
    const w = new World();
    const same = { first: 'login-a', moves: [], transcripts: 1 } as const;
    w.history = [{ ...same, launches: 1 }];
    expect(await w.read()).toMatchObject({ status: 'read', calls: 2 });
    w.history = [{ ...same, launches: 2 }];
    w.samples = 0;
    w.now += 60_000;

    // Act
    const asked = w.reader.spend([NAME], await w.generations()).get(NAME);

    // Assert
    expect(asked).toMatchObject({ status: 'pending' });
    expect(w.reader.busy).toBe(true);
  });

  test('a cached entry is kept while the launch evidence is the same generation', async () => {
    const w = new World();
    w.history = [1];
    expect(await w.read()).toMatchObject({ status: 'read' });
    w.samples = 0;

    expect(w.reader.spend([NAME], await w.generations()).get(NAME)).toMatchObject({ status: 'read', calls: 2 });
    expect(w.reader.busy).toBe(false);
  });
});
