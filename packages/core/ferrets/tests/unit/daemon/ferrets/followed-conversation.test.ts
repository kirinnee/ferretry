import { describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { ConversationIdSchema, ConversationLeaseStore } from '../../../../contract/conversation-lease.ts';
import {
  type ConversationFollowProof,
  type FerretId,
  type FerretRecord,
  PERSON_ORIGIN,
} from '../../../../contract/index.ts';
import { ferretId } from '../../../../contract/testing/index.ts';
import { FOLLOW_RETRY_MS, FollowedConversations } from '../../../../daemon/lib/ferrets/followed-conversation.ts';
import type { FerretLaunchLeases } from '../../../../daemon/lib/ferrets/launch-leases.ts';
import { FerretsService } from '../../../../daemon/lib/ferrets/service.ts';
import {
  ConversationLeases,
  registryLeaseSessions,
} from '../../../../daemon/lib/session/lifecycle/conversation-leases.ts';
import { factsOfKey } from '../../../support/daemon/harness-facts.ts';
import { MemoryLeaseDisk } from '../../../support/daemon/memory-lease-disk.ts';
import { additivesFixture } from './additives-fixture.ts';

/**
 * A running ferret whose harness goes on in ANOTHER conversation by itself (Claude's Copy and continue, `/clear`): the
 * report is judged by the harness's proof and by Ferrets' own rules (another ferret's conversation, a live writer's lease,
 * the ferret's own queue), written, and FINISHED by the ferret's later reports if a step could not be done at once.
 * Fakes only: the REAL service, registry and lease store, a fake harness.
 */

const OLD = '0b7e4c1a-1d2f-4c3b-9a8e-7f6d5c4b3a21';
const NEW = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const THIRD = '55555555-5555-4555-8555-555555555555';
const NOW = new Date('2026-12-22T10:00:00.000Z');
const YES: ConversationFollowProof = { proved: true, cleared: false, size: 100 };
/** The held conversation came from the reported one: the lineage says so, and only the journal can say it was this ferret's. */
const BACK: ConversationFollowProof = { proved: true, cleared: true, back: true, size: 80 };
const MISSING: ConversationFollowProof = {
  proved: false,
  why: 'the conversation file is not there yet',
  missing: true,
};

function world(proofs: readonly ConversationFollowProof[] = [YES]) {
  const base = additivesFixture();
  const disk = new MemoryLeaseDisk();
  const store = new ConversationLeaseStore(disk, () => NOW);
  const leases = new ConversationLeases(
    store,
    registryLeaseSessions(base.registry, async () => ({ status: 'running' }), factsOfKey),
    4000,
  );
  const service = new FerretsService(base.registry, base.tokens, { ...base.ports, leases });
  const asked: { reported: string; bound: string }[] = [];
  /** What Ferrets said it had typed, as each question to the harness carried it. */
  const askedTyped: (readonly { text: string; atMs: number }[] | undefined)[] = [];
  const homes: string[] = [];
  /** `home` is the conversation the harness's own home names now: a launch on OLD wrote it. */
  const control = {
    home: OLD,
    holdersFail: false,
    journalFails: false,
    claimFails: false,
    onExclusive: undefined as (() => void) | undefined,
    homeFails: false,
    pid: 1001 as number | undefined,
    moveFails: false,
    moves: 0,
    typedNow: [] as readonly { text: string; atMs: number }[],
  };
  let answered = 0;
  base.harness.followedConversation = async ({ reported, bound, typed }) => {
    asked.push({ reported, bound });
    askedTyped.push(typed);
    const proof = proofs[Math.min(answered, proofs.length - 1)] ?? YES;
    answered += 1;
    return proof;
  };
  base.harness.followConversation = async (_ferret, conversation) => {
    if (control.homeFails) throw new Error('disk full');
    const changed = control.home !== conversation;
    if (changed) homes.push(conversation);
    control.home = conversation;
    return changed;
  };
  const sleeps: number[] = [];
  const warns: string[] = [];
  const queued: FerretId[] = [];
  let onSleep: (() => Promise<void>) | undefined;
  /** The lease port as the follower sees it, with the one failure a test can switch on. */
  const port: FerretLaunchLeases = {
    claimConversation: async (ferret, conversation) => {
      if (control.claimFails) throw new Error('the lease store cannot be read');
      await leases.claimConversation(ferret, conversation);
    },
    moveConversationToPane: async (ferret, conversation, pid) => {
      control.moves += 1;
      if (control.moveFails) throw new Error('the lease store is busy');
      await leases.moveConversationToPane(ferret, conversation, pid);
    },
    release: async ferret => await leases.release(ferret),
    releaseExcept: async (ferret, conversation) => await leases.releaseExcept(ferret, conversation),
  };
  const make = () =>
    new FollowedConversations({
      record: ferret => base.registry.get(ferret),
      holdersOf: (conversation, except) => {
        if (control.holdersFail) throw new Error('registry offline');
        return base.registry
          .list()
          .filter(
            summary => summary.id !== except && base.registry.get(summary.id)?.harnessConversation === conversation,
          )
          .map(summary => summary.id);
      },
      harness: () => base.harness,
      leases: port,
      panePid: async () => control.pid,
      exclusive: async (ferret, work) => {
        queued.push(ferret);
        return await service.exclusive(ferret, async () => {
          control.onExclusive?.();
          return await work();
        });
      },
      recordFollowed: async (ferret, from, to, change) =>
        await service.recordFollowedConversation(ferret, from, to, change),
      history: async (_ferret, type, data) => {
        base.history.push({ type, data });
      },
      heldBefore: async (_ferret, conversation) => {
        if (control.journalFails) throw new Error('the journal cannot be read');
        return base.history.some(
          event =>
            event.type === 'session.conversation_followed' &&
            (event.data.from === conversation || event.data.to === conversation),
        );
      },
      typed: () => control.typedNow,
      warn: sentence => void warns.push(sentence),
      sleep: async ms => {
        sleeps.push(ms);
        await onSleep?.();
      },
    });
  const follower = make();
  /** The ferret as a launch leaves it: running on a pane, resumed on OLD, its lease held by the pane. */
  const runningOn = async (conversation: string = OLD): Promise<FerretRecord> => {
    base.registry.put({ ...(base.registry.get(base.id) as FerretRecord), harnessConversation: conversation });
    const resumed = await service.resume(base.id, undefined, { origin: PERSON_ORIGIN });
    expect(resumed.ok).toBe(true);
    return base.registry.get(base.id) as FerretRecord;
  };
  const only = (type: string) => base.history.filter(event => event.type === type);
  const recorded = () => base.registry.get(base.id)?.harnessConversation;
  const holder = (conversation: string) => disk.lease('claude', conversation)?.holder;
  return {
    ...base,
    disk,
    store,
    leases,
    service,
    follower,
    make,
    asked,
    askedTyped,
    homes,
    control,
    warns,
    sleeps,
    queued,
    runningOn,
    only,
    recorded,
    holder,
    whenSleeping: (work: () => Promise<void>) => {
      onSleep = work;
    },
  };
}

describe('a ferret whose harness went on in another conversation by itself', () => {
  test('is followed once the harness proves it: record, home, leases and journal, under its own queue', async () => {
    const w = world();
    const before = await w.runningOn();
    expect(w.holder(OLD)).toMatchObject({ session: w.id, pid: 1001 });

    expect(await w.follower.follow(w.id, NEW)).toBe('followed');

    expect(w.asked).toEqual([{ reported: NEW, bound: OLD }]);
    expect(w.recorded()).toBe(NEW);
    expect(w.homes).toEqual([NEW]);
    expect(w.queued).toEqual([w.id]);
    // The new conversation is the pane's; the old one is no longer held by this ferret.
    expect(w.holder(NEW)).toMatchObject({ session: w.id, pid: 1001 });
    expect(w.holder(OLD)).toBeUndefined();
    expect(w.only('session.conversation_followed')).toEqual([
      { type: 'session.conversation_followed', data: { from: OLD, to: NEW } },
    ]);
    expect(w.only('session.conversation_not_followed')).toEqual([]);
    // Nothing else of the record moved: still the same pane, still running.
    expect(w.registry.get(w.id)).toMatchObject({ handle: before.handle, state: before.state });
  });

  test('hands the harness what Ferretry typed into the pane lately with every question, nothing when it typed nothing', async () => {
    const w = world([MISSING, YES]);
    await w.runningOn();
    w.control.typedNow = [
      { text: 'hello after the clear', atMs: 1_000 },
      { text: 'and one more', atMs: 2_000 },
    ];
    expect(await w.follower.follow(w.id, NEW)).toBe('followed');
    // The file was not there yet, so the harness was asked twice: both questions carry the texts.
    expect(w.askedTyped).toEqual([w.control.typedNow, w.control.typedNow]);
    const quiet = world();
    await quiet.runningOn();
    expect(await quiet.follower.follow(quiet.id, NEW)).toBe('followed');
    expect(quiet.askedTyped).toEqual([[]]);
  });

  test('stays a ferret that ran: its launches and their count are kept and it always names a conversation, there and back', async () => {
    const w = world([YES, BACK]);
    const { launchCount, launches } = await w.runningOn();
    expect(launchCount).toBeGreaterThan(0);
    expect(launches?.length).toBeGreaterThan(0);

    for (const reported of [NEW, OLD]) {
      expect(await w.follower.follow(w.id, reported)).toBe('followed');
      // Exactly what `firstTaskOwed` reads to tell a ferret that never ran: a first task is never typed a second time.
      expect(w.registry.get(w.id)).toMatchObject({ launchCount, launches, harnessConversation: reported });
    }
  });

  test('is resumed on the new conversation by a Restart, a resume and a revive from then on', async () => {
    const w = world();
    await w.runningOn();
    await w.follower.follow(w.id, NEW);
    w.harness.resumed.length = 0;

    const restarted = await w.service.resume(w.id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true });

    expect(restarted.ok).toBe(true);
    expect(w.harness.resumed).toEqual([NEW]);
  });

  test('also moves the transcript provenance that named the old conversation, and no other', async () => {
    const w = world();
    const running = await w.runningOn();
    const transcript = {
      v: 1 as const,
      home: '/homes/fern',
      harnessSessionId: OLD,
      identity: 'minted' as const,
      file: `projects/-work/${OLD}.jsonl`,
      resolvedAt: instantFromEpochMs(Date.parse('2026-12-22T09:00:00.000Z')),
    };
    w.registry.put({ ...running, transcript } as FerretRecord);

    await w.follower.follow(w.id, NEW);

    expect(w.registry.get(w.id)?.transcript).toMatchObject({
      harnessSessionId: NEW,
      file: `projects/-work/${NEW}.jsonl`,
      home: '/homes/fern',
    });
  });

  test('after a /clear says an earlier conversation is not counted; the spend boundary of a fork is left behind', async () => {
    const w = world([{ proved: true, cleared: true, size: 5_000 }]);
    const running = await w.runningOn();
    w.registry.put({ ...running, spendFrom: { conversation: OLD, offset: 700 } });

    await w.follower.follow(w.id, NEW);

    const held = w.registry.get(w.id);
    expect(held?.earlierConversation).toBe(true);
    expect(held?.harnessConversation).toBe(NEW);
    // The reader ignores a boundary that names another conversation than the record's: a fresh file inherited nothing.
    expect(held?.spendFrom).toEqual({ conversation: OLD, offset: 700 });
  });

  test('after a copy keeps the spend boundary on a conversation that is really in the record, so the source is not counted twice', async () => {
    const w = world([{ proved: true, cleared: false, size: 5_000 }]);
    const running = await w.runningOn();
    w.registry.put({ ...running, spendFrom: { conversation: OLD, offset: 700 } });

    await w.follower.follow(w.id, NEW);

    const held = w.registry.get(w.id);
    expect(held?.spendFrom).toEqual({ conversation: NEW, offset: 5_000 });
    expect(held?.spendFrom?.conversation).toBe(held?.harnessConversation);
    // A copy says nothing new about earlier conversations: the flag is what the launch left.
    expect(held?.earlierConversation).toBe(running.earlierConversation);
    // A ferret that was not started from another one has no boundary and gets none.
    const plain = world([{ proved: true, cleared: false, size: 5_000 }]);
    await plain.runningOn();
    await plain.follower.follow(plain.id, NEW);
    expect(plain.registry.get(plain.id)?.spendFrom).toBeUndefined();
  });

  test('is not followed without the proof: nothing changes, and the refusal is journalled once per id', async () => {
    const w = world([{ proved: false, why: 'the file does not say it came from this ferret’s conversation' }]);
    await w.runningOn();

    expect(await w.follower.follow(w.id, NEW)).toBe('not-followed');
    expect(await w.follower.follow(w.id, NEW)).toBe('not-followed');
    expect(await w.follower.follow(w.id, THIRD)).toBe('not-followed');

    expect(w.recorded()).toBe(OLD);
    expect(w.homes).toEqual([]);
    expect(w.holder(NEW)).toBeUndefined();
    expect(w.holder(OLD)?.session).toBe(w.id);
    expect(w.only('session.conversation_followed')).toEqual([]);
    expect(w.only('session.conversation_not_followed').map(event => event.data.to)).toEqual([NEW, THIRD]);
  });

  test('is not followed into a conversation ANOTHER ferret’s record names, even with the proof and no lease in the way', async () => {
    const w = world();
    const running = await w.runningOn();
    // A stopped ferret keeps naming its conversation but holds no lease of it: only the record can refuse.
    w.registry.put({
      ...running,
      id: ferretId('other'),
      name: 'other',
      state: 'stopped',
      handle: undefined,
      harnessConversation: NEW,
    });

    expect(await w.follower.follow(w.id, NEW)).toBe('not-followed');

    expect(w.recorded()).toBe(OLD);
    expect(w.homes).toEqual([]);
    expect(w.only('session.conversation_not_followed')).toEqual([
      { type: 'session.conversation_not_followed', data: { to: NEW, why: 'that conversation is another ferret’s' } },
    ]);
  });

  test('is not followed into a conversation another live writer holds the lease of', async () => {
    const w = world();
    await w.runningOn();
    await w.store.claim(
      {
        harness: 'claude',
        conversation: ConversationIdSchema.parse(NEW),
        holder: { pid: process.pid, session: 'a-terminal' },
      },
      async () => 'live',
    );

    expect(await w.follower.follow(w.id, NEW)).toBe('not-followed');

    expect(w.recorded()).toBe(OLD);
    expect(w.homes).toEqual([]);
    expect(w.holder(NEW)?.session).toBe('a-terminal');
    expect(w.holder(OLD)?.session).toBe(w.id);
    expect(w.only('session.conversation_not_followed')).toHaveLength(1);
  });

  test('a late report of the old conversation moves the record back, and the next report of the new one sets it right: nothing doubled, no lease lost', async () => {
    const w = world([YES, BACK, YES]);
    await w.runningOn();
    expect(await w.follower.follow(w.id, NEW)).toBe('followed');

    expect(await w.follower.follow(w.id, OLD)).toBe('followed');
    expect(w.asked.at(-1)).toEqual({ reported: OLD, bound: NEW });
    expect([w.recorded(), w.control.home]).toEqual([OLD, OLD]);
    expect(w.holder(OLD)).toMatchObject({ session: w.id, pid: 1001 });
    expect(w.holder(NEW)).toBeUndefined();

    expect(await w.follower.follow(w.id, NEW)).toBe('followed');
    expect(await w.follower.follow(w.id, NEW)).toBe('same');
    expect([w.recorded(), w.control.home]).toEqual([NEW, NEW]);
    expect(w.holder(NEW)).toMatchObject({ session: w.id, pid: 1001 });
    expect(w.holder(OLD)).toBeUndefined();
    expect(w.only('session.conversation_followed').map(event => event.data)).toEqual([
      { from: OLD, to: NEW },
      { from: NEW, to: OLD },
      { from: OLD, to: NEW },
    ]);
    expect(w.only('session.conversation_not_followed')).toEqual([]);
  });

  test('goes back only onto a conversation its own journal says it was in, also after a daemon restart', async () => {
    const w = world([YES, BACK]);
    await w.runningOn();
    expect(await w.follower.follow(w.id, NEW)).toBe('followed');

    expect(await w.make().follow(w.id, OLD)).toBe('followed');
    expect([w.recorded(), w.control.home]).toEqual([OLD, OLD]);
  });

  test('a fork is not taken to the conversation it was forked from, whoever held that one: the lineage alone proves no ownership', async () => {
    // (1) another ferret has conversation THIRD; (2) this ferret was forked from it and runs on OLD; (3) the other one is archived,
    // so no record in the registry names THIRD and nobody holds its lease; (4) a person does /resume of THIRD in this pane.
    const w = world([BACK]);
    await w.runningOn();
    expect(await w.follower.follow(w.id, THIRD)).toBe('not-followed');
    // A step the ferret took itself since then does not open it either, and a journal that cannot be read is a no.
    const later = world([YES, BACK]);
    await later.runningOn();
    expect(await later.follower.follow(later.id, NEW)).toBe('followed');
    expect(await later.follower.follow(later.id, THIRD)).toBe('not-followed');
    later.control.journalFails = true;
    expect(await later.follower.follow(later.id, OLD)).toBe('not-followed');

    expect([w.recorded(), w.control.home, w.homes]).toEqual([OLD, OLD, []]);
    expect(w.holder(OLD)).toMatchObject({ session: w.id, pid: 1001 });
    expect(w.holder(THIRD)).toBeUndefined();
    expect(w.only('session.conversation_not_followed')).toEqual([
      {
        type: 'session.conversation_not_followed',
        data: { to: THIRD, why: 'nothing says that this ferret was in that earlier conversation' },
      },
    ]);
    expect([later.recorded(), later.control.home]).toEqual([NEW, NEW]);
  });

  test('is not taken back to an earlier conversation that another ferret’s record names or another live writer holds', async () => {
    const named = world([YES, BACK]);
    const running = await named.runningOn();
    expect(await named.follower.follow(named.id, NEW)).toBe('followed');
    named.registry.put({ ...running, id: ferretId('other'), name: 'other', state: 'stopped', handle: undefined });
    expect(await named.follower.follow(named.id, OLD)).toBe('not-followed');

    const held = world([YES, BACK]);
    await held.runningOn();
    expect(await held.follower.follow(held.id, NEW)).toBe('followed');
    await held.store.claim(
      {
        harness: 'claude',
        conversation: ConversationIdSchema.parse(OLD),
        holder: { pid: process.pid, session: 'a-terminal' },
      },
      async () => 'live',
    );
    expect(await held.follower.follow(held.id, OLD)).toBe('not-followed');

    for (const w of [named, held]) {
      expect([w.recorded(), w.control.home]).toEqual([NEW, NEW]);
      expect(w.holder(NEW)).toMatchObject({ session: w.id, pid: 1001 });
      expect(w.only('session.conversation_not_followed')).toHaveLength(1);
    }
    expect(held.holder(OLD)?.session).toBe('a-terminal');
  });

  test('is looked at again for about ten seconds when its file is not there yet, and followed when it shows up', async () => {
    const w = world([MISSING, MISSING, YES]);
    await w.runningOn();

    expect(await w.follower.follow(w.id, NEW)).toBe('followed');

    expect(w.sleeps).toEqual([1_000, 2_000]);
    expect(w.asked).toHaveLength(3);
    expect(w.recorded()).toBe(NEW);
    expect(FOLLOW_RETRY_MS.reduce((total, ms) => total + ms, 0)).toBe(10_000);
  });

  test('gives up on a file that never shows up after ten seconds, says so once, and tries again at a later report', async () => {
    const w = world([MISSING]);
    await w.runningOn();

    expect(await w.follower.follow(w.id, NEW)).toBe('not-followed');
    expect(w.sleeps).toEqual([...FOLLOW_RETRY_MS]);
    expect(w.asked).toHaveLength(FOLLOW_RETRY_MS.length + 1);
    // A later report of the same id asks again (and the file is there now), without a second line in the journal.
    w.harness.followedConversation = async () => YES;
    expect(await w.follower.follow(w.id, NEW)).toBe('followed');
    expect(w.recorded()).toBe(NEW);
    expect(w.only('session.conversation_not_followed')).toHaveLength(1);
  });

  test('a report of the same id that comes in while the first is being retried is not lost', async () => {
    // The file appears only after the first report gave up; the second report came in during its retries.
    const w = world([...FOLLOW_RETRY_MS.map(() => MISSING), MISSING, YES]);
    await w.runningOn();
    let second: Promise<unknown> | undefined;
    w.whenSleeping(async () => {
      second ??= w.follower.follow(w.id, NEW);
      expect(await second).toBe('superseded');
    });

    expect(await w.follower.follow(w.id, NEW)).toBe('followed');

    expect(w.recorded()).toBe(NEW);
  });

  test('acts only while it runs, only for a harness that proves, and only on the pane and launch the report came from', async () => {
    const w = world();
    // Stopped: nothing is judged.
    expect(await w.follower.follow(w.id, NEW)).toBe('not-running');
    expect(w.asked).toEqual([]);
    await w.runningOn();
    // A harness that gives no proof follows nothing.
    w.harness.followedConversation = undefined;
    expect(await w.follower.follow(w.id, NEW)).toBe('unsupported');
    // The pane the report came from was replaced while the proof was read: the report is nobody's to act on.
    w.harness.followedConversation = async () => {
      w.registry.put({ ...(w.registry.get(w.id) as FerretRecord), handle: '%99' as never });
      return YES;
    };
    expect(await w.follower.follow(w.id, NEW)).toBe('superseded');
    expect(w.recorded()).toBe(OLD);
    expect(w.homes).toEqual([]);
    // The same pane id handed out again to a LATER launch (the launch count moved) is not the pane the report came from.
    w.registry.put({ ...(w.registry.get(w.id) as FerretRecord), handle: '%7' as never });
    w.harness.followedConversation = async () => {
      const held = w.registry.get(w.id) as FerretRecord;
      w.registry.put({ ...held, launchCount: (held.launchCount ?? 0) + 1 });
      return YES;
    };
    expect(await w.follower.follow(w.id, THIRD)).toBe('superseded');
    expect(w.recorded()).toBe(OLD);
  });

  test('a report of the conversation it is already in asks for no proof and changes nothing else', async () => {
    const w = world();
    await w.runningOn();

    expect(await w.follower.follow(w.id, OLD)).toBe('same');
    expect(await w.follower.follow(w.id, OLD)).toBe('same');

    expect(w.asked).toEqual([]);
    expect(w.recorded()).toBe(OLD);
    expect(w.only('session.conversation_followed')).toEqual([]);
    expect(w.only('session.conversation_not_followed')).toEqual([]);
    expect(w.holder(OLD)?.session).toBe(w.id);
  });
});

describe('a switch that was left half-done is finished by the ferret’s next report', () => {
  test('a home that could not be written is not "not followed": the record is the new one, and the next report finishes it all, once', async () => {
    const w = world();
    await w.runningOn();
    w.control.homeFails = true;

    expect(await w.follower.follow(w.id, NEW)).toBe('followed');

    // One consistent answer for everything that launches: the new conversation. The home is the one thing still old.
    expect(w.recorded()).toBe(NEW);
    expect(w.homes).toEqual([]);
    expect(w.only('session.conversation_followed')).toEqual([]);
    expect(w.only('session.conversation_not_followed')).toEqual([]);
    expect(w.holder(OLD)?.session).toBe(w.id);
    // The harness's next report of the id the record now holds finishes the job: home, journal, lease on the pane, old one freed.
    w.control.homeFails = false;
    expect(await w.follower.follow(w.id, NEW)).toBe('same');
    expect(w.homes).toEqual([NEW]);
    expect(w.only('session.conversation_followed')).toEqual([
      { type: 'session.conversation_followed', data: { from: OLD, to: NEW } },
    ]);
    expect(w.holder(NEW)).toMatchObject({ session: w.id, pid: 1001 });
    expect(w.holder(OLD)).toBeUndefined();
    expect(w.asked).toHaveLength(1);
    // Done is done: later reports redo no lease work and say nothing more.
    const moves = w.control.moves;
    await w.follower.follow(w.id, NEW);
    await w.follower.follow(w.id, NEW);
    expect(w.control.moves).toBe(moves);
    expect(w.only('session.conversation_followed')).toHaveLength(1);
  });

  test('an unknown pane pid keeps the old lease, and the next report that knows it moves the lease and frees the rest', async () => {
    const w = world();
    await w.runningOn();
    w.control.pid = undefined;

    expect(await w.follower.follow(w.id, NEW)).toBe('followed');

    expect(w.recorded()).toBe(NEW);
    expect(w.homes).toEqual([NEW]);
    expect(w.only('session.conversation_followed')).toHaveLength(1);
    // The ferret is never without a lease of what it writes: the old one stays, the new one is held (by the daemon for now).
    expect(w.holder(OLD)?.session).toBe(w.id);
    expect(w.holder(NEW)?.session).toBe(w.id);
    expect(w.holder(NEW)?.pid).not.toBe(1001);
    w.control.pid = 1001;
    await w.follower.follow(w.id, NEW);
    expect(w.holder(NEW)).toMatchObject({ session: w.id, pid: 1001 });
    expect(w.holder(OLD)).toBeUndefined();
    expect(w.only('session.conversation_followed')).toHaveLength(1);
  });

  test('a lease move that fails keeps the old lease and is tried again at the next report', async () => {
    const w = world();
    await w.runningOn();
    w.control.moveFails = true;

    expect(await w.follower.follow(w.id, NEW)).toBe('followed');
    expect(w.holder(OLD)?.session).toBe(w.id);
    const failed = w.control.moves;

    w.control.moveFails = false;
    await w.follower.follow(w.id, NEW);
    expect(w.control.moves).toBe(failed + 1);
    expect(w.holder(NEW)).toMatchObject({ session: w.id, pid: 1001 });
    expect(w.holder(OLD)).toBeUndefined();
    expect(w.only('session.conversation_followed')).toHaveLength(1);
  });

  test('a daemon that restarted in between finishes it from the home alone, and journals it once without a "from"', async () => {
    const w = world();
    await w.runningOn();
    w.control.homeFails = true;
    await w.follower.follow(w.id, NEW);
    // A new daemon: nothing is remembered but the record (the new one) and the home (still the old one).
    const restarted = w.make();
    w.control.homeFails = false;

    expect(await restarted.follow(w.id, NEW)).toBe('same');
    await restarted.follow(w.id, NEW);

    expect(w.homes).toEqual([NEW]);
    expect(w.only('session.conversation_followed')).toEqual([
      { type: 'session.conversation_followed', data: { to: NEW } },
    ]);
    expect(w.holder(NEW)).toMatchObject({ session: w.id, pid: 1001 });
    expect(w.holder(OLD)).toBeUndefined();
  });
});

describe('a daemon that restarted before the leases were confirmed', () => {
  test('record and home say the new conversation, the lease move had failed: one report of it puts the lease on the pane and frees the old one', async () => {
    const w = world();
    await w.runningOn();
    w.control.moveFails = true;
    expect(await w.follower.follow(w.id, NEW)).toBe('followed');
    expect(w.holder(OLD)?.session).toBe(w.id);
    expect(w.holder(NEW)?.pid).not.toBe(1001);
    // The daemon died and came back: nothing is remembered. The record and the home are right, so nothing else says a lease is left.
    w.control.moveFails = false;
    const restarted = w.make();

    expect(await restarted.follow(w.id, NEW)).toBe('same');

    expect(w.holder(NEW)).toMatchObject({ session: w.id, pid: 1001 });
    expect(w.holder(OLD)).toBeUndefined();
    // Confirmed now: the next reports leave the leases alone.
    const moves = w.control.moves;
    await restarted.follow(w.id, NEW);
    expect(w.control.moves).toBe(moves);
  });

  test('a launch that is not the one confirmed is confirmed again: a Restart on the same pane id does not inherit it', async () => {
    const w = world();
    const running = await w.runningOn();
    await w.follower.follow(w.id, OLD);
    const moves = w.control.moves;
    await w.follower.follow(w.id, OLD);
    expect(w.control.moves).toBe(moves);
    w.registry.put({ ...(w.registry.get(w.id) as FerretRecord), launchCount: (running.launchCount ?? 0) + 1 });

    await w.follower.follow(w.id, OLD);

    expect(w.control.moves).toBe(moves + 1);
  });
});

describe('two reports and a launch that changes meanwhile', () => {
  test('two different ids judged at once: only the first that is written wins, the second finds the record moved', async () => {
    const w = world();
    await w.runningOn();
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const real = w.harness.followedConversation;
    // Both proofs are read before either is written.
    w.harness.followedConversation = async input => {
      await gate;
      return await (real as NonNullable<typeof real>)(input);
    };
    const first = w.follower.follow(w.id, NEW);
    const second = w.follower.follow(w.id, THIRD);
    release?.();

    expect(new Set([await first, await second])).toEqual(new Set(['followed', 'superseded']));
    expect(w.homes).toHaveLength(1);
    expect([NEW, THIRD]).toContain(w.recorded() as string);
    expect(w.only('session.conversation_followed')).toHaveLength(1);
    // The record's own check would refuse the loser anyway; what only the follower's check stops is the loser's LEASE, which
    // would be claimed first and left held on a conversation the ferret does not write.
    expect([NEW, THIRD].filter(conversation => w.holder(conversation) !== undefined)).toEqual([w.recorded() as string]);
  });

  test('a ferret that stops or is relaunched while the file is awaited is not followed after the wait', async () => {
    const w = world([MISSING, YES]);
    await w.runningOn();
    w.whenSleeping(async () => {
      w.registry.put({ ...(w.registry.get(w.id) as FerretRecord), launchCount: 7 });
    });

    expect(await w.follower.follow(w.id, NEW)).toBe('not-followed');

    expect(w.recorded()).toBe(OLD);
    expect(w.homes).toEqual([]);
    expect(w.asked).toHaveLength(1);
  });
});

describe('what goes wrong is said, once, and changes nothing', () => {
  test('a report that cannot be judged at all is warned about, and the route never waits for it', async () => {
    const w = world();
    await w.runningOn();
    w.control.holdersFail = true;

    w.follower.seen(w.id, NEW);
    // The condition is the warning itself: the judgment ran in the background.
    for (let at = 0; at < 200 && w.warns.length === 0; at += 1) await Bun.sleep(1);

    expect(w.warns).toEqual([`the conversation ${NEW} reported by ${w.id} could not be judged: registry offline`]);
    expect(w.recorded()).toBe(OLD);
  });

  test('a harness that cannot prove it, or throws, says so in the journal and follows nothing', async () => {
    const w = world();
    await w.runningOn();
    w.harness.followedConversation = async () => {
      throw new Error('boom');
    };

    expect(await w.follower.follow(w.id, NEW)).toBe('not-followed');

    expect(w.only('session.conversation_not_followed')).toEqual([
      { type: 'session.conversation_not_followed', data: { to: NEW, why: 'the harness could not prove it' } },
    ]);
    expect(w.recorded()).toBe(OLD);
  });

  test('a lease store that cannot be read refuses with its own sentence, not a ferret’s', async () => {
    const w = world();
    await w.runningOn();
    w.control.claimFails = true;

    expect(await w.follower.follow(w.id, NEW)).toBe('not-followed');

    expect(w.only('session.conversation_not_followed')).toEqual([
      {
        type: 'session.conversation_not_followed',
        data: { to: NEW, why: 'whether another session is writing that conversation could not be checked' },
      },
    ]);
    expect(w.recorded()).toBe(OLD);
    expect(w.homes).toEqual([]);
  });

  test('a home that cannot be written, and leases that cannot be moved, are warned about with their reason', async () => {
    const w = world();
    await w.runningOn();
    w.control.homeFails = true;
    await w.follower.follow(w.id, NEW);
    expect(w.warns).toEqual([`${w.id} went on in ${NEW}, but its home could not be updated yet: disk full`]);

    w.control.homeFails = false;
    w.control.moveFails = true;
    await w.follower.follow(w.id, NEW);
    expect(w.warns.at(-1)).toBe(
      `${w.id} went on in ${NEW}, but its leases could not be moved yet: the lease store is busy`,
    );
  });

  test('a ferret relaunched between a report of the held id and its turn in the queue is left alone', async () => {
    const w = world();
    await w.runningOn();
    w.control.onExclusive = () => {
      w.registry.put({ ...(w.registry.get(w.id) as FerretRecord), launchCount: 9 });
      w.control.onExclusive = undefined;
    };

    expect(await w.follower.follow(w.id, OLD)).toBe('superseded');

    expect(w.homes).toEqual([]);
  });

  test('a record that moved to another conversation than the unfinished switch is not finished by its old journal', async () => {
    const w = world();
    const running = await w.runningOn();
    w.control.homeFails = true;
    await w.follower.follow(w.id, NEW);
    // Something else moved the record on (a launch resumed another conversation): the memory of NEW is not THIRD's.
    w.registry.put({ ...(w.registry.get(w.id) as FerretRecord), harnessConversation: THIRD });
    w.control.homeFails = false;

    expect(await w.follower.follow(w.id, THIRD)).toBe('same');

    expect(w.only('session.conversation_followed')).toEqual([
      { type: 'session.conversation_followed', data: { to: THIRD } },
    ]);
    expect(running.handle).toBeDefined();
  });

  test('only the last few hundred refusals are remembered: an old id is journalled again, a recent one is not', async () => {
    const w = world([{ proved: false, why: 'no' }]);
    await w.runningOn();

    for (let at = 0; at < 300; at += 1) await w.follower.follow(w.id, `other-${String(at)}`);
    await w.follower.follow(w.id, 'other-299');
    await w.follower.follow(w.id, 'other-0');

    const to = w.only('session.conversation_not_followed').map(event => event.data.to);
    expect(to.filter(id => id === 'other-299')).toHaveLength(1);
    expect(to.filter(id => id === 'other-0')).toHaveLength(2);
  });
});

describe('freeing the conversations a ferret no longer writes', () => {
  test('frees every lease of that session but the one it keeps, never another session’s', async () => {
    const w = world();
    const claim = async (conversation: string, session: string) =>
      await w.store.claim(
        { harness: 'claude', conversation: ConversationIdSchema.parse(conversation), holder: { pid: 4000, session } },
        async () => 'live',
      );
    await claim(OLD, w.id);
    await claim(NEW, w.id);
    await claim(THIRD, 'someone-else');

    await w.leases.releaseExcept(w.id, NEW);

    expect(w.holder(OLD)).toBeUndefined();
    expect(w.holder(NEW)?.session).toBe(w.id);
    expect(w.holder(THIRD)?.session).toBe('someone-else');
  });
});
