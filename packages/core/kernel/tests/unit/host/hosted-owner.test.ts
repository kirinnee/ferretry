import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { bootHost, type HostOptions, type RunningHost } from '../../../host/host.ts';
import { planLaunch } from '../../../host/hosted/lib/launch.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { BUILD, FakeSpawn, settle } from '../hosted/rig.ts';

const owner = definePlugin({
  id: 'tailer',
  title: 'Tailer',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  tail: { entry: 'tail/index.ts', hosts: 'tails' },
});

/** Boots a host that has one plugin owning the Tail host, with the plugin `enabled` or not, and says how many processes were started. */
async function started(enabled: boolean, afterBoot?: (host: RunningHost) => void | Promise<void>): Promise<number> {
  const root = await mkdtemp(`${tmpdir()}/hosted-owner-`);
  const spawn = new FakeSpawn(() => undefined, false);
  let host: RunningHost | undefined;
  try {
    const adapters: HostOptions['adapters'] = {
      ...realAdapters(`${root}/home`, () => {}, { binary: 'fy' }),
      clock: fixedClock(),
      homeLock: async () => ({ release: async () => {} }),
      hosted: {
        spawn,
        planner: (kind, environment) => async launched =>
          planLaunch({
            kind,
            launched,
            executable: ['/fyd'],
            product: 'fyd',
            platform: 'linux',
            userManager: false,
            environment: { PATH: '/bin', ...environment },
          }),
        build: BUILD,
        transcriptRoots: [],
        makeFolder: async () => undefined,
      },
    };
    const outcome = await bootHost({
      home: `${root}/home`,
      version: '5.0.0',
      adapters,
      enabled: id => enabled || id !== 'tailer',
      implementations: [implementDaemon(owner, { build: () => ({}) })],
    });
    if (outcome.kind !== 'running') throw new Error(outcome.sentence);
    host = outcome.host;
    await settle(10);
    await afterBoot?.(host);
    return spawn.starts.length;
  } finally {
    if (host !== undefined) {
      const stopping = host.stop();
      for (const start of spawn.starts) start.exit('SIGKILL');
      await stopping;
    }
    await rm(root, { recursive: true, force: true });
  }
}

test('the plugin that owns the Tail host starts it while it is serving', async () => {
  expect(await started(true)).toBe(1);
});

test('a plugin that is switched off owns nothing: the Tail host is not started for it', async () => {
  expect(await started(false)).toBe(0);
});
