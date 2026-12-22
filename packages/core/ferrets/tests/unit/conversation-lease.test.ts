import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, it } from 'bun:test';
import should from 'should';
import {
  type ConversationHolderStanding,
  type ConversationId,
  ConversationIdSchema,
  type ConversationLeaseClaim,
  type ConversationLeaseDisk,
  type ConversationLeaseFacts,
  ConversationLeaseHeldError,
  type ConversationLeaseRecord,
  ConversationLeaseRecordSchema,
  ConversationLeaseStore,
  sweepVerdict,
  conversationFromArguments,
  conversationLeaseRefusal,
  decideConversationLease,
  HISTORY_CLAIM_HELD_EXIT_CODE,
  type HistoryHarness,
  type ProcessProbe,
  MAX_LEASE_BYTES,
  type SweepStanding,
  type SweepStandingOf,
} from '../../contract/conversation-lease.ts';

const CONVERSATION = ConversationIdSchema.parse('0b7e4c1a-1d2f-4c3b-9a8e-7f6d5c4b3a21');
const OTHER = ConversationIdSchema.parse('1c8f5d2b-2e3a-4d4c-8b9f-8a7e6d5c4b32');

function lease(holder: ConversationLeaseRecord['holder'], conversation = CONVERSATION): ConversationLeaseRecord {
  return { v: 1, harness: 'claude', conversation, holder, since: '2026-10-13T14:02:09.000Z' };
}

function claim(holder: ConversationLeaseClaim['holder']): ConversationLeaseClaim {
  return { harness: 'claude', conversation: CONVERSATION, holder };
}

const alive = (start: number): ConversationLeaseFacts => ({ holderStart: start, holderSession: 'unknown' });

describe('the held status', () => {
  it('should be 75, the one status a wrapper turns into not launching', () => {
    // Assert
    should(HISTORY_CLAIM_HELD_EXIT_CODE).equal(75);
  });
});

describe('decideConversationLease', () => {
  it('should create a lease when nobody holds the conversation', () => {
    // Arrange
    const facts: ConversationLeaseFacts = { holderStart: undefined, holderSession: 'unknown' };

    // Act
    const decision = decideConversationLease(undefined, claim({ pid: 10 }), facts);

    // Assert
    should(decision).equal('create');
  });

  it('should renew a lease the same session already holds, whatever its pid', () => {
    // Arrange
    const existing = lease({ pid: 10, start: 5, session: 's-1' });

    // Act
    const decision = decideConversationLease(existing, claim({ pid: 99, session: 's-1' }), alive(5));

    // Assert
    should(decision).equal('renew');
  });

  it('should renew a lease the same running process already holds', () => {
    // Arrange
    const existing = lease({ pid: 10, start: 5 });

    // Act
    const decision = decideConversationLease(existing, claim({ pid: 10 }), alive(5));

    // Assert
    should(decision).equal('renew');
  });

  it('should never let two sessions of one daemon share a conversation through their common pid', () => {
    // Arrange
    const existing = lease({ pid: 10, start: 5, session: 's-1' });

    // Act
    const decision = decideConversationLease(existing, claim({ pid: 10, session: 's-2' }), {
      holderStart: 5,
      holderSession: 'live',
    });

    // Assert
    should(decision).equal('held');
  });

  it('should refuse a lease whose live process is another writer', () => {
    // Arrange
    const existing = lease({ pid: 10, start: 5 });

    // Act
    const decision = decideConversationLease(existing, claim({ pid: 11 }), alive(5));

    // Assert
    should(decision).equal('held');
  });

  it('should take over a lease whose holder process is gone', () => {
    // Arrange
    const existing = lease({ pid: 10, start: 5 });

    // Act
    const decision = decideConversationLease(existing, claim({ pid: 11 }), {
      holderStart: undefined,
      holderSession: 'unknown',
    });

    // Assert
    should(decision).equal('take-over');
  });

  it('should take over a lease whose pid now belongs to a different process', () => {
    // Arrange
    const existing = lease({ pid: 10, start: 5 });

    // Act
    const decision = decideConversationLease(existing, claim({ pid: 10 }), alive(6));

    // Assert
    should(decision).equal('take-over');
  });

  it('should hold a lease recorded with no start time while its pid is running', () => {
    // Arrange
    const existing = lease({ pid: 10 });

    // Act
    const decision = decideConversationLease(existing, claim({ pid: 11 }), alive(6));

    // Assert
    should(decision).equal('held');
  });

  it('should let a live holder session decide even when its pid is gone', () => {
    // Arrange
    const existing = lease({ pid: 10, start: 5, session: 's-1' });

    // Act
    const decision = decideConversationLease(existing, claim({ pid: 11, session: 's-2' }), {
      holderStart: undefined,
      holderSession: 'live',
    });

    // Assert
    should(decision).equal('held');
  });

  it('should take over from a holder session that is over even while its pid runs', () => {
    // Arrange
    const existing = lease({ pid: 10, start: 5, session: 's-1' });

    // Act
    const decision = decideConversationLease(existing, claim({ pid: 11, session: 's-2' }), {
      holderStart: 5,
      holderSession: 'over',
    });

    // Assert
    should(decision).equal('take-over');
  });

  it('should fall back to the pid for a holder session the claimant cannot judge', () => {
    // Arrange
    const existing = lease({ pid: 10, start: 5, session: 's-1' });

    // Act
    const decision = decideConversationLease(existing, claim({ pid: 11 }), alive(5));

    // Assert
    should(decision).equal('held');
  });
});

describe('conversationLeaseRefusal', () => {
  it('should name the holding session, its runtime and since when', () => {
    // Arrange
    const existing = lease({ pid: 10, session: 's-1', runtime: 'claude-review' });

    // Act
    const sentence = conversationLeaseRefusal(existing);

    // Assert
    should(sentence).equal(
      `conversation ${CONVERSATION} is being written by session s-1 on claude-review since 2026-10-13 14:02 UTC: stop or resume session s-1 instead; only one writer may hold a conversation at a time`,
    );
  });

  it('should print a holder session and runtime without any control, line-separator or bidi character a lease file can carry', () => {
    // Arrange — escape, C1, a line separator, bidi override/isolate/mark: each can redraw or reorder a terminal line
    const hostile = (name: string): string => `${name}\u001b[2K\u009b ‮⁦‎؜\u0007\u007f\r\n`;
    const existing = lease({ pid: 10, session: hostile('s-1'), runtime: hostile('claude-review') });

    // Act
    const sentence = conversationLeaseRefusal(existing);

    // Assert — only the visible text is left, in both places the session is named
    should(sentence).equal(
      `conversation ${CONVERSATION} is being written by session s-1[2K on claude-review[2K since 2026-10-13 14:02 UTC: stop or resume session s-1[2K instead; only one writer may hold a conversation at a time`,
    );
    should(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(sentence)).be.false();
  });

  it('should leave an ordinary session and runtime exactly as written, including non-latin text', () => {
    // Arrange
    const existing = lease({ pid: 10, session: 'sé-ß-日本', runtime: 'claude review' });

    // Act
    const sentence = conversationLeaseRefusal(existing);

    // Assert
    should(sentence).containEql('session sé-ß-日本 on claude review since');
  });

  it('should name a session with no runtime', () => {
    // Arrange
    const existing = lease({ pid: 10, session: 's-1' });

    // Act
    const sentence = conversationLeaseRefusal(existing);

    // Assert
    should(sentence).startWith(`conversation ${CONVERSATION} is being written by session s-1 since`);
  });

  it('should name the process when no session holds it, and never a path', () => {
    // Arrange
    const existing = lease({ pid: 4242 });

    // Act
    const error = new ConversationLeaseHeldError(existing);

    // Assert
    should(error.name).equal('ConversationLeaseHeldError');
    should(error.lease).equal(existing);
    should(error.message).equal(
      `conversation ${CONVERSATION} is being written by another claude running as process 4242 since 2026-10-13 14:02 UTC: close that one first; only one writer may hold a conversation at a time`,
    );
    should(error.message).not.containEql('/');
  });
});

describe('ConversationLeaseRecordSchema', () => {
  it('should refuse a conversation id that could name a path', () => {
    // Arrange
    const candidates = ['../x', 'a/b', '.hidden', ''];

    // Act
    const accepted = candidates.filter(
      conversation => ConversationLeaseRecordSchema.safeParse({ ...lease({ pid: 1 }), conversation }).success,
    );

    // Assert
    should(accepted).be.empty();
  });
});

describe('ConversationIdSchema', () => {
  it.each([
    ['empty', ''],
    ['the folder itself', '.'],
    ['its parent', '..'],
    ['a hidden name', '.lock'],
    ['a path', 'a/b'],
    ['a path out', '../escape'],
    ['an absolute path', '/etc/passwd'],
    ['a NUL', 'a\0b'],
    ['an option', '-rf'],
    ['an option spelled long', '--resume'],
    ['a leading underscore', '_x'],
    ['a dot inside', 'a.b'],
    ['a space', 'a b'],
    ['a backslash', 'a\\b'],
    ['a newline', 'a\nb'],
    ['a non-ASCII letter', 'é'],
    ['129 characters', `a${'b'.repeat(128)}`],
  ])('should refuse %s as a conversation id', (_why, candidate) => {
    // Act
    const parsed = ConversationIdSchema.safeParse(candidate);

    // Assert
    should(parsed.success).be.false();
  });

  it('should take a harness id, and a plain name up to 128 characters', () => {
    // Arrange
    const candidates = [CONVERSATION, 'api-token', 'A9_z-0', `a${'b'.repeat(127)}`];

    // Act
    const parsed = candidates.map(candidate => ConversationIdSchema.safeParse(candidate).data);

    // Assert
    should(parsed).eql(candidates);
  });
});

describe('conversationFromArguments', () => {
  it('should read the conversation each Claude flag spelling names', () => {
    // Arrange
    const launches = [
      ['--session-id', CONVERSATION],
      [`--session-id=${CONVERSATION}`],
      ['--model', 'x', '--resume', CONVERSATION],
      ['-r', CONVERSATION],
      [`--resume=${CONVERSATION}`],
      ['--resume', 'other', '--session-id', CONVERSATION],
    ];

    // Act
    const read = launches.map(args => conversationFromArguments('claude', args));

    // Assert
    should(read).eql(launches.map(() => CONVERSATION));
  });

  it('should name nothing for a Claude launch that picks its conversation later or forks it', () => {
    // Arrange
    const launches = [
      ['--continue'],
      ['--resume'],
      ['--resume', '--model', 'x'],
      ['--resume', CONVERSATION, '--fork-session'],
      ['--resume', '../escape'],
      [],
    ];

    // Act
    const read = launches.map(args => conversationFromArguments('claude', args));

    // Assert
    should(read).eql(launches.map(() => undefined));
  });

  it('should read the conversation a Codex resume names', () => {
    // Arrange
    const launches = [
      ['resume', CONVERSATION],
      ['exec', 'resume', CONVERSATION],
      ['-m', 'gpt', 'resume', '-c', 'x=y', CONVERSATION],
    ];

    // Act
    const read = launches.map(args => conversationFromArguments('codex', args));

    // Assert
    should(read).eql(launches.map(() => CONVERSATION));
  });

  it('should name nothing for a Codex launch that picks its conversation later', () => {
    // Arrange
    const launches = [['resume', '--last'], ['resume'], ['--no-alt-screen'], ['fork', CONVERSATION]];

    // Act
    const read = launches.map(args => conversationFromArguments('codex', args));

    // Assert
    should(read).eql(launches.map(() => undefined));
  });
});

/** A disk in memory: leases by harness and conversation, the processes that are running, and the order of its calls. */
class FakeDisk implements ConversationLeaseDisk {
  readonly files = new Map<string, string>();
  readonly running = new Map<number, number>();
  readonly calls: string[] = [];
  locks = 0;

  /** The reads each hold of the lock made, in order: what a claimant waiting for the lock waits behind. */
  readonly readsPerHold: number[] = [];
  /** Runs as a hold of the lock begins, before it is taken: a test's way of letting the world move after a look. */
  beforeLock: (() => void) | undefined;
  /** The hold the running code is inside of: a read outside every hold is not counted. */
  private readonly hold = new AsyncLocalStorage<{ reads: number }>();
  private queue: Promise<unknown> = Promise.resolve();

  /** Whether the running code is inside a hold of the lock (not merely while another claimant holds it). */
  insideHold(): boolean {
    return this.hold.getStore() !== undefined;
  }

  /** Holds are one at a time, as the real lock makes them. */
  async exclusive<T>(harness: HistoryHarness, work: () => Promise<T>): Promise<T> {
    this.beforeLock?.();
    const turn = this.queue.then(async () => {
      this.calls.push(`lock ${harness}`);
      this.locks += 1;
      const counter = { reads: 0 };
      try {
        return await this.hold.run(counter, work);
      } finally {
        this.locks -= 1;
        this.readsPerHold.push(counter.reads);
        this.calls.push(`unlock ${harness}`);
      }
    });
    this.queue = turn.catch(() => undefined);
    return await turn;
  }

  /** Keys (`harness/conversation`) whose read or removal throws, as a disk that fails on one file would. */
  readonly failingReads = new Set<string>();
  readonly failingRemovals = new Set<string>();
  /** What a probe answers for a pid, over the default (the `running` table). */
  readonly probes = new Map<number, ProcessProbe>();
  /** How many probes were made while a hold of the lock was open: a sweep may make none. */
  probesUnderLock = 0;

  async read(harness: HistoryHarness, conversation: ConversationId): Promise<string | undefined> {
    this.calls.push(`read ${harness}/${conversation} locked=${String(this.locks)}`);
    if (this.failingReads.has(`${harness}/${conversation}`)) throw new Error('the lease could not be read');
    const counter = this.hold.getStore();
    if (counter !== undefined) counter.reads += 1;
    return this.files.get(`${harness}/${conversation}`);
  }

  async write(harness: HistoryHarness, conversation: ConversationId, text: string): Promise<void> {
    this.calls.push(`write ${harness}/${conversation} locked=${String(this.locks)}`);
    this.files.set(`${harness}/${conversation}`, text);
  }

  async remove(harness: HistoryHarness, conversation: ConversationId): Promise<void> {
    this.calls.push(`remove ${harness}/${conversation} locked=${String(this.locks)}`);
    if (this.failingRemovals.has(`${harness}/${conversation}`)) throw new Error('the lease could not be removed');
    this.files.delete(`${harness}/${conversation}`);
  }

  async list(harness: HistoryHarness): Promise<readonly string[]> {
    return [...this.files.keys()]
      .filter(key => key.startsWith(`${harness}/`))
      .map(key => key.slice(harness.length + 1));
  }

  /** When each lease was last written, by `harness/conversation`; a test sets one to age a lease. */
  readonly modified = new Map<string, number>();
  async modifiedAt(harness: HistoryHarness, conversation: ConversationId): Promise<number | undefined> {
    const key = `${harness}/${conversation}`;
    return this.files.has(key) ? (this.modified.get(key) ?? NOW.getTime()) : undefined;
  }
  async probe(pid: number): Promise<ProcessProbe> {
    if (this.insideHold()) this.probesUnderLock += 1;
    const answer = this.probes.get(pid);
    if (answer !== undefined) return answer;
    const start = this.running.get(pid);
    return start === undefined ? { state: 'gone' } : { state: 'running', start };
  }
  async startOf(pid: number): Promise<number | undefined> {
    return this.running.get(pid);
  }
}

const NOW = new Date('2026-11-15T10:00:00.000Z');
const unknown = async (): Promise<ConversationHolderStanding> => 'unknown';

function stored(disk: FakeDisk, conversation = CONVERSATION): ConversationLeaseRecord {
  return JSON.parse(disk.files.get(`claude/${conversation}`) as string) as ConversationLeaseRecord;
}

describe('ConversationLeaseStore', () => {
  it('should create a lease for a free conversation, recording the claimant start read by the store itself', async () => {
    // Arrange
    const disk = new FakeDisk();
    disk.running.set(10, 77);
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    const outcome = await store.claim(claim({ pid: 10, runtime: 'claude-default' }), unknown);

    // Assert
    should(outcome.kind).equal('claimed');
    should(stored(disk)).eql({
      v: 1,
      harness: 'claude',
      conversation: CONVERSATION,
      holder: { pid: 10, start: 77, runtime: 'claude-default' },
      since: '2026-11-15T10:00:00.000Z',
    });
  });

  it('should decide and write only while holding the pool lock', async () => {
    // Arrange
    const disk = new FakeDisk();
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    await store.claim(claim({ pid: 10 }), unknown);

    // Assert
    should(disk.calls).eql([
      'lock claude',
      `read claude/${CONVERSATION} locked=1`,
      `write claude/${CONVERSATION} locked=1`,
      'unlock claude',
    ]);
  });

  it('should leave a lease with no start when the host cannot report one', async () => {
    // Arrange
    const disk = new FakeDisk();
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    await store.claim(claim({ pid: 10 }), unknown);

    // Assert
    should(stored(disk).holder).eql({ pid: 10 });
  });

  it('should report the live holder and write nothing when another writer holds the conversation', async () => {
    // Arrange
    const disk = new FakeDisk();
    disk.running.set(10, 5);
    disk.files.set(`claude/${CONVERSATION}`, JSON.stringify(lease({ pid: 10, start: 5 })));
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    const outcome = await store.claim(claim({ pid: 11 }), unknown);

    // Assert
    should(outcome).eql({ kind: 'held', lease: lease({ pid: 10, start: 5 }) });
    should(disk.calls.filter(call => call.startsWith('write'))).be.empty();
  });

  it('should keep the original since when the same session renews its lease', async () => {
    // Arrange
    const disk = new FakeDisk();
    disk.files.set(`claude/${CONVERSATION}`, JSON.stringify(lease({ pid: 10, session: 's-1' })));
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    const outcome = await store.claim(claim({ pid: 55, session: 's-1' }), unknown);

    // Assert
    should(outcome.kind === 'claimed' && outcome.decision).equal('renew');
    should(stored(disk).since).equal('2026-10-13T14:02:09.000Z');
    should(stored(disk).holder.pid).equal(55);
  });

  it('should take over a lease whose holder is gone and say it is a new writer since now', async () => {
    // Arrange
    const disk = new FakeDisk();
    disk.files.set(`claude/${CONVERSATION}`, JSON.stringify(lease({ pid: 10, start: 5 })));
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    const outcome = await store.claim(claim({ pid: 11 }), unknown);

    // Assert
    should(outcome.kind === 'claimed' && outcome.decision).equal('take-over');
    should(stored(disk).since).equal('2026-11-15T10:00:00.000Z');
  });

  it('should ask whether the holding session is still writing, and let that answer decide', async () => {
    // Arrange
    const disk = new FakeDisk();
    disk.files.set(`claude/${CONVERSATION}`, JSON.stringify(lease({ pid: 10, start: 5, session: 's-1' })));
    const store = new ConversationLeaseStore(disk, () => NOW);
    const asked: string[] = [];

    // Act
    const outcome = await store.claim(claim({ pid: 11, session: 's-2' }), async session => {
      asked.push(session);
      return 'live';
    });

    // Assert
    should(asked).eql(['s-1']);
    should(outcome.kind).equal('held');
  });

  it('should create over a file that is not a lease for this conversation', async () => {
    // Arrange
    const disk = new FakeDisk();
    const store = new ConversationLeaseStore(disk, () => NOW);
    const impostors = ['not json', '{"v":2}', JSON.stringify(lease({ pid: 10, start: 5 }, OTHER))];

    // Act
    const outcomes = [];
    for (const text of impostors) {
      disk.files.set(`claude/${CONVERSATION}`, text);
      outcomes.push(await store.claim(claim({ pid: 11 }), unknown));
    }

    // Assert
    should(outcomes.map(outcome => outcome.kind === 'claimed' && outcome.decision)).eql(['create', 'create', 'create']);
  });

  it('should refuse a conversation id that is not one before touching the disk', async () => {
    // Arrange
    const disk = new FakeDisk();
    const store = new ConversationLeaseStore(disk, () => NOW);
    const escaping = {
      harness: 'claude',
      conversation: '../escape',
      holder: { pid: 1 },
    } as unknown as ConversationLeaseClaim;

    // Act
    const claiming = store.claim(escaping, unknown);

    // Assert
    await should(claiming).be.rejected();
    should(disk.calls).be.empty();
  });

  it('should release every lease one session holds in every pool, and no one else', async () => {
    // Arrange
    const disk = new FakeDisk();
    disk.files.set(`claude/${CONVERSATION}`, JSON.stringify(lease({ pid: 10, session: 's-1' })));
    disk.files.set(`claude/${OTHER}`, JSON.stringify(lease({ pid: 10, session: 's-2' }, OTHER)));
    disk.files.set(
      `codex/${CONVERSATION}`,
      JSON.stringify({ ...lease({ pid: 10, session: 's-1' }), harness: 'codex' }),
    );
    disk.files.set('claude/not-a-lease', 'garbage');
    disk.files.set('claude/.hidden', '{}');
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    const released = await store.releaseSession('s-1');

    // Assert
    should(released).eql([CONVERSATION, CONVERSATION]);
    should([...disk.files.keys()].sort()).eql(['claude/.hidden', `claude/${OTHER}`, 'claude/not-a-lease']);
    should(disk.calls.filter(call => call.startsWith('remove')).every(call => call.endsWith('locked=1'))).be.true();
  });

  it('should bound what a disk may be asked to read to a few kilobytes', () => {
    // Assert
    should(MAX_LEASE_BYTES).equal(64 * 1024);
  });
});

const DAY_MS = 24 * 60 * 60 * 1000;
const TWO_DAYS_AGO = NOW.getTime() - 2 * DAY_MS;
const idOf = (n: number): ConversationId => ConversationIdSchema.parse(`c${String(n).padStart(8, '0')}`);
const yieldTurn = async (): Promise<void> => {
  await Bun.sleep(0);
};
const daysAgo = (days: number): number => NOW.getTime() - days * DAY_MS;

/** A lease for `conversation` in the pool, last written at `modified` (epoch ms). */
function put(
  disk: FakeDisk,
  conversation: ConversationId,
  holder: ConversationLeaseRecord['holder'],
  modified: number,
) {
  disk.files.set(`claude/${conversation}`, JSON.stringify(lease(holder, conversation)));
  disk.modified.set(`claude/${conversation}`, modified);
}

/** What this home says of each session; one it does not name has no record. */
const standingOf =
  (answers: Record<string, SweepStanding>): SweepStandingOf =>
  async session =>
    answers[session] ?? 'no-record';

describe('ConversationLeaseStore.releaseSession with a large pool', () => {
  it('should hold the lock for a batch of reads at most, with no lookup under it, while 15,000 leases are released and swept', async () => {
    // Arrange
    const disk = new FakeDisk();
    for (let n = 0; n < 15_000; n += 1) put(disk, idOf(n), { pid: 4_000_000 + n }, TWO_DAYS_AGO);
    const own = [idOf(20_001), idOf(20_002)];
    for (const id of own) put(disk, id, { pid: 10, session: 's-1' }, NOW.getTime());
    const store = new ConversationLeaseStore(disk, () => NOW);
    const fresh = ConversationIdSchema.parse('9d8e7f6a-5b4c-4d3e-8f2a-1b0c9d8e7f6a');
    const finished: string[] = [];

    // Act
    const releasing = store.releaseSession('s-1').then(released => {
      finished.push('release');
      return released;
    });
    const sweeping = store.sweep(standingOf({ 's-1': 'ended' }), { pause: yieldTurn }).then(removed => {
      finished.push('sweep');
      return removed;
    });
    await yieldTurn();
    const claiming = store
      .claim({ harness: 'claude', conversation: fresh, holder: { pid: 11 } }, unknown)
      .then(outcome => {
        finished.push('claim');
        return outcome;
      });
    const [released, removed, outcome] = await Promise.all([releasing, sweeping, claiming]);

    // Assert
    should(outcome.kind).equal('claimed');
    should(finished.indexOf('claim')).be.below(finished.indexOf('sweep'));
    should([...released].sort()).eql([...own].sort());
    should(removed).equal(15_000);
    should(Math.max(...disk.readsPerHold)).be.belowOrEqual(20);
    should(disk.probesUnderLock).equal(0);
  });

  it('should free only the leases the session holds, one short hold of the lock each', async () => {
    // Arrange
    const disk = new FakeDisk();
    disk.files.set(`claude/${CONVERSATION}`, JSON.stringify(lease({ pid: 10, session: 's-1' })));
    disk.files.set(`claude/${OTHER}`, JSON.stringify(lease({ pid: 10, session: 's-2' }, OTHER)));
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    const released = await store.releaseSession('s-1');

    // Assert
    should(released).eql([CONVERSATION]);
    should([...disk.files.keys()]).eql([`claude/${OTHER}`]);
    should(disk.readsPerHold.filter(reads => reads > 0)).eql([1]);
  });

  it('should leave a lease another session took over between the look and the lock', async () => {
    // Arrange
    const disk = new FakeDisk();
    disk.files.set(`claude/${CONVERSATION}`, JSON.stringify(lease({ pid: 10, session: 's-1' })));
    disk.beforeLock = () => {
      disk.files.set(`claude/${CONVERSATION}`, JSON.stringify(lease({ pid: 12, session: 's-2' })));
    };
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    const released = await store.releaseSession('s-1');

    // Assert
    should(released).eql([]);
    should(stored(disk).holder.session).equal('s-2');
  });

  it('should release the rest, and answer what it released, when one lease cannot be read or removed', async () => {
    // Arrange
    const disk = new FakeDisk();
    const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(idOf);
    for (const id of ids) put(disk, id, { pid: 10, session: 's-1' }, NOW.getTime());
    disk.failingReads.add(`claude/${ids[2]}`);
    disk.failingRemovals.add(`claude/${ids[6]}`);
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    const released = await store.releaseSession('s-1');

    // Assert
    should([...released].sort()).eql(ids.filter((_, index) => index !== 2 && index !== 6).sort());
    should(disk.files.has(`claude/${ids[2]}`)).be.true();
    should(disk.files.has(`claude/${ids[6]}`)).be.true();
  });
});

describe('sweepVerdict', () => {
  const holder = { pid: 10, start: 5 };
  const dead = { state: 'gone' } as const;

  it('should keep a lease whose session this home knows to be live, however old', () => {
    // Assert
    should(sweepVerdict(lease({ ...holder, session: 's' }), 400 * DAY_MS, 'live', dead)).be.false();
  });

  it('should remove a lease of an ended session once it is a day old, and not before', () => {
    // Assert
    should(sweepVerdict(lease({ ...holder, session: 's' }), 2 * DAY_MS, 'ended', undefined)).be.true();
    should(sweepVerdict(lease({ ...holder, session: 's' }), DAY_MS / 2, 'ended', undefined)).be.false();
  });

  it('should never remove a lease whose session this home has no record of, whatever its age and process', () => {
    // Assert
    should(sweepVerdict(lease({ ...holder, session: 's' }), 31 * DAY_MS, 'no-record', dead)).be.false();
  });

  it('should keep a lease whose session record could not be read', () => {
    // Assert
    should(sweepVerdict(lease({ ...holder, session: 's' }), 31 * DAY_MS, 'unreadable', dead)).be.false();
  });

  it('should remove a terminal lease only when its process is CONFIRMED gone and it is a day old', () => {
    // Assert
    should(sweepVerdict(lease(holder), 2 * DAY_MS, undefined, dead)).be.true();
    should(sweepVerdict(lease(holder), DAY_MS / 2, undefined, dead)).be.false();
    should(sweepVerdict(lease(holder), 2 * DAY_MS, undefined, { state: 'running', start: 5 })).be.false();
    should(sweepVerdict(lease(holder), 2 * DAY_MS, undefined, { state: 'running', start: 6 })).be.true();
    should(sweepVerdict(lease(holder), 2 * DAY_MS, undefined, { state: 'running', start: undefined })).be.false();
    should(sweepVerdict(lease({ pid: 10 }), 2 * DAY_MS, undefined, { state: 'running', start: 6 })).be.false();
    should(sweepVerdict(lease(holder), 2 * DAY_MS, undefined, { state: 'unknown' })).be.false();
  });

  it('should remove text that is not a lease once it is a day old', () => {
    // Assert
    should(sweepVerdict(undefined, 2 * DAY_MS, undefined, undefined)).be.true();
    should(sweepVerdict(undefined, DAY_MS / 2, undefined, undefined)).be.false();
  });
});

describe('ConversationLeaseStore.sweep', () => {
  it('should apply the table to real leases: keep a live session with a dead pid, a live pid, a young lease and a session with no record; remove the rest', async () => {
    // Arrange
    const disk = new FakeDisk();
    disk.running.set(10, 5);
    disk.running.set(30, 999);
    const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(idOf) as [
      ConversationId,
      ConversationId,
      ConversationId,
      ConversationId,
      ConversationId,
      ConversationId,
      ConversationId,
      ConversationId,
      ConversationId,
      ConversationId,
    ];
    const [
      liveSession,
      livePid,
      young,
      reused,
      deadPid,
      endedSession,
      noRecord,
      unreadableOld,
      unreadableYoung,
      probeUnknown,
    ] = ids;
    put(disk, liveSession, { pid: 99, start: 5, session: 's-live' }, TWO_DAYS_AGO);
    put(disk, livePid, { pid: 10, start: 5 }, TWO_DAYS_AGO);
    put(disk, young, { pid: 98 }, daysAgo(0.5));
    put(disk, reused, { pid: 30, start: 5 }, TWO_DAYS_AGO);
    put(disk, deadPid, { pid: 97 }, TWO_DAYS_AGO);
    put(disk, endedSession, { pid: 10, start: 5, session: 's-ended' }, TWO_DAYS_AGO);
    put(disk, noRecord, { pid: 96, session: 's-elsewhere' }, daysAgo(40));
    disk.files.set(`claude/${unreadableOld}`, 'not json');
    disk.modified.set(`claude/${unreadableOld}`, TWO_DAYS_AGO);
    disk.files.set(`claude/${unreadableYoung}`, 'not json');
    disk.modified.set(`claude/${unreadableYoung}`, daysAgo(0.5));
    put(disk, probeUnknown, { pid: 95 }, TWO_DAYS_AGO);
    disk.probes.set(95, { state: 'unknown' });
    disk.files.set('claude/not-a-lease.txt', 'x');
    disk.modified.set('claude/not-a-lease.txt', TWO_DAYS_AGO);
    disk.files.set('claude/.hidden', 'x');
    disk.modified.set('claude/.hidden', TWO_DAYS_AGO);
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    const removed = await store.sweep(standingOf({ 's-live': 'live', 's-ended': 'ended' }), { pause: yieldTurn });

    // Assert
    should(removed).equal(4);
    should([...disk.files.keys()].sort()).eql(
      [liveSession, livePid, young, noRecord, unreadableYoung, probeUnknown]
        .map(id => `claude/${id}`)
        .concat(['claude/.hidden', 'claude/not-a-lease.txt'])
        .sort(),
    );
  });

  it('should keep the lease of a session another home runs (no record here) even when its pid is live here', async () => {
    // Arrange
    const disk = new FakeDisk();
    disk.running.set(10, 5);
    put(disk, idOf(1), { pid: 10, start: 5, session: 's-home-b' }, daysAgo(60));
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    const removed = await store.sweep(standingOf({}), { pause: yieldTurn });

    // Assert
    should(removed).equal(0);
  });

  it('should keep a lease when the session record cannot be read', async () => {
    // Arrange
    const disk = new FakeDisk();
    put(disk, idOf(1), { pid: 10, session: 's-1' }, daysAgo(60));
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    const removed = await store.sweep(async () => await Promise.reject(new Error('read failed')), { pause: yieldTurn });

    // Assert
    should(removed).equal(0);
    should(disk.files.size).equal(1);
  });

  it('should keep a lease after 31 days when its home died before the lease moved to the pane', async () => {
    // Arrange: the daemon named the session and died; nothing here records it, and its own pid is gone.
    const disk = new FakeDisk();
    put(disk, idOf(1), { pid: 4_000_001, session: 's-died-early' }, daysAgo(31));
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    const removed = await store.sweep(standingOf({}), { pause: yieldTurn });

    // Assert
    should(removed).equal(0);
  });

  it('should make no session or process lookup under the lock, with 50 slow holders', async () => {
    // Arrange
    const disk = new FakeDisk();
    for (let n = 0; n < 50; n += 1) put(disk, idOf(n), { pid: 10, session: `s-${String(n)}` }, TWO_DAYS_AGO);
    const store = new ConversationLeaseStore(disk, () => NOW);
    let underLock = 0;
    const slow: SweepStandingOf = async () => {
      if (disk.insideHold()) underLock += 1;
      await Bun.sleep(1);
      return 'ended';
    };

    // Act
    const removed = await store.sweep(slow, { pause: yieldTurn });

    // Assert
    should(removed).equal(50);
    should(underLock).equal(0);
    should(disk.probesUnderLock).equal(0);
  });

  it('should keep a lease a renewal rewrote with the SAME text between the look and the lock', async () => {
    // Arrange
    const disk = new FakeDisk();
    put(disk, idOf(1), { pid: 97 }, TWO_DAYS_AGO);
    put(disk, idOf(2), { pid: 98 }, TWO_DAYS_AGO);
    disk.beforeLock = () => {
      // The same writer renews lease 1: the text is identical, only the modified time moves.
      disk.modified.set(`claude/${idOf(1)}`, NOW.getTime());
    };
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    const removed = await store.sweep(standingOf({}), { pause: yieldTurn });

    // Assert
    should(removed).equal(1);
    should([...disk.files.keys()]).eql([`claude/${idOf(1)}`]);
  });

  it('should keep a lease whose text changed between the look and the lock', async () => {
    // Arrange
    const disk = new FakeDisk();
    put(disk, idOf(1), { pid: 97 }, TWO_DAYS_AGO);
    disk.beforeLock = () => {
      disk.files.set(`claude/${idOf(1)}`, JSON.stringify(lease({ pid: 98, session: 's-new' }, idOf(1))));
    };
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    const removed = await store.sweep(standingOf({ 's-new': 'live' }), { pause: yieldTurn });

    // Assert
    should(removed).equal(0);
    should(disk.files.size).equal(1);
  });

  it('should skip the one lease that fails and sweep the other nine', async () => {
    // Arrange
    const disk = new FakeDisk();
    const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(idOf);
    for (const id of ids) put(disk, id, { pid: 4_000_000 }, TWO_DAYS_AGO);
    disk.failingReads.add(`claude/${ids[0]}`);
    disk.failingRemovals.add(`claude/${ids[5]}`);
    const store = new ConversationLeaseStore(disk, () => NOW);

    // Act
    const removed = await store.sweep(standingOf({}), { pause: yieldTurn });

    // Assert
    should(removed).equal(8);
    should([...disk.files.keys()].sort()).eql([`claude/${ids[0]}`, `claude/${ids[5]}`].sort());
  });

  it('should pause between batches of 20 and hold the lock for one batch at a time', async () => {
    // Arrange
    const disk = new FakeDisk();
    for (let n = 0; n < 50; n += 1) put(disk, idOf(n), { pid: 4_000_000 + n }, TWO_DAYS_AGO);
    const store = new ConversationLeaseStore(disk, () => NOW);
    const pauses: number[] = [];

    // Act
    const removed = await store.sweep(standingOf({}), { pause: async ms => void pauses.push(ms) });

    // Assert
    should(removed).equal(50);
    should(pauses.length).equal(2);
    should(disk.readsPerHold.filter(reads => reads > 0)).eql([20, 20, 10]);
  });
});
