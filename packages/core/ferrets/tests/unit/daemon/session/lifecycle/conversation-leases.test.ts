import { describe, it } from 'bun:test';
import { factsOfKey } from '../../../../support/daemon/harness-facts.ts';
import should from 'should';
import {
  type ConversationId,
  ConversationIdSchema,
  type ConversationLeaseDisk,
  ConversationLeaseHeldError,
  ConversationLeaseRecordSchema,
  ConversationLeaseStore,
  type HistoryHarness,
  type ProcessProbe,
} from '../../../../../contract/conversation-lease.ts';
import type { FerretState } from '../../../../../contract/index.ts';
import { FAKE_HARNESS_FACTS, ferretId } from '../../../../../contract/testing/index.ts';
import {
  ConversationLeases,
  type ConversationLeaseSessions,
  registryLeaseSessions,
} from '../../../../../daemon/lib/session/lifecycle/conversation-leases.ts';
import { parseSessionId, type SessionId } from '../../../../../daemon/lib/session-id.ts';

/**
 * The daemon's conversation leases over the contract's own store, on an in-memory disk: the rules are the contract's, and
 * what is proved here is WHEN the daemon claims, for whom, and what it answers about a session it holds a lease for.
 */

const DAEMON_PID = 4000;
const WRAPPER_PID = 5000;
const S = parseSessionId('mw7bp88g-50e00159');
const T = parseSessionId('mw7bp89h-61f11260');
const C = ConversationIdSchema.parse('0b7e4c1a-1d2f-4c3b-9a8e-7f6d5c4b3a21');
const D = ConversationIdSchema.parse('1c8f5d2b-2e3a-4d4c-8b9f-8a7e6d5c4b32');
const NOW = new Date('2026-11-16T10:00:00.000Z');

class MemoryDisk implements ConversationLeaseDisk {
  readonly files = new Map<string, string>();
  /** The pids that are running, with the start each reports. */
  readonly running = new Map<number, number>([[DAEMON_PID, 1]]);

  async exclusive<T>(_harness: HistoryHarness, work: () => Promise<T>): Promise<T> {
    return await work();
  }
  async read(harness: HistoryHarness, conversation: ConversationId): Promise<string | undefined> {
    return this.files.get(`${harness}/${conversation}`);
  }
  async write(harness: HistoryHarness, conversation: ConversationId, text: string): Promise<void> {
    this.files.set(`${harness}/${conversation}`, text);
  }
  async remove(harness: HistoryHarness, conversation: ConversationId): Promise<void> {
    this.files.delete(`${harness}/${conversation}`);
  }
  async list(harness: HistoryHarness): Promise<readonly string[]> {
    return [...this.files.keys()]
      .filter(key => key.startsWith(`${harness}/`))
      .map(key => key.slice(harness.length + 1));
  }
  /** When each lease was last written, by `harness/conversation`; one not named here was written just now. */
  readonly modified = new Map<string, number>();
  async modifiedAt(harness: HistoryHarness, conversation: ConversationId): Promise<number | undefined> {
    const key = `${harness}/${conversation}`;
    return this.files.has(key) ? (this.modified.get(key) ?? NOW.getTime()) : undefined;
  }
  async probe(pid: number): Promise<ProcessProbe> {
    return (await this.startOf(pid)) === undefined
      ? { state: 'gone' }
      : { state: 'running', start: await this.startOf(pid) };
  }
  async startOf(pid: number): Promise<number | undefined> {
    return this.running.get(pid);
  }
  holder(harness: HistoryHarness, conversation: ConversationId) {
    const text = this.files.get(`${harness}/${conversation}`);
    return text === undefined ? undefined : ConversationLeaseRecordSchema.parse(JSON.parse(text)).holder;
  }
}

class FakeSessions implements ConversationLeaseSessions {
  readonly launches = new Map<string, { harness: HistoryHarness; runtime?: string }>();
  /** A state document, `'unreadable'` for a read that rejects, or absent for a record that is gone. */
  readonly states = new Map<string, unknown>();
  /** What the ferret registry says of a session NOW (it is not read from the document, which follows it later). */
  readonly registry = new Map<string, FerretState>();
  launchOf(id: SessionId) {
    return this.launches.get(id);
  }
  registryState(id: SessionId): FerretState | undefined {
    return this.registry.get(id);
  }
  async readState(id: SessionId): Promise<unknown> {
    const state = this.states.get(id);
    if (state === 'unreadable') throw new Error('disk fault');
    return state;
  }
}

function built() {
  const disk = new MemoryDisk();
  const sessions = new FakeSessions();
  const store = new ConversationLeaseStore(disk, () => NOW);
  const leases = new ConversationLeases(store, sessions, DAEMON_PID);
  const launching = (id: SessionId, status: string = 'running') => {
    sessions.launches.set(id, { harness: 'claude', runtime: 'claude-review' });
    sessions.states.set(id, { id, status });
  };
  return { disk, sessions, store, leases, launching };
}

const resume = (conversation: ConversationId): readonly string[] => ['/opt/fleet/bin/claude', '--resume', conversation];

describe('ConversationLeases.claim', () => {
  it('should lease the conversation a launch resumes to the session, as this daemon, before any pane exists', async () => {
    // Arrange
    const { disk, leases, launching } = built();
    launching(S);

    // Act
    await leases.claim(S, resume(C));

    // Assert
    should(disk.holder('claude', C)).deepEqual({ pid: DAEMON_PID, start: 1, session: S, runtime: 'claude-review' });
  });

  it('should lease the conversation a fresh Claude session writes (`--session-id`), and a Codex resume in its own pool', async () => {
    // Arrange
    const { disk, sessions, leases, launching } = built();
    launching(S);
    sessions.launches.set(T, { harness: 'codex' });
    sessions.states.set(T, { id: T, status: 'running' });

    // Act
    await leases.claim(S, ['/opt/fleet/bin/claude', '--session-id', C]);
    await leases.claim(T, ['/opt/fleet/bin/codex', 'resume', D]);

    // Assert — and no runtime is named when the registry has none
    should(disk.holder('claude', C)?.session).equal(S);
    should(disk.holder('codex', D)).deepEqual({ pid: DAEMON_PID, start: 1, session: T });
  });

  it('should claim nothing for a launch whose argv names no conversation', async () => {
    // Arrange
    const { disk, leases, launching } = built();
    launching(S);

    // Act — the executable is never an argument, and a bare resume names nothing
    await leases.claim(S, [C]);
    await leases.claim(S, ['/opt/fleet/bin/claude', '--resume']);

    // Assert
    should(disk.files.size).equal(0);
  });

  it('should claim nothing for a session the registry does not hold, or whose id is not one', async () => {
    // Arrange
    const { disk, leases } = built();

    // Act
    await leases.claim(S, resume(C));
    await leases.claim('../escape', resume(C));

    // Assert
    should(disk.files.size).equal(0);
  });

  it('should refuse a conversation another LIVE session holds, naming it, and leave that lease as it was', async () => {
    // Arrange — S writes C; T (a fork or a move target over S's conversation) asks for it
    const { disk, leases, launching } = built();
    launching(S);
    launching(T);
    await leases.claim(S, resume(C));

    // Act
    const claiming = leases.claim(T, resume(C));

    // Assert
    await should(claiming).rejectedWith(ConversationLeaseHeldError);
    await claiming.catch((error: ConversationLeaseHeldError) => {
      should(error.message).containEql(`being written by session ${S} on claude-review`);
    });
    should(disk.holder('claude', C)?.session).equal(S);
  });

  it('should refuse a second ferret on ANOTHER login resuming a conversation of the shared history pool, naming the first', async () => {
    // Arrange — the pool is per harness, so the lease is too: two runtimes (two logins) reach one pooled conversation
    const { disk, sessions, leases, launching } = built();
    launching(S);
    sessions.launches.set(T, { harness: 'claude', runtime: 'claude-personal' });
    sessions.states.set(T, { id: T, status: 'running' });
    await leases.claim(S, resume(C));

    // Act
    const claiming = leases.claim(T, resume(C));

    // Assert — refused with the holder named (its session and its runtime), and the first lease stands
    await should(claiming).rejectedWith(ConversationLeaseHeldError);
    await claiming.catch((error: ConversationLeaseHeldError) => {
      should(error.message).containEql(`being written by session ${S} on claude-review`);
    });
    should(disk.holder('claude', C)?.session).equal(S);
    // and a different conversation of the same pool is not in its way
    await leases.claim(T, resume(D));
    should(disk.holder('claude', D)?.session).equal(T);
  });

  it('should take the conversation over once the holding session is over, whichever way it ended', async () => {
    // Arrange
    for (const status of ['stopped', 'failed', 'completed']) {
      const { disk, leases, launching } = built();
      launching(S, status);
      launching(T);
      await leases.claim(S, resume(C));

      // Act
      await leases.claim(T, resume(C));

      // Assert
      should(disk.holder('claude', C)?.session).equal(T);
    }
  });

  it('should take the conversation over from a session whose record is gone, but let the daemon pid decide when it cannot be read', async () => {
    // Arrange — S wrote C and its record was removed; U wrote D and its record cannot be read; this daemon is running
    const { disk, sessions, leases, launching } = built();
    const U = parseSessionId('mw7bp8ab-72a22371');
    launching(S);
    launching(T);
    launching(U);
    await leases.claim(S, resume(C));
    await leases.claim(U, resume(D));
    sessions.states.delete(S);
    sessions.states.set(U, 'unreadable');

    // Act
    await leases.claim(T, resume(C));
    const readingD = leases.claim(T, resume(D));

    // Assert — gone: taken over; unreadable: the holder's pid (this running daemon) still holds it
    should(disk.holder('claude', C)?.session).equal(T);
    await should(readingD).rejectedWith(ConversationLeaseHeldError);
    should(disk.holder('claude', D)?.session).equal(U);
  });

  it('should read a state that is not a document, or a session id that is not one, as no live writer', async () => {
    // Arrange — a lease naming a holder session this daemon cannot parse, and one whose state is a bare value
    const { disk, sessions, leases, launching } = built();
    launching(S);
    launching(T);
    await leases.claim(S, resume(C));
    sessions.states.set(S, 'garbage');
    disk.files.set(
      `claude/${D}`,
      `${JSON.stringify({ v: 1, harness: 'claude', conversation: D, holder: { pid: DAEMON_PID, session: '../x' }, since: NOW.toISOString() })}\n`,
    );

    // Act
    await leases.claim(T, resume(C));
    const alive = leases.claim(T, resume(D));

    // Assert — a malformed state is over; an unparseable holder session leaves the running pid to decide
    should(disk.holder('claude', C)?.session).equal(T);
    await should(alive).rejectedWith(ConversationLeaseHeldError);
  });
});

describe('ConversationLeases and the registry (c58-36c b)', () => {
  it('should hold a conversation for a session the registry runs, whatever its not-yet-followed document says', async () => {
    // Arrange — S was started by a reconcile (a daemon restart over a live pane): the registry says it is working, but the
    // document still reads 'stopped' because a reconcile never moves it to 'starting' and the follow is fire-and-forget
    for (const registry of ['starting', 'working', 'idle'] as const) {
      const { disk, sessions, leases, launching } = built();
      launching(S, 'stopped');
      launching(T);
      await leases.claim(S, resume(C));
      sessions.registry.set(S, registry);

      // Act
      const claiming = leases.claim(T, resume(C));

      // Assert
      await should(claiming).rejectedWith(ConversationLeaseHeldError);
      should(disk.holder('claude', C)?.session).equal(S);
    }
  });

  it('should take the conversation over once the registry says the session stopped, though its document still reads running', async () => {
    // Arrange
    const { disk, sessions, leases, launching } = built();
    launching(S, 'running');
    launching(T);
    await leases.claim(S, resume(C));
    sessions.registry.set(S, 'stopped');

    // Act
    await leases.claim(T, resume(C));

    // Assert
    should(disk.holder('claude', C)?.session).equal(T);
  });

  it('should fall back to the document for a session the registry does not hold', async () => {
    // Arrange
    const { disk, leases, launching } = built();
    launching(S, 'stopped');
    launching(T);
    await leases.claim(S, resume(C));

    // Act
    await leases.claim(T, resume(C));

    // Assert
    should(disk.holder('claude', C)?.session).equal(T);
  });
});

describe('ConversationLeases and a session that renews its own lease', () => {
  it("should not let S's own wrapper renewal satisfy a claim made for ANOTHER session over S's conversation", async () => {
    // Arrange — S's daemon claim, then S's wrapper (an agent inside S running `claude --resume C`) renews it as S
    const { disk, store, leases, launching } = built();
    launching(S);
    launching(T);
    await leases.claim(S, resume(C));
    disk.running.set(WRAPPER_PID, 7);
    const renewed = await store.claim(
      { harness: 'claude', conversation: C, holder: { pid: WRAPPER_PID, session: S } },
      async () => 'live',
    );

    // Act — the daemon now claims C for T
    const claiming = leases.claim(T, resume(C));

    // Assert
    should(renewed).containDeep({ kind: 'claimed', decision: 'renew' });
    await should(claiming).rejectedWith(ConversationLeaseHeldError);
    should(disk.holder('claude', C)).deepEqual({ pid: WRAPPER_PID, start: 7, session: S });
  });

  it("should not let S's agent take ANOTHER live session's conversation through the renewal that S's own lease allows", async () => {
    // Arrange — T writes D; an agent inside S, carrying S's session id, runs `claude --resume D`
    const { disk, store, leases, launching } = built();
    launching(S);
    launching(T);
    await leases.claim(T, resume(D));
    disk.running.set(WRAPPER_PID, 7);

    // Act — the wrapper's claim, exactly as `fy history claim` makes it for a process that carries FY_SESSION_ID=S
    const outcome = await store.claim(
      { harness: 'claude', conversation: D, holder: { pid: WRAPPER_PID, session: S } },
      async session => (session === T ? 'live' : 'unknown'),
    );

    // Assert — refused, and T still holds D
    should(outcome.kind).equal('held');
    should(disk.holder('claude', D)?.session).equal(T);
  });
});

describe('ConversationLeases.release', () => {
  it("should free every lease the session holds and no other session's", async () => {
    // Arrange
    const { disk, leases, launching } = built();
    launching(S);
    launching(T);
    await leases.claim(S, resume(C));
    await leases.claim(T, resume(D));

    // Act
    await leases.release(S);

    // Assert
    should(disk.holder('claude', C)).be.undefined();
    should(disk.holder('claude', D)?.session).equal(T);
  });
});

describe('registryLeaseSessions', () => {
  const registry = {
    get: (id: string) =>
      id === 'fern'
        ? { harness: 'claude-code' as const, runtime: 'claude-review', state: 'working' as const }
        : id === 'plain'
          ? { harness: 'codex' as const, state: 'stopped' as const }
          : undefined,
  };
  const sessions = registryLeaseSessions(registry, async () => ({ status: 'running' }), factsOfKey);

  it("should name a ferret's history pool and runtime from its registry record", () => {
    // Act
    const fern = sessions.launchOf(ferretId('fern') as unknown as SessionId);
    const plain = sessions.launchOf(ferretId('plain') as unknown as SessionId);

    // Assert
    should(fern).deepEqual({ harness: 'claude', runtime: 'claude-review' });
    should(plain).deepEqual({ harness: 'codex' });
  });

  it("should read the pool from the harness's own facts, so a third harness that declares one is leased in it", () => {
    // Arrange — a key no table here knows, whose facts name the Codex pool
    const third = registryLeaseSessions(
      { get: () => ({ harness: 'fake-third', runtime: 'third-run', state: 'working' as const }) },
      async () => ({}),
      key => (key === 'fake-third' ? { ...FAKE_HARNESS_FACTS, historyPool: 'codex' } : undefined),
    );

    // Act / Assert
    should(third.launchOf(ferretId('any') as unknown as SessionId)).deepEqual({
      harness: 'codex',
      runtime: 'third-run',
    });
  });

  it('should launch nothing leasable for a harness without the fact, whatever its key says (today’s default)', () => {
    // Arrange — the key is `claude-code`, but its facts declare no pool, a pool the leases do not know, or nothing answers
    const answers = [FAKE_HARNESS_FACTS, { ...FAKE_HARNESS_FACTS, historyPool: 'elsewhere' }, undefined].map(facts =>
      registryLeaseSessions(
        { get: () => ({ harness: 'claude-code' as const, runtime: 'r', state: 'working' as const }) },
        async () => ({}),
        () => facts,
      ).launchOf(ferretId('any') as unknown as SessionId),
    );

    // Assert
    should(answers).deepEqual([undefined, undefined, undefined]);
  });

  it("should answer a session's live state from the registry, and nothing for one it does not hold", () => {
    // Act / Assert
    should(sessions.registryState(ferretId('fern') as unknown as SessionId)).equal('working');
    should(sessions.registryState(ferretId('plain') as unknown as SessionId)).equal('stopped');
    should(sessions.registryState(ferretId('ghost') as unknown as SessionId)).be.undefined();
  });

  it('should know nothing of a session the registry does not hold, and read its state from the store', async () => {
    // Act
    const ghost = sessions.launchOf(ferretId('ghost') as unknown as SessionId);
    const state = await sessions.readState(S);

    // Assert
    should(ghost).be.undefined();
    should(state).deepEqual({ status: 'running' });
  });
});

describe('ConversationLeases.moveToPane (c58-36c-r1)', () => {
  it('should move the lease onto the pane’s pid and start, so a terminal claim holds once the daemon pid is dead', async () => {
    // Arrange — a Claude session and a Codex one, both claimed as this daemon before their panes exist
    const { disk, sessions, store, leases, launching } = built();
    launching(S);
    sessions.launches.set(T, { harness: 'codex' });
    sessions.registry.set(T, 'working');
    sessions.registry.set(S, 'working');
    await leases.claim(S, resume(C));
    await leases.claim(T, ['/opt/fleet/bin/codex', 'resume', D]);
    disk.running.set(WRAPPER_PID, 7);

    // Act
    await leases.moveToPane(S, resume(C), WRAPPER_PID);
    await leases.moveToPane(T, ['/opt/fleet/bin/codex', 'resume', D], WRAPPER_PID);
    disk.running.delete(DAEMON_PID);
    const claude = await store.claim(
      { harness: 'claude', conversation: C, holder: { pid: 9000 } },
      async () => 'unknown',
    );
    const codex = await store.claim(
      { harness: 'codex', conversation: D, holder: { pid: 9000 } },
      async () => 'unknown',
    );

    // Assert
    should(disk.holder('claude', C)).deepEqual({ pid: WRAPPER_PID, start: 7, session: S, runtime: 'claude-review' });
    should(claude.kind).equal('held');
    should(codex.kind).equal('held');
  });

  it('should refuse, and leave the lease as it was, when the pane’s pid is not known', async () => {
    // Arrange
    const { disk, leases, launching } = built();
    launching(S);
    await leases.claim(S, resume(C));

    // Act
    const moving = leases.moveToPane(S, resume(C), undefined);

    // Assert
    await should(moving).rejectedWith(/could not tell which process runs its terminal/u);
    should(disk.holder('claude', C)?.pid).equal(DAEMON_PID);
  });

  it('should refuse when another live session holds the conversation, and move nothing for a command that names none', async () => {
    // Arrange
    const { disk, leases, launching } = built();
    launching(S);
    launching(T);
    await leases.claim(T, resume(C));

    // Act
    const moving = leases.moveToPane(S, resume(C), WRAPPER_PID);
    await leases.moveToPane(S, ['/opt/fleet/bin/claude'], undefined);

    // Assert
    await should(moving).rejectedWith(ConversationLeaseHeldError);
    should(disk.holder('claude', C)?.session).equal(T);
  });
});

describe('ConversationLeases.sweep', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const E = ConversationIdSchema.parse('2d9a6e3c-3f4b-4e5d-9c0a-9b8f7e6d5c43');
  const F = ConversationIdSchema.parse('3eab7f4d-4a5c-4f6e-8d1b-0c9a8f7e6d54');
  const G = ConversationIdSchema.parse('4fbc8a5e-5b6d-4a7f-9e2c-1dab9a8f7e65');
  const H = ConversationIdSchema.parse('5acd9b6f-6c7e-4b8a-8f3d-2ebc0b9a8f76');
  const U = parseSessionId('mw7bp8ai-72a22371');
  const V = parseSessionId('mw7bp8bj-83b33482');
  const W = parseSessionId('mw7bp8ck-94c44593');
  const X = parseSessionId('mw7bp8dl-a5d556a4');

  /** A lease written two days ago, for a holder the table reads. */
  function aged(disk: MemoryDisk, conversation: ConversationId, holder: Record<string, unknown>) {
    disk.files.set(
      `claude/${conversation}`,
      JSON.stringify({ v: 1, harness: 'claude', conversation, holder, since: '2026-11-01T00:00:00.000Z' }),
    );
    disk.modified.set(`claude/${conversation}`, NOW.getTime() - 2 * DAY);
  }

  it("should read a session's record here in four answers: live and no-record keep the lease, ended and a person's dead terminal go, an unreadable record keeps it", async () => {
    // Arrange
    const { disk, sessions, leases } = built();
    disk.running.set(DAEMON_PID, 1);
    // S: the registry says it runs. T: the registry says it stopped. U: no registry, a terminal document.
    // V: no registry and no document (another home's, or never recorded). W: a document that cannot be read.
    sessions.registry.set(S, 'working');
    sessions.registry.set(T, 'stopped');
    sessions.states.set(U, { id: U, status: 'completed' });
    sessions.states.set(W, 'unreadable');
    sessions.states.set(X, { id: X, status: 'running' });
    aged(disk, C, { pid: 1234, session: S });
    aged(disk, D, { pid: 1234, session: T });
    aged(disk, E, { pid: 1234, session: U });
    aged(disk, F, { pid: 1234, session: V });
    aged(disk, G, { pid: 1234, session: W });
    aged(disk, H, { pid: 1234, session: X });
    const terminal = ConversationIdSchema.parse('6bde0c70-7d8f-4c9b-9a4e-3fcd1cab9a87');
    aged(disk, terminal, { pid: 1234 });

    // Act
    const removed = await leases.sweep(async () => undefined);

    // Assert: ended (T), completed (U) and the person's dead terminal are gone.
    should(removed).equal(3);
    should([...disk.files.keys()].sort()).eql([C, F, G, H].map(id => `claude/${id}`).sort());
  });

  it('should never sweep a lease whose session id is not one this home could have issued', async () => {
    // Arrange
    const { disk, leases } = built();
    aged(disk, C, { pid: 1234, session: 'not-a-session-id' });

    // Act
    const removed = await leases.sweep(async () => undefined);

    // Assert
    should(removed).equal(0);
  });
});
