import { describe, expect, test } from 'bun:test';
import type { ChildEnvironment, ChildHandle, SpawnOptions, SpawnPort } from '@ferretry/kernel/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import { KernelSecretChildRunner } from '../../../../daemon/adapters/secrets/kernel-secret-child-runner.ts';
import type { ProgramLocator, SecretChildOutcome, SecretChildSpec } from '../../../../daemon/lib/secrets/types.ts';

const ENV = { handle: 'opaque' } as unknown as ChildEnvironment;
const SPEC: SecretChildSpec = {
  command: ['deploy', '--prod'],
  cwd: '/work/app',
  env: ENV,
  timeoutMs: 1000,
  maxOutputBytes: 8,
};
const SPAWN_FAILED: SecretChildOutcome = { outcome: 'spawn_failed', stdout: '', stderr: '', truncated: false };

const stream = (...chunks: string[]): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });

/** A stream that never ends by itself, as a grandchild keeping the pipe open does. */
const open = (...chunks: string[]): { stream: ReadableStream<Uint8Array>; cancelled: () => boolean } => {
  let cancelled = false;
  return {
    stream: new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      },
      cancel() {
        cancelled = true;
      },
    }),
    cancelled: () => cancelled,
  };
};

interface Started {
  program: string;
  args: readonly string[];
  options: unknown;
}

function machine(child: Partial<ChildHandle> | 'throw', locator?: ProgramLocator) {
  const started: Started[] = [];
  const killed: (string | undefined)[] = [];
  const spawn = {
    start: (program: string, args: readonly string[], options?: SpawnOptions) => {
      started.push({ program, args, options });
      if (child === 'throw') throw new Error('spawn refused');
      return {
        pid: 1,
        stdout: stream(),
        stderr: stream(),
        write: () => undefined,
        kill: (signal?: string) => killed.push(signal),
        exited: Promise.resolve(0),
        pipes: [],
        closePipes: () => undefined,
        ...child,
      } as ChildHandle;
    },
  } as unknown as SpawnPort;
  const clock = fixedClock();
  return { runner: new KernelSecretChildRunner(spawn, clock, locator), started, killed, clock };
}

describe('the secret child runner', () => {
  test('preserves the bound runtime without a second program lookup and refuses a changed command', async () => {
    let looked = false;
    const w = machine(
      {},
      {
        locate: async () => {
          looked = true;
          return { program: '/other/node' };
        },
      },
    );
    const boundary = { program: '/installed/node', secretVariables: [], verify: async () => true, holds: () => true };
    const spec = { ...SPEC, command: ['/installed/node', '/installed/npm-cli.js', 'whoami'], boundary };
    expect(await w.runner.run(spec)).toMatchObject({ outcome: 'exited', program: '/installed/node' });
    expect(looked).toBe(false);
    expect(w.started[0]?.args).toEqual(['/installed/npm-cli.js', 'whoami']);
    expect(await w.runner.run({ ...spec, command: ['/other/node'] })).toEqual(SPAWN_FAILED);
    expect(w.started).toHaveLength(1);
    expect(await w.runner.run({ ...spec, boundary: { ...boundary, verify: async () => false } })).toEqual(SPAWN_FAILED);
    expect(w.started).toHaveLength(1);
  });

  test('a child that exits is its exit code and its raw output, started without stdin and with only the handle as environment', async () => {
    const { runner, started } = machine({ stdout: stream('ok\n'), stderr: stream('warn'), exited: Promise.resolve(3) });
    expect(await runner.run(SPEC)).toEqual({
      outcome: 'exited',
      exitCode: 3,
      stdout: 'ok\n',
      stderr: 'warn',
      truncated: false,
    });
    expect(started).toEqual([
      { program: 'deploy', args: ['--prod'], options: { cwd: '/work/app', env: ENV, stdin: '' } },
    ]);
  });

  test('a child killed by a signal has no exit code to report', async () => {
    const { runner } = machine({ exited: Promise.resolve(null) });
    expect(await runner.run(SPEC)).toEqual({ outcome: 'exited', stdout: '', stderr: '', truncated: false });
  });

  test('output past the ceiling is cut and said to be cut, whichever stream carried it', async () => {
    const out = machine({ stdout: stream('0123456789', 'abc') });
    expect(await out.runner.run(SPEC)).toMatchObject({ stdout: '01234567', truncated: true });
    const err = machine({ stderr: stream('0123', '456789') });
    expect(await err.runner.run(SPEC)).toMatchObject({ stderr: '01234567', truncated: true });
  });

  test('no command at all is a failed spawn, and nothing is started', async () => {
    const { runner, started } = machine({});
    expect(await runner.run({ ...SPEC, command: [] })).toEqual(SPAWN_FAILED);
    expect(started).toEqual([]);
  });

  test('a spawn the host refuses is a failed spawn that says nothing about what was spawned', async () => {
    const { runner } = machine('throw');
    const outcome = await runner.run(SPEC);
    expect(outcome).toEqual(SPAWN_FAILED);
    expect(JSON.stringify(outcome)).not.toContain('deploy');
  });

  test('a program lookup that fails is a failed spawn before anything starts', async () => {
    const { runner, started } = machine(
      {},
      {
        locate: async () => {
          throw new Error('no PATH');
        },
      },
    );
    expect(await runner.run(SPEC)).toEqual(SPAWN_FAILED);
    expect(started).toEqual([]);
  });

  test('a located program is what is started, and the outcome names it and whether it could be replaced', async () => {
    const seen: unknown[][] = [];
    const locating = (replaceable: boolean): ProgramLocator => ({
      locate: async (program, cwd, path) => {
        seen.push([program, cwd, path]);
        return { program: `/usr/local/bin/${program}`, ...(replaceable ? { replaceable: true as const } : {}) };
      },
    });
    const writable = machine({}, locating(true));
    expect(await writable.runner.run({ ...SPEC, path: '/opt/bin' })).toMatchObject({
      outcome: 'exited',
      program: '/usr/local/bin/deploy',
      replaceable: true,
    });
    expect(writable.started[0]?.program).toBe('/usr/local/bin/deploy');
    expect(seen).toEqual([['deploy', '/work/app', '/opt/bin']]);
    const fixed = machine({}, locating(false));
    const outcome = await fixed.runner.run(SPEC);
    expect(outcome.program).toBe('/usr/local/bin/deploy');
    expect(outcome).not.toHaveProperty('replaceable');
  });

  test('a child that outlives its budget is killed, and what it printed is kept, never an exit status', async () => {
    const stdout = open('partial');
    const stderr = open();
    const { runner, killed, clock } = machine({
      stdout: stdout.stream,
      stderr: stderr.stream,
      exited: new Promise<number | null>(() => undefined),
    });
    const running = runner.run(SPEC);
    await Bun.sleep(0);
    await clock.advance(1000);
    expect(await running).toEqual({ outcome: 'timeout', stdout: 'partial', stderr: '', truncated: true });
    expect(killed).toEqual(['SIGKILL']);
    // The pipe a grandchild kept open is let go, not waited on.
    expect(stdout.cancelled()).toBe(true);
    expect(stderr.cancelled()).toBe(true);
    expect(clock.pending()).toBe(0);
  });
});

describe('a boundary run waits, for a short while, for a killed child to be gone', () => {
  const boundary = { verify: async () => true, holds: () => true, secretVariables: [] };
  const never = () => new Promise<number | null>(() => undefined);
  function slowToDie(log: string[]) {
    let gone!: () => void;
    let failed!: () => void;
    const exited = new Promise<number | null>((resolve, reject) => {
      gone = () => resolve(null);
      failed = () => reject(new Error('lost the child'));
    });
    const spawn = {
      start: () =>
        ({
          pid: 1,
          stdout: open('partial').stream,
          stderr: open().stream,
          write: () => undefined,
          kill: () => undefined,
          exited,
          pipes: [],
          closePipes: () => undefined,
        }) as unknown as ChildHandle,
    } as unknown as SpawnPort;
    const clock = fixedClock();
    return {
      runner: new KernelSecretChildRunner(spawn, clock, undefined, false, { log: code => void log.push(code) }),
      clock,
      gone,
      failed,
    };
  }
  test('after the time limit it returns only once the child is seen to end (the caller closes its channel and folder after)', async () => {
    const log: string[] = [];
    const w = slowToDie(log);
    let returned = false;
    const running = w.runner.run({ ...SPEC, boundary }).then(outcome => {
      returned = true;
      return outcome;
    });
    await Bun.sleep(0);
    await w.clock.advance(1000);
    await Bun.sleep(0);
    expect(returned).toBe(false);
    w.gone();
    expect((await running).outcome).toBe('timeout');
    expect(log).toEqual([]);
    expect(w.clock.pending()).toBe(0);
  });
  test('a child whose exit cannot be read after the kill counts as gone: the run still answers timeout, nothing is logged', async () => {
    const log: string[] = [];
    const w = slowToDie(log);
    const running = w.runner.run({ ...SPEC, boundary });
    await Bun.sleep(0);
    await w.clock.advance(1000);
    await Bun.sleep(0);
    w.failed();
    expect((await running).outcome).toBe('timeout');
    expect(log).toEqual([]);
  });
  test('if 2 s pass and the child is still not seen to end, it returns anyway and logs a code, by code only', async () => {
    const log: string[] = [];
    const w = slowToDie(log);
    const running = w.runner.run({ ...SPEC, boundary });
    await Bun.sleep(0);
    await w.clock.advance(1000);
    await Bun.sleep(0);
    await w.clock.advance(2000);
    expect((await running).outcome).toBe('timeout');
    expect(log).toEqual(['child_end_not_seen']);
    expect(w.clock.pending()).toBe(0);
  });
  test('a started hook that throws also waits for the child to be gone', async () => {
    const log: string[] = [];
    const w = slowToDie(log);
    let returned = false;
    const running = w.runner
      .run({
        ...SPEC,
        boundary: {
          ...boundary,
          started: () => {
            throw new Error('no parent');
          },
        },
      })
      .then(outcome => {
        returned = true;
        return outcome;
      });
    await Bun.sleep(0);
    expect(returned).toBe(false);
    w.gone();
    expect(await running).toEqual(SPAWN_FAILED);
  });
  test('a run with no boundary is unchanged: no wait after the kill', async () => {
    const { runner, clock } = machine({ stdout: open('x').stream, stderr: open().stream, exited: never() });
    const running = runner.run(SPEC);
    await Bun.sleep(0);
    await clock.advance(1000);
    expect((await running).outcome).toBe('timeout');
    expect(clock.pending()).toBe(0);
  });
});

describe('a constrained use is rechecked after the final locator await', () => {
  test('revocation during the lookup refuses the spawn', async () => {
    let live = true;
    const { runner, started } = machine(
      {},
      {
        locate: async () => {
          await Promise.resolve();
          live = false;
          return undefined;
        },
      },
    );
    expect(
      await runner.run({ ...SPEC, boundary: { verify: async () => live, holds: () => live, secretVariables: [] } }),
    ).toEqual(SPAWN_FAILED);
    expect(started).toEqual([]);
  });
  test('revocation during async verification refuses the spawn even when the stale check answers yes', async () => {
    let live = true;
    const { runner, started } = machine({});
    expect(
      await runner.run({
        ...SPEC,
        boundary: {
          verify: async () => {
            live = false;
            return true;
          },
          holds: () => live,
          secretVariables: [],
        },
      }),
    ).toEqual(SPAWN_FAILED);
    expect(started).toEqual([]);
  });
  test('a live constrained child inherits no daemon variables', async () => {
    const { runner, started } = machine({});
    expect(
      (await runner.run({ ...SPEC, boundary: { verify: async () => true, holds: () => true, secretVariables: [] } }))
        .outcome,
    ).toBe('exited');
    expect(started[0]?.options).toEqual({ cwd: '/work/app', env: ENV, sealed: true, inheritEnv: false, stdin: '' });
  });
  test('a started hook is told the child pid before anything is awaited; one that throws kills the child and the use is spawn_failed', async () => {
    const told: number[] = [];
    const first = machine({});
    const boundary = { verify: async () => true, holds: () => true, secretVariables: [] };
    const run = first.runner.run({ ...SPEC, boundary: { ...boundary, started: child => void told.push(child.pid) } });
    expect(told).toEqual([]);
    expect((await run).outcome).toBe('exited');
    expect(told).toEqual([1]);
    const second = machine({});
    const refused = await second.runner.run({
      ...SPEC,
      boundary: {
        ...boundary,
        started: () => {
          throw new Error('no parent');
        },
      },
    });
    expect(refused).toEqual(SPAWN_FAILED);
    expect(second.killed).toEqual(['SIGKILL']);
  });
  test('the child of a use never gets a terminal: stdin is empty, stdout and stderr are read through pipes, and the spawn options name no terminal', async () => {
    const { runner, started } = machine({ stdout: stream('out'), stderr: stream('err') });
    const done = await runner.run({
      ...SPEC,
      boundary: { verify: async () => true, holds: () => true, secretVariables: [] },
    });
    expect(done).toMatchObject({ outcome: 'exited', stdout: 'out', stderr: 'err' });
    const options = started[0]?.options as Record<string, unknown>;
    expect(options.stdin).toBe('');
    expect(Object.keys(options).sort()).toEqual(['cwd', 'env', 'inheritEnv', 'sealed', 'stdin']);
    for (const word of ['tty', 'pty', 'terminal', 'stdout', 'stderr']) expect(options).not.toHaveProperty(word);
  });
});
