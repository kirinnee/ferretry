import { AsyncLocalStorage } from 'node:async_hooks';
import { utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import should from 'should';
import {
  type ConversationHolderStanding,
  type SweepStanding,
  type ConversationId,
  type ConversationLeaseDisk,
  ConversationIdSchema,
  ConversationLeaseStore,
  type HistoryHarness,
} from '../../../contract/conversation-lease.ts';

const DAY_S = 24 * 60 * 60;
const idOf = (n: number): ConversationId => ConversationIdSchema.parse(`c${String(n).padStart(8, '0')}`);

/** A disk that counts the reads each hold of the pool's lock makes, over the real one it wraps. */
class CountingDisk implements ConversationLeaseDisk {
  readonly readsPerHold: number[] = [];
  /** The hold the running code is inside of: a read outside every hold is not counted. */
  private readonly hold = new AsyncLocalStorage<{ reads: number }>();
  constructor(private readonly inner: ConversationLeaseDisk) {}
  async exclusive<T>(harness: HistoryHarness, work: () => Promise<T>): Promise<T> {
    return await this.inner.exclusive(harness, async () => {
      const counter = { reads: 0 };
      try {
        return await this.hold.run(counter, work);
      } finally {
        this.readsPerHold.push(counter.reads);
      }
    });
  }
  async read(harness: HistoryHarness, conversation: ConversationId): Promise<string | undefined> {
    const counter = this.hold.getStore();
    if (counter !== undefined) counter.reads += 1;
    return await this.inner.read(harness, conversation);
  }
  write(harness: HistoryHarness, conversation: ConversationId, text: string) {
    return this.inner.write(harness, conversation, text);
  }
  remove(harness: HistoryHarness, conversation: ConversationId) {
    return this.inner.remove(harness, conversation);
  }
  list(harness: HistoryHarness) {
    return this.inner.list(harness);
  }
  modifiedAt(harness: HistoryHarness, conversation: ConversationId) {
    return this.inner.modifiedAt(harness, conversation);
  }
  startOf(pid: number) {
    return this.inner.startOf(pid);
  }
  probe(pid: number) {
    return this.inner.probe(pid);
  }
}

/**
 * The sweep and the release on REAL files, whatever disk adapter is handed in: many stale leases, one claim that must get
 * in while a release and a sweep run, and the keep/remove verdict of each kind of lease.
 *
 * @param pool the pool's folder (the disk's `claude` folder), where a file's age is set.
 */
export async function runLeaseSweepScenario(real: ConversationLeaseDisk, pool: string): Promise<void> {
  // Arrange
  const disk = new CountingDisk(real);
  const store = new ConversationLeaseStore(disk, () => new Date());
  const me = await real.startOf(process.pid);
  if (me === undefined) throw new Error('this process has no start time to lease with');
  const lease = (conversation: ConversationId, holder: Record<string, unknown>) =>
    JSON.stringify({ v: 1, harness: 'claude', conversation, holder, since: '2026-01-01T00:00:00.000Z' });
  const age = async (conversation: ConversationId, days: number) => {
    const when = Date.now() / 1000 - days * DAY_S;
    await utimes(join(pool, `${conversation}.lease`), when, when);
  };
  const put = async (conversation: ConversationId, holder: Record<string, unknown>, days: number) => {
    await real.write('claude', conversation, lease(conversation, holder));
    await age(conversation, days);
  };
  const STALE = 600;
  for (let n = 0; n < STALE; n += 1) await put(idOf(n), { pid: 2_000_000_000 - n }, 2);
  const [liveSession, livePid, young, reused, unreadable, mine, theirs] = [
    1001, 1002, 1003, 1004, 1005, 1006, 1007,
  ].map(idOf) as [
    ConversationId,
    ConversationId,
    ConversationId,
    ConversationId,
    ConversationId,
    ConversationId,
    ConversationId,
  ];
  await put(liveSession, { pid: 2_000_000_100, session: 's-live' }, 2);
  await put(livePid, { pid: process.pid, start: me }, 2);
  await put(young, { pid: 2_000_000_101 }, 0.5);
  await put(reused, { pid: process.pid, start: me + 1 }, 2);
  await writeFile(join(pool, `${unreadable}.lease`), 'not json');
  await age(unreadable, 2);
  await writeFile(join(pool, 'notes.txt'), 'keep');
  await put(mine, { pid: process.pid, start: me, session: 's-mine' }, 0);
  await put(theirs, { pid: process.pid, start: me, session: 's-theirs' }, 0);
  const sweepStanding = async (session: string): Promise<SweepStanding> =>
    session === 's-live' || session === 's-theirs' ? 'live' : 'no-record';
  const standing = async (): Promise<ConversationHolderStanding> => 'unknown';
  const fresh = ConversationIdSchema.parse('9d8e7f6a-5b4c-4d3e-8f2a-1b0c9d8e7f6a');
  const started = Date.now();

  // Act
  const releasing = store.releaseSession('s-mine');
  // Longer than the lock poll (10 ms), as the real pause is: a pause shorter than the poll lets the sweep take the lock again before a waiting claimant looks.
  const sweeping = store.sweep(sweepStanding, { pause: async () => await Bun.sleep(15) });
  await Bun.sleep(0);
  const claiming = store.claim({ harness: 'claude', conversation: fresh, holder: { pid: process.pid } }, standing);
  const [released, removed, outcome] = await Promise.all([releasing, sweeping, claiming]);

  // Assert
  should(outcome.kind).equal('claimed');
  should(released).eql([mine]);
  // 600 dead + a reused pid + an unreadable file.
  should(removed).equal(STALE + 2);
  should([...(await real.list('claude'))].sort()).eql([fresh, liveSession, livePid, young, theirs].sort());
  should(await real.read('claude', theirs)).not.be.undefined();
  should(Math.max(...disk.readsPerHold)).be.belowOrEqual(20);
  should(Date.now() - started).be.below(60_000);
}
