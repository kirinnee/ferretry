import { describe, expect, test } from 'bun:test';
import { ConversationIdSchema, ConversationLeaseStore } from '../../../../contract/conversation-lease.ts';
import {
  type ConversationFollowProof,
  type FerretId,
  type FerretRecord,
  PERSON_ORIGIN,
} from '../../../../contract/index.ts';
import { instantFromEpochMs } from '@ferretry/std';
import { ferretId } from '../../../../contract/testing/index.ts';
import { FOLLOW_RETRY_MS, FollowedConversations } from '../../../../daemon/lib/ferrets/followed-conversation.ts';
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
 * the ferret's own queue), and only then written. Fakes only: the REAL service, registry and lease store, a fake harness.
 */

const OLD = '0b7e4c1a-1d2f-4c3b-9a8e-7f6d5c4b3a21';
const NEW = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const THIRD = '55555555-5555-4555-8555-555555555555';
const NOW = new Date('2026-12-22T10:00:00.000Z');
const YES: ConversationFollowProof = { proved: true };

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
  const asked: { reported: string; bound: string; launchedAt?: string }[] = [];
  const homes: string[] = [];
  const failures = { home: false };
  let answered = 0;
  base.harness.followedConversation = async ({ reported, bound, launchedAt }) => {
    asked.push({ reported, bound, ...(launchedAt === undefined ? {} : { launchedAt }) });
    const proof = proofs[Math.min(answered, proofs.length - 1)] ?? YES;
    answered += 1;
    return proof;
  };
  base.harness.followConversation = async (_ferret, conversation) => {
    if (failures.home) throw new Error('disk full');
    homes.push(conversation);
  };
  const sleeps: number[] = [];
  /** The daemon's clock, injected: a test moves it, nothing waits. */
  const clock = { ms: Date.parse('2026-12-22T09:00:00.000Z') };
  const queued: FerretId[] = [];
  const follower = new FollowedConversations({
    record: ferret => base.registry.get(ferret),
    holdersOf: (conversation, except) =>
      base.registry
        .list()
        .filter(summary => summary.id !== except && base.registry.get(summary.id)?.harnessConversation === conversation)
        .map(summary => summary.id),
    harness: () => base.harness,
    leases,
    panePid: async () => 1001,
    exclusive: async (ferret, work) => {
      queued.push(ferret);
      return await service.exclusive(ferret, work);
    },
    recordFollowed: async (ferret, from, to) => await service.recordFollowedConversation(ferret, from, to),
    nowMs: () => clock.ms,
    history: async (ferret, type, data) => {
      base.history.push({ type, data });
      void ferret;
    },
    sleep: async ms => {
      sleeps.push(ms);
    },
  });
  /** The ferret as a launch leaves it: running on a pane, resumed on OLD, its lease held by the pane. */
  const runningOn = async (conversation: string = OLD): Promise<FerretRecord> => {
    base.registry.put({ ...(base.registry.get(base.id) as FerretRecord), harnessConversation: conversation });
    const resumed = await service.resume(base.id, undefined, { origin: PERSON_ORIGIN });
    expect(resumed.ok).toBe(true);
    return base.registry.get(base.id) as FerretRecord;
  };
  const only = (type: string) => base.history.filter(event => event.type === type);
  const recorded = () => base.registry.get(base.id)?.harnessConversation;
  return {
    ...base,
    disk,
    store,
    leases,
    service,
    follower,
    asked,
    homes,
    failures,
    sleeps,
    clock,
    queued,
    runningOn,
    only,
    recorded,
  };
}

describe('a ferret whose harness went on in another conversation by itself', () => {
  test('is followed once the harness proves it: record, home, lease and journal, under its own queue', async () => {
    const w = world();
    const before = await w.runningOn();
    expect(w.disk.lease('claude', OLD)?.holder).toMatchObject({ session: w.id, pid: 1001 });
    // The launch's own first report (its SessionStart) is when Ferrets first sees it; that instant is the /clear proof's floor.
    expect(await w.follower.follow(w.id, OLD)).toBe('same');
    w.clock.ms += 60_000;

    expect(await w.follower.follow(w.id, NEW)).toBe('followed');

    expect(w.asked).toEqual([{ reported: NEW, bound: OLD, launchedAt: '2026-12-22T09:00:00.000Z' }]);
    expect(w.recorded()).toBe(NEW);
    // The launch's own first report wrote the (same) home again; the switch wrote the new one.
    expect(w.homes).toEqual([OLD, NEW]);
    expect(w.queued).toEqual([w.id, w.id]);
    // The new conversation is the pane's; the old one is no longer held by this ferret.
    expect(w.disk.lease('claude', NEW)?.holder).toMatchObject({ session: w.id, pid: 1001 });
    expect(w.disk.lease('claude', OLD)).toBeUndefined();
    expect(w.only('session.conversation_followed')).toEqual([
      { type: 'session.conversation_followed', data: { from: OLD, to: NEW } },
    ]);
    expect(w.only('session.conversation_not_followed')).toEqual([]);
    // Nothing else of the record moved: still the same pane, still running.
    expect(w.registry.get(w.id)).toMatchObject({ handle: before.handle, state: before.state });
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

  test('is not followed without the proof: nothing changes, and the refusal is journalled once per id', async () => {
    const w = world([{ proved: false, why: 'the file is older than this ferret’s launch' }]);
    await w.runningOn();

    expect(await w.follower.follow(w.id, NEW)).toBe('not-followed');
    expect(await w.follower.follow(w.id, NEW)).toBe('not-followed');
    expect(await w.follower.follow(w.id, THIRD)).toBe('not-followed');

    expect(w.recorded()).toBe(OLD);
    expect(w.homes).toEqual([]);
    expect(w.disk.lease('claude', NEW)).toBeUndefined();
    expect(w.disk.lease('claude', OLD)?.holder.session).toBe(w.id);
    expect(w.only('session.conversation_followed')).toEqual([]);
    expect(w.only('session.conversation_not_followed')).toEqual([
      {
        type: 'session.conversation_not_followed',
        data: { to: NEW, why: 'the file is older than this ferret’s launch' },
      },
      {
        type: 'session.conversation_not_followed',
        data: { to: THIRD, why: 'the file is older than this ferret’s launch' },
      },
    ]);
  });

  test('is not followed into a conversation ANOTHER ferret’s record names, even with the proof', async () => {
    const w = world();
    const running = await w.runningOn();
    w.registry.put({ ...running, id: ferretId('other'), name: 'other', handle: undefined, harnessConversation: NEW });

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
    expect(w.disk.lease('claude', NEW)?.holder.session).toBe('a-terminal');
    expect(w.disk.lease('claude', OLD)?.holder.session).toBe(w.id);
    expect(w.only('session.conversation_not_followed')).toHaveLength(1);
  });

  test('is looked at again for about ten seconds when its file is not there yet, and followed when it shows up', async () => {
    const w = world([
      { proved: false, why: 'the conversation file is not there yet', missing: true },
      { proved: false, why: 'the conversation file is not there yet', missing: true },
      YES,
    ]);
    await w.runningOn();

    expect(await w.follower.follow(w.id, NEW)).toBe('followed');

    expect(w.sleeps).toEqual([1_000, 2_000]);
    expect(w.asked).toHaveLength(3);
    expect(w.recorded()).toBe(NEW);
    expect(FOLLOW_RETRY_MS.reduce((total, ms) => total + ms, 0)).toBe(10_000);
  });

  test('gives up on a file that never shows up after ten seconds, says so once, and tries again at a later report', async () => {
    const missing: ConversationFollowProof = {
      proved: false,
      why: 'the conversation file is not there yet',
      missing: true,
    };
    const w = world([missing]);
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

  test('acts only while it runs, only for a harness that proves, and only on the pane the report came from', async () => {
    const w = world();
    // Stopped: nothing is judged.
    expect(await w.follower.follow(w.id, NEW)).toBe('not-running');
    expect(w.asked).toEqual([]);
    await w.runningOn();
    // A harness that gives no proof follows nothing.
    const proof = w.harness.followedConversation;
    w.harness.followedConversation = undefined;
    expect(await w.follower.follow(w.id, NEW)).toBe('unsupported');
    w.harness.followedConversation = proof;
    // The pane the report came from was replaced while the proof was read: the report is nobody's to act on.
    w.harness.followedConversation = async () => {
      w.registry.put({ ...(w.registry.get(w.id) as FerretRecord), handle: '%99' as never });
      return YES;
    };
    expect(await w.follower.follow(w.id, NEW)).toBe('superseded');
    expect(w.recorded()).toBe(OLD);
    expect(w.homes).toEqual([]);
    // The same pane id handed out again to a LATER launch (the launch count moved) is not the pane the report came from.
    w.harness.followedConversation = async () => {
      const held = w.registry.get(w.id) as FerretRecord;
      w.registry.put({ ...held, handle: '%7' as never });
      w.registry.put({ ...held, handle: '%7' as never, launchCount: (held.launchCount ?? 0) + 1 });
      return YES;
    };
    const held = w.registry.get(w.id) as FerretRecord;
    w.registry.put({ ...held, handle: '%7' as never });
    expect(await w.follower.follow(w.id, THIRD)).toBe('superseded');
    expect(w.recorded()).toBe(OLD);
  });

  test('a file another session began between two launches is refused after a same-login Restart, one after it is followed', async () => {
    const w = world();
    const at = (time: string) => Date.parse(`2026-12-22T${time}.000Z`);
    let fileBeganMs = at('09:10:00');
    const floors: (string | undefined)[] = [];
    // The harness's /clear proof, as the Claude plugin makes it: the file began at or after the launch's floor, and no floor is no proof.
    w.harness.followedConversation = async ({ launchedAt }) => {
      floors.push(launchedAt);
      return launchedAt !== undefined && fileBeganMs >= Date.parse(launchedAt)
        ? YES
        : { proved: false, why: 'the file is older than this ferret’s launch' };
    };
    await w.runningOn();
    w.clock.ms = at('09:00:01');
    expect(await w.follower.follow(w.id, OLD)).toBe('same');
    // Another session (a terminal, say) began a conversation of the same folder at 09:10; the ferret is restarted at 09:20 on the
    // same login, which leaves no new entry in record.launches: the OLD launch's time must not stand for the new launch.
    w.clock.ms = at('09:20:00');
    const restarted = await w.service.resume(w.id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true });
    expect(restarted.ok).toBe(true);
    w.clock.ms = at('09:20:05');
    expect(await w.follower.follow(w.id, OLD)).toBe('same');
    w.clock.ms = at('09:21:00');

    expect(await w.follower.follow(w.id, THIRD)).toBe('not-followed');

    expect(w.recorded()).toBe(OLD);
    expect(floors).toEqual(['2026-12-22T09:20:05.000Z']);
    // A file that began after the restart is the ferret's own.
    fileBeganMs = at('09:30:00');
    expect(await w.follower.follow(w.id, NEW)).toBe('followed');
    expect(w.recorded()).toBe(NEW);
  });

  test('the first report of a launch is never given a floor: nothing can have begun after a moment that is now', async () => {
    const w = world();
    await w.runningOn();

    expect(await w.follower.follow(w.id, NEW)).toBe('followed');

    expect(w.asked).toEqual([{ reported: NEW, bound: OLD }]);
  });

  test('a crash between the record and the home leaves the NEW one in the record, and the next report writes the home', async () => {
    const w = world();
    await w.runningOn();
    w.failures.home = true;

    expect(await w.follower.follow(w.id, NEW)).toBe('followed');

    // One consistent answer for everything that launches: the new conversation. The home is the one thing still old.
    expect(w.recorded()).toBe(NEW);
    expect(w.homes).toEqual([]);
    expect(w.only('session.conversation_followed')).toEqual([]);
    expect(w.only('session.conversation_not_followed')).toHaveLength(1);
    // The harness's next report of the id the record now holds writes the home again.
    w.failures.home = false;
    expect(await w.follower.follow(w.id, NEW)).toBe('same');
    expect(w.homes).toEqual([NEW]);
    expect(w.asked).toHaveLength(1);
  });

  test('a report of the conversation it is already in asks for no proof and changes nothing else', async () => {
    const w = world();
    await w.runningOn();

    expect(await w.follower.follow(w.id, OLD)).toBe('same');

    expect(w.asked).toEqual([]);
    expect(w.recorded()).toBe(OLD);
    expect(w.only('session.conversation_followed')).toEqual([]);
    expect(w.only('session.conversation_not_followed')).toEqual([]);
  });
});

describe('freeing the one conversation a ferret no longer writes', () => {
  test('frees only that lease of that session, never another session’s and never the ferret’s other one', async () => {
    const w = world();
    const claim = async (conversation: string, session: string) =>
      await w.store.claim(
        { harness: 'claude', conversation: ConversationIdSchema.parse(conversation), holder: { pid: 4000, session } },
        async () => 'live',
      );
    await claim(OLD, w.id);
    await claim(NEW, w.id);
    await claim(THIRD, 'someone-else');

    await w.leases.releaseConversation(w.id, OLD);
    await w.leases.releaseConversation(w.id, THIRD);

    expect(w.disk.lease('claude', OLD)).toBeUndefined();
    expect(w.disk.lease('claude', NEW)?.holder.session).toBe(w.id);
    expect(w.disk.lease('claude', THIRD)?.holder.session).toBe('someone-else');
  });
});
