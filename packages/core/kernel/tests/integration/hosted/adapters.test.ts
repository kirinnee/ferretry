import { describe, expect, test } from 'bun:test';
import type { ProcessEpoch } from '../../../contract/bus/index.ts';
import { nodeHostedSpawn } from '../../../host/hosted/adapters/spawn.ts';
import { probeRunner, scopePlanner } from '../../../host/hosted/adapters/scope.ts';
import { HOSTED_ENVIRONMENT, planLaunch } from '../../../host/hosted/lib/launch.ts';
import { HostedSupervisor } from '../../../host/hosted/lib/supervisor.ts';
import { systemClock } from '../../../host/adapters/clock.ts';
import { BUILD, INSTANCE, OWNER, TAILS } from '../../unit/hosted/rig.ts';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TAILS_ROOTS_ENVIRONMENT, TAILS_STATE_ENVIRONMENT } from '../../../host/hosted/lib/mount.ts';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';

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
  executable: argv.slice(0, 1),
  argv,
  env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
  confinement: { kind: 'none' as const, sentence: '' },
});

describe('the real spawn', () => {
  for (const stream of ['stdin', 'stdout'] as const) {
    test(`a ${stream} failure closes the child link once, even before spawn or after teardown`, async () => {
      // Arrange: a fake child supplies erroring streams through the real spawn adapter's constructor seam.
      const input = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        kill: () => true,
      });
      for (const pipe of [input.stdin, input.stdout]) pipe.on('error', () => undefined);
      const startProcess = (() => input) as unknown as typeof spawn;
      const starting = nodeHostedSpawn(startProcess).start(plain(['/nonexistent/fake-child']));
      input[stream].emit('error', new Error('early stream failure'));
      input.emit('spawn');
      const subject = await starting;
      let closed = 0;
      subject.link.onClose(() => {
        closed += 1;
        subject.link.close();
      });

      // Act
      await until('the early stream error closes the child link', () => closed === 1);
      for (const pipe of [input.stdin, input.stdout]) pipe.emit('error', new Error('late failure'));
      input.emit('error', new Error('late process failure'));
      input.emit('error', new Error('another process failure'));
      input.emit('exit', null, null);

      // Assert
      expect(closed).toBe(1);
      expect(await subject.exited).toBe('unknown');
    });
  }

  for (const missing of ['stdin', 'stdout'] as const) {
    test(`a runtime that returns no ${missing} (descriptors exhausted) rejects cleanly and survives the process error`, async () => {
      // Arrange: Bun hands back undefined pipes when it is out of descriptors, then emits `error` on the child.
      const pipes = { stdin: new PassThrough(), stdout: new PassThrough() };
      const killed: (string | number | undefined)[] = [];
      const input = Object.assign(new EventEmitter(), {
        ...pipes,
        [missing]: undefined,
        kill: (signal?: string | number) => {
          killed.push(signal);
          return true;
        },
      });
      const startProcess = (() => input) as unknown as typeof spawn;

      // Act: an EventEmitter with no `error` listener throws on emit, which is the uncaught exit of the whole daemon.
      const starting = nodeHostedSpawn(startProcess).start(plain(['/nonexistent/fake-child']));
      const failure = Object.assign(new Error('EMFILE: too many open files, socketpair'), { code: 'EMFILE' });

      // Assert
      await expect(starting).rejects.toThrow('could not open its pipes');
      expect(() => input.emit('error', failure)).not.toThrow();
      expect(killed).toEqual(['SIGKILL']);
    });
  }

  test('the child’s stderr is not piped, so the host never reads a chatty process', async () => {
    const seen: unknown[] = [];
    const startProcess = ((...args: Parameters<typeof spawn>) => {
      seen.push(args[2]?.stdio);
      return spawn(...args);
    }) as typeof spawn;
    const child = await nodeHostedSpawn(startProcess).start(plain(['sh', '-c', 'exit 0']));
    expect(await child.exited).toBe(0);
    expect(seen).toEqual([['pipe', 'pipe', 'ignore']]);
  });

  test.skipIf(process.platform !== 'linux')(
    'a helper process stands before the daemon in the end order, and after a ferret',
    async () => {
      let pid = 0;
      const startProcess = ((...args: Parameters<typeof spawn>) => {
        const child = spawn(...args);
        pid = child.pid ?? 0;
        return child;
      }) as typeof spawn;
      const child = await nodeHostedSpawn(startProcess).start(plain(['sleep', '60']));
      try {
        // Only ever raised: where the test itself stands higher (GitHub's computers: 500), the child keeps that number.
        const mine = Number(readFileSync('/proc/self/oom_score_adj', 'utf8'));
        expect(Number(readFileSync(`/proc/${pid}/oom_score_adj`, 'utf8'))).toBe(Math.max(300, mine));
      } finally {
        child.kill();
        await child.exited;
      }
    },
  );

  test('a child that exits mid-write reports one close and keeps EPIPE handled through teardown', async () => {
    // Arrange: block in read until the parent has a write in flight, then exit without consuming the pipe.
    const errors: string[] = [];
    const startProcess: typeof spawn = ((...args: Parameters<typeof spawn>) => {
      const input = spawn(...args);
      input.stdin?.on('error', (error: NodeJS.ErrnoException) => errors.push(error.code ?? 'unknown'));
      return input;
    }) as typeof spawn;
    const child = await nodeHostedSpawn(startProcess).start(plain(['sh', '-c', 'read -r line; exit 0']));
    const deadline = setTimeout(() => child.kill(), 10_000);
    let closed = 0;
    const stop = child.link.onClose(() => {
      closed += 1;
      child.link.close();
    });

    try {
      // Act: this is larger than the pipe's capacity, so exit interrupts its pending flush.
      child.link.write(new TextEncoder().encode(`go\n${'x'.repeat(8 * 1024 * 1024)}`));
      await child.exited;
      await until('the broken pipe closes the link', () => closed > 0);
      await until('the pending write fails with EPIPE', () => errors.includes('EPIPE'), 5_000);
      stop();
      child.link.close();

      // Assert
      expect(closed).toBe(1);
      expect(errors).toContain('EPIPE');
      expect(child.link.write(new Uint8Array(1))).toBe(0);
    } finally {
      clearTimeout(deadline);
      child.kill();
      await child.exited;
    }
  });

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
    const folder = mkdtempSync(join(tmpdir(), 'fyd-tails-'));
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
          // The program the generated registry names for `tails` opens its own log in the state folder the daemon names.
          environment: {
            PATH: process.env.PATH ?? '/usr/bin:/bin',
            [TAILS_STATE_ENVIRONMENT]: join(folder, 'tails'),
            [TAILS_ROOTS_ENVIRONMENT]: '[]',
          },
        }),
      declaration: () => ({}),
    });

    // Act
    await supervisor.start();
    await until('the Tail host says hello and is welcomed', () => supervisor.status().state === 'up');
    await supervisor.stop();
    rmSync(folder, { recursive: true, force: true });

    // Assert
    const status = supervisor.status();
    expect(status.state).toBe('stopped');
    expect(status.lastExit?.counted).toBe(false);
    expect(status.budget.crashes).toBe(0);
    expect(status).toMatchObject({ buildCheck: { kind: 'gap' } });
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
