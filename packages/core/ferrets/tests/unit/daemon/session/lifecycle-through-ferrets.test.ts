import { afterEach, describe, expect, test } from 'bun:test';
import { PERSON_ORIGIN, DAEMON_ORIGIN, type RunSpec, type RunnerHandle } from '../../../../contract/index.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { ConversationLeaseStore, ConversationIdSchema } from '../../../../contract/conversation-lease.ts';
import {
  ConversationLeases,
  registryLeaseSessions,
} from '../../../../daemon/lib/session/lifecycle/conversation-leases.ts';
import { createCauseLedger } from '../../../../daemon/lib/ferrets/causes.ts';
import { parseSessionId } from '../../../../daemon/lib/session-id.ts';
import { liveSession } from '../../../support/daemon/live-session.ts';
import { factsOfKey } from '../../../support/daemon/harness-facts.ts';
import { MemoryLeaseDisk } from '../../../support/daemon/memory-lease-disk.ts';
import { memoryCauses } from '../../../support/daemon/memory-cause-store.ts';
import { sessionConfig, sessionState } from '../../../support/daemon/storage.ts';
import { record } from '../ferrets/route-fixture.ts';

/** The lifecycle promises through the shipped service, with real private files and conversation leases. */
const FERRET = ferretId('live-lifecycle');
const CONVERSATION = ConversationIdSchema.parse('0b7e4c1a-1d2f-4c3b-9a8e-7f6d5c4b3a21');
const DAEMON_PID = 4000;
const worlds: Awaited<ReturnType<typeof liveSession>>[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.close();
});
async function wired() {
  const pool = new MemoryLeaseDisk();
  const store = new ConversationLeaseStore(pool, () => new Date(T0));
  const world = await liveSession({
    id: FERRET,
    leases: registry =>
      new ConversationLeases(
        store,
        registryLeaseSessions(registry, async () => undefined, factsOfKey),
        DAEMON_PID,
      ),
  });
  worlds.push(world);
  const causes = memoryCauses();
  world.ports.causes = createCauseLedger({
    store: causes.store,
    boot: { read: async () => 'boot-live' },
    now: () => T0,
  });
  const start = async () => await world.start({ prompt: 'work', harnessConversation: CONVERSATION });
  const terminalClaim = async () =>
    await store.claim({ harness: 'claude', conversation: CONVERSATION, holder: { pid: 9000 } }, async () => 'unknown');
  return { ...world, pool, store, start, terminalClaim };
}

describe('the live start and stop path', () => {
  test('opens one pane, types its assigned turn through that pane, and stops it through the runner', async () => {
    const f = await wired();
    await f.start();
    expect(f.runner.starts).toBe(1);
    expect(f.registry.get(FERRET)?.state).toBe('working');
    expect(f.runner.deliveries).toHaveLength(1);
    expect(f.runner.deliveries[0]?.handle).toBe(f.registry.get(FERRET)?.handle as RunnerHandle);
    expect(f.runner.deliveries[0]?.delivery.text).toContain('turn-001.md');
    const handle = f.registry.get(FERRET)?.handle as RunnerHandle;
    await f.service.stop(FERRET, 'now');
    expect(f.registry.get(FERRET)?.state).toBe('stopped');
    expect(await f.runner.alive(handle)).toBe(false);
  });
  test('an owner cut-off refuses a resume without opening another pane', async () => {
    const f = await wired();
    await f.start();
    await f.service.revokeToken(FERRET);
    const before = f.tokens.snapshot();
    const answer = await f.service.resume(FERRET, undefined, { origin: PERSON_ORIGIN });
    expect(answer).toMatchObject({ ok: false, error: { code: 'refused' } });
    expect(f.runner.starts).toBe(1);
    expect(f.tokens.snapshot()).toEqual(before);
  });
  test('claims the known conversation before the pane opens, moves it onto the pane pid, and frees it on stop', async () => {
    const f = await wired();
    const start = f.runner.start.bind(f.runner);
    f.runner.start = async (spec: RunSpec) => {
      expect(f.pool.lease('claude', CONVERSATION)?.holder.pid).toBe(DAEMON_PID);
      return await start(spec);
    };
    await f.start();
    expect(f.pool.lease('claude', CONVERSATION)?.holder).toMatchObject({ session: FERRET, pid: 1001 });
    await f.service.stop(FERRET, 'now');
    expect(f.pool.files.size).toBe(0);
  });
  test('a held conversation refuses the launch, says who holds it, and opens no pane', async () => {
    const f = await wired();
    const other = 'mw7bp89h-61f11260';
    f.registry.put(record(other));
    await f.store.claim(
      { harness: 'claude', conversation: CONVERSATION, holder: { pid: 7000, session: other } },
      async () => 'unknown',
    );
    const result = await f.service.start(
      { folder: `${f.home}/work`, by: 'owner', harnessConversation: CONVERSATION },
      PERSON_ORIGIN,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.reason).toContain(`session ${other}`);
    expect(f.runner.starts).toBe(0);
  });
  test.each([{ kind: 'stopped' as const }, { kind: 'completed' as const }])(
    'a stop the owner chose ($kind) refuses daemon revival and leaves the session and credential unchanged',
    async cause => {
      const f = await wired();
      await f.start();
      await f.service.stop(FERRET, 'now', 'the owner ended it', cause, { kind: 'owner' });
      const before = f.tokens.snapshot();
      const environment = await f.files.environmentStore(parseSessionId(FERRET)).read(parseSessionId(FERRET));
      const result = await f.service.resume(FERRET, undefined, { origin: DAEMON_ORIGIN });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.reason).toContain('only you can start it again');
      expect(f.runner.starts).toBe(1);
      expect(f.registry.get(FERRET)?.state).toBe('stopped');
      expect(f.tokens.snapshot()).toEqual(before);
      expect(await f.files.environmentStore(parseSessionId(FERRET)).read(parseSessionId(FERRET))).toEqual(environment);
      expect(f.pool.files.size).toBe(0);
    },
  );
  test('a resume of a record already live does not reissue its credential or open a second pane', async () => {
    const f = await wired();
    await f.start();
    const before = f.tokens.snapshot();
    const held = f.pool.lease('claude', CONVERSATION);
    const result = await f.service.resume(FERRET, undefined, { origin: PERSON_ORIGIN });
    expect(result.ok).toBe(true);
    expect(f.runner.starts).toBe(1);
    expect(f.tokens.snapshot()).toEqual(before);
    expect(f.pool.lease('claude', CONVERSATION)).toEqual(held);
  });
  test('a document alone cannot launch a ferret the registry does not hold', async () => {
    const f = await wired();
    const stranger = parseSessionId('live-unknown');
    await f.storage.writeConfig(stranger, sessionConfig(stranger));
    await f.storage.writeState(stranger, sessionState(stranger));
    const result = await f.service.resume(ferretId(stranger), undefined, { origin: PERSON_ORIGIN });
    expect(result).toMatchObject({ ok: false, error: { reason: `no ferret ${stranger}` } });
    expect(f.runner.starts).toBe(0);
  });
});

describe('the pane owns its real conversation lease', () => {
  test('a terminal cannot take the conversation after the launching daemon dies while the pane lives', async () => {
    const f = await wired();
    await f.start();
    f.pool.gone.add(DAEMON_PID);
    const claimed = await f.terminalClaim();
    expect(claimed.kind).toBe('held');
    expect(claimed.lease.holder.pid).not.toBe(DAEMON_PID);
    expect(claimed.lease.holder.session).toBe(FERRET);
  });
  test('a terminal can take it after that pane itself has ended', async () => {
    const f = await wired();
    await f.start();
    const held = await f.terminalClaim();
    f.pool.gone.add(DAEMON_PID);
    f.pool.gone.add(held.lease.holder.pid);
    expect((await f.terminalClaim()).kind).toBe('claimed');
  });
  test('a pane with no provable pid is stopped and its lease freed before a second writer can arrive', async () => {
    const f = await wired();
    const start = f.runner.start.bind(f.runner);
    f.runner.start = async spec => {
      const result = await start(spec);
      if (!result.ok) return result;
      const { pid: _pid, ...running } = result.value;
      return { ok: true as const, value: running };
    };
    const result = await f.service.start(
      { folder: `${f.home}/work`, by: 'owner', harnessConversation: CONVERSATION },
      PERSON_ORIGIN,
    );
    expect(result.ok).toBe(false);
    expect(await f.runner.alive('%1' as RunnerHandle)).toBe(false);
    expect(f.pool.files.size).toBe(0);
    expect(f.registry.get(FERRET)?.state).toBe('stopped');
  });
});
