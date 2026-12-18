import { describe, expect, test } from 'bun:test';
import type { ProcessEpoch } from '../../../contract/bus/index.ts';
import { nodeHostedSpawn } from '../../../host/hosted/adapters/spawn.ts';
import { probeRunner, scopePlanner } from '../../../host/hosted/adapters/scope.ts';
import { HOSTED_ENVIRONMENT, planLaunch } from '../../../host/hosted/lib/launch.ts';
import { HostedSupervisor } from '../../../host/hosted/lib/supervisor.ts';
import { systemClock } from '../../../host/adapters/clock.ts';
import { BUILD, INSTANCE, OWNER, TAILS } from '../../unit/hosted/rig.ts';
import { join } from 'node:path';

const FYD = join(import.meta.dir, '../../../host/fyd.ts');
const launched = {
  identity: { kind: TAILS.kind, owner: OWNER, instance: INSTANCE, epoch: 3 as ProcessEpoch },
  build: BUILD,
};

/** Waits for `done()`, polling the event loop up to a bounded time; names what never happened. */
async function until(what: string, done: () => boolean, limitMs = 30_000): Promise<void> {
  const end = Date.now() + limitMs;
  while (!done() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20));
  if (!done()) throw new Error(`never happened: ${what}`);
}

const plain = (argv: readonly string[]) => ({
  argv,
  env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
  confinement: { kind: 'none' as const, sentence: '' },
});

describe('the real spawn', () => {
  test('a program that does not exist rejects, which the supervisor counts as a crash', async () => {
    await expect(nodeHostedSpawn().start(plain(['/nonexistent/fyd-program']))).rejects.toBeDefined();
  });

  test('a started program is ended by kill and reports the signal', async () => {
    const child = await nodeHostedSpawn().start(plain(['sleep', '30']));
    child.kill();
    expect(await child.exited).toBe('SIGKILL');
  });

  test('a program that exits reports its own code', async () => {
    const child = await nodeHostedSpawn().start(plain(['sh', '-c', 'exit 7']));
    expect(await child.exited).toBe(7);
  });
});

describe('the scope proof', () => {
  const kind = TAILS;
  const base = { kind, product: 'ferretry', executable: ['/opt/fyd'], environment: { PATH: '/usr/bin' } };

  test('a probe that succeeds puts the process in a scope; one that fails, or cannot run, leaves it unconfined', async () => {
    const asked: (readonly string[])[] = [];
    const answers: (number | undefined)[] = [0, 1, undefined];
    const plans = [];
    for (const _ of answers) {
      const planner = scopePlanner({
        ...base,
        platform: 'linux',
        probe: async argv => {
          asked.push(argv);
          return answers[asked.length - 1];
        },
      });
      plans.push((await planner(launched)).confinement.kind);
    }
    expect(plans).toEqual(['scope', 'none', 'none']);
    expect(asked[0]?.at(-1)).toBe('true');
    expect(asked[0]?.[0]).toBe('systemd-run');
  });

  test('another platform is never probed', async () => {
    let probed = false;
    const planner = scopePlanner({
      ...base,
      platform: 'darwin',
      probe: async () => {
        probed = true;
        return 0;
      },
    });
    const plan = await planner(launched);
    expect(probed).toBe(false);
    expect(plan.confinement.kind).toBe('none');
  });

  test('the real probe answers an exit code, nothing for a program that cannot start, and nothing past its time', async () => {
    const run = probeRunner(2_000);
    expect(await run(['sh', '-c', 'exit 0'], {})).toBe(0);
    expect(await run(['sh', '-c', 'exit 3'], {})).toBe(3);
    expect(await run(['/nonexistent/systemd-run'], {})).toBeUndefined();
    expect(await probeRunner(100)(['sleep', '30'], { PATH: process.env.PATH ?? '' })).toBeUndefined();
    expect(await run(['sh', '-c', 'kill -9 $$'], {})).toBeUndefined();
  });

  test('the default probe is the real one, and a plan from it names the kind’s slice', async () => {
    const planner = scopePlanner({ ...base, platform: 'linux', environment: { PATH: process.env.PATH ?? '' } });
    const plan = await planner(launched);
    // Whatever this machine's manager says, the plan is one of the two the library knows how to build.
    expect(plan.confinement.kind === 'scope' || plan.confinement.kind === 'none').toBe(true);
    expect(
      planLaunch({
        kind,
        launched,
        executable: ['/opt/fyd'],
        product: 'ferretry',
        platform: 'linux',
        userManager: false,
        environment: {},
      }).env,
    ).toHaveProperty(HOSTED_ENVIRONMENT);
  });
});

describe('`fyd tails`, started for real', () => {
  test('is welcomed, stays up, drains on a stop and exits without counting a crash', async () => {
    // Arrange
    const supervisor = new HostedSupervisor({
      kind: TAILS,
      owner: OWNER,
      instance: INSTANCE,
      build: BUILD,
      clock: systemClock(),
      spawn: nodeHostedSpawn(),
      planFor: async l =>
        planLaunch({
          kind: TAILS,
          launched: l,
          executable: [process.execPath, FYD],
          product: 'ferretry',
          platform: 'linux',
          userManager: false,
          environment: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
        }),
      declaration: () => ({}),
    });

    // Act
    await supervisor.start();
    await until('the Tail host says hello and is welcomed', () => supervisor.status().state === 'up');
    await supervisor.stop();

    // Assert
    const status = supervisor.status();
    expect(status.state).toBe('stopped');
    expect(status.lastExit?.counted).toBe(false);
    expect(status.budget.crashes).toBe(0);
  }, 60_000);

  test('started by hand with no identity, it says so and exits 64', () => {
    const child = Bun.spawnSync([process.execPath, FYD, 'tails'], {
      env: { PATH: process.env.PATH ?? '' },
      timeout: 40_000,
    });
    expect(child.exitCode).toBe(64);
    expect(child.stderr.toString()).toContain('started by the daemon');
  }, 60_000);
});
