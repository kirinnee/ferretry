import { expect, test } from 'bun:test';
import { wrappersFeature } from '../../daemon/features/wrappers/index.ts';
import { WrapperLaunches, type WrapperLaunch } from '../../daemon/lib/wrapper/launch.ts';
import { credentialDigest } from '../../daemon/lib/wrapper/digest.ts';
import { MCP_WRAPPER_ATTEMPT_MAX_MS, MCP_WRAPPER_SWEEP_MS } from '../../contract/index.ts';
import { FakeClock, FakeLauncher, settle } from '../support/wrapper-fakes.ts';

const subject = { ferret: 'f1', harness: 'claude-code', folder: '/w/f1' } as never;
const upstream = 'https://example.test/mcp';

function rig() {
  const clock = new FakeClock();
  let sweep = async () => {};
  let running: readonly WrapperLaunch[] = [];
  let saves = 0;
  const receipts: string[] = [];
  let saveSucceeds = false;
  const feature = wrappersFeature({
    kernel: {
      clock: { nowMs: () => clock.nowMs(), after: (delay: number, run: () => void) => clock.after(delay, run) },
      hosted: {},
      log: { warn: () => undefined },
      spawn: {},
      config: { file: () => undefined },
      lifecycle: { onStop: () => undefined },
      events: { publish: () => undefined },
      jobs: {
        add: (job: { run: () => Promise<void> }) => {
          sweep = () => job.run();
        },
      },
      state: { read: async () => ({ ok: true }), write: async () => undefined },
    } as never,
    oauth: {
      renewAhead: async () => undefined,
      signInRequired: async () => undefined,
      accessExpiry: async () => undefined,
    },
    vault: { mintedValue: async () => 'fake-access' } as never,
    launcher: new FakeLauncher(),
    execPath: '/bin/fyd',
    credential: () => String(++issued).padStart(43, 'x'),
    enabled: () => true,
    onCommitted: async (_ferret, _attempt, launchId) => {
      saves++;
      receipts.push(launchId);
      if (!saveSucceeds) throw new Error('history unavailable');
      return true;
    },
  });
  let issued = 0;
  feature.keep({
    running: async () => running,
    wrappedBy: async () => new Set(['a']),
    resolve: async () => ({ url: upstream, access: 'ACCESS_a' }),
  });
  const prepare = async (name = 'a') => {
    const attempt = await feature.launch.preparing!(subject);
    await feature.launch.endpoint({ server: name, url: upstream, access: 'ACCESS_a' as never, ferret: 'f1', attempt });
    feature.launch.launched!('f1', new Set([name]), attempt);
    return attempt;
  };
  const commit = async (name: string) => {
    running = [{ id: 'f1', subject, launchId: credentialDigest(name), launchedAt: clock.nowMs() }];
    await feature.committed('f1');
  };
  return {
    feature,
    clock,
    prepare,
    commit,
    sweep: () => sweep(),
    saves: () => saves,
    receipts,
    resume: (name: string) => {
      running = [{ id: 'f1', subject, launchId: credentialDigest(name), launchedAt: clock.nowMs() }];
    },
    succeed: () => {
      saveSucceeds = true;
    },
    stop: () => {
      running = [];
    },
  };
}

test('a failed helper-history save never blocks new grant promotion or the old grant ending within 60 seconds', async () => {
  const w = rig();
  await w.prepare('old');
  await w.commit('old');
  const old = w.feature.wrappers.grants().find(grant => grant.server === 'old');
  expect(old?.launchId).toBe(credentialDigest('old'));
  await w.prepare('a');
  await w.commit('new');
  expect(w.feature.wrappers.grants().find(grant => grant.server === 'a')?.launchId).toBe(credentialDigest('new'));
  await w.clock.advance(2 * MCP_WRAPPER_SWEEP_MS);
  await w.sweep();
  expect(w.feature.wrappers.grants().some(grant => grant.server === 'old')).toBe(false);
  expect(w.saves()).toBeGreaterThanOrEqual(2);
});

test('a proved receipt survives unfinished-attempt expiry and a failed newer preparation, then ends on stop', async () => {
  const w = rig();
  await w.prepare();
  await w.commit('one');
  const before = w.saves();
  await w.feature.launch.preparing!(subject); // A later launch never finishes preparation.
  await w.clock.advance(MCP_WRAPPER_ATTEMPT_MAX_MS + 1);
  await w.sweep();
  expect(w.saves()).toBeGreaterThan(before);
  expect(w.feature.wrappers.grants().find(grant => grant.server === 'a')?.launchId).toBe(credentialDigest('one'));
  w.stop();
  await w.feature.ferretChanged({ ferret: 'f1', state: 'stopped' });
  const stopped = w.saves();
  await w.sweep();
  w.resume('one');
  await w.sweep();
  expect(w.saves()).toBe(stopped);
});

test('a newer committed receipt supersedes pending helper promotion and saving it ends the retry', async () => {
  const w = rig();
  await w.prepare();
  await w.commit('one');
  await w.clock.advance(1);
  await w.prepare();
  await w.commit('two');
  w.succeed();
  await w.sweep();
  expect(w.receipts.slice(1).every(id => id === credentialDigest('two'))).toBe(true);
  const saved = w.saves();
  await w.sweep();
  expect(w.saves()).toBe(saved);
  expect(w.feature.wrappers.grants().find(grant => grant.server === 'a')?.launchId).toBe(credentialDigest('two'));
  await w.feature.ferretChanged({ ferret: 'f1', gone: true });
  await settle();
});

test('attempt identities cannot collide across daemon restarts', () => {
  const first = new WrapperLaunches().prepare(subject, undefined, 1000);
  const restarted = new WrapperLaunches().prepare(subject, undefined, 1000);
  expect(restarted).not.toBe(first);
});
