import { expect, test } from 'bun:test';
import { wrappersFeature } from '../../daemon/features/wrappers/index.ts';
import type { WrapperLaunch } from '../../daemon/lib/wrapper/launch.ts';
import { credentialDigest } from '../../daemon/lib/wrapper/digest.ts';
import { MCP_WRAPPER_SWEEP_MS } from '../../contract/index.ts';
import { FakeClock, FakeLauncher } from '../support/wrapper-fakes.ts';

const subject = { ferret: 'f1', harness: 'claude-code', folder: '/w/f1' } as never;
const upstream = 'https://example.test/mcp';

function rig() {
  const clock = new FakeClock();
  let sweep = async () => {};
  let running: readonly WrapperLaunch[] = [];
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
    stop: () => {
      running = [];
    },
  };
}

test('a sweep never replays a grant commit or revokes the prepared grant for a newer launch', async () => {
  const w = rig();
  await w.prepare();
  await w.commit('one');
  await w.clock.advance(1);
  const second = await w.prepare();
  expect(w.feature.wrappers.grants().some(grant => grant.attempt === second)).toBe(true);
  await w.sweep();
  expect(w.feature.wrappers.grants().some(grant => grant.attempt === second)).toBe(true);
  await w.commit('two');
  expect(w.feature.wrappers.grants().find(grant => grant.attempt === second)?.launchId).toBe(credentialDigest('two'));
});

test('a sweep cannot keep an unbound running grant alive', async () => {
  const w = rig();
  await w.prepare();
  await w.commit('one');
  w.feature.keep({
    running: async () => [{ id: 'f1', subject, launchId: credentialDigest('one'), launchedAt: 0 }],
    wrappedBy: async () => new Set(),
    resolve: async () => ({ url: upstream, access: 'ACCESS_a' }),
  });
  await w.clock.advance(2 * MCP_WRAPPER_SWEEP_MS);
  await w.sweep();
  await w.sweep();
  expect(w.feature.wrappers.grants()).toEqual([]);
});
