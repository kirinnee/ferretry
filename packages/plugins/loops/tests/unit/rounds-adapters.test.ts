import { describe, expect, test } from 'bun:test';
import type { ChildHandle, Clock, RootHandle, SpawnPort } from '@ferretry/kernel/contract';
import { ok, err } from '@ferretry/std';
import { commandsAdapter, gitAdapter } from '../../daemon/lib/rounds/adapters.ts';
import type { CommandResult, RoundCommands } from '../../daemon/lib/rounds/ports.ts';

const SHA = 'a'.repeat(40);

/** What git was asked (the checkout of the commit and its removal): every fake spawn answers it. */
const gitCalls: { args: readonly string[]; cwd: unknown }[] = [];
const GIT_OK = {
  run: async (_program: string, args: readonly string[], options: { cwd?: unknown }) => {
    gitCalls.push({ args, cwd: options.cwd });
    return { exitCode: 0, signal: null, stdout: '', stderr: '' };
  },
};

/** One command in a snapshot of the commit: opened, run, closed (what a checkpoint does for each command). */
const exec = async (
  commands: RoundCommands,
  input: { lead: string; folder: string; command: string; timeoutMs: number },
): Promise<CommandResult> => {
  const snapshot = await commands.open(input.lead, input.folder, SHA);
  if (!snapshot.ok) return { exitCode: null, timedOut: false, tail: snapshot.error };
  try {
    return await snapshot.value.run({ command: input.command, timeoutMs: input.timeoutMs });
  } finally {
    await snapshot.value.close();
  }
};

/** A Placement that runs the command as given: the lead's limits are there, and add nothing the test cares about. */
const PASS_THROUGH = { place: async (_ferret: string, argv: readonly string[]) => ok(argv) } as never;

/** A work root that fences everything under `/work/lead`, as the real handle does. */
const root: RootHandle = {
  resolve: (name: string) =>
    name.includes('..') ? err('outside') : ok(name === '' ? '/work/lead' : `/work/lead/${name}`),
} as unknown as RootHandle;

const bytes = (text: string): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });

/** A clock whose timers fire only when a test says so. */
function manualClock() {
  const timers: { delay: number; fn: () => void; cancelled: boolean }[] = [];
  const clock = {
    after: (delay: unknown, fn: () => void) => {
      const timer = { delay: Number(delay), fn, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  } as unknown as Clock;
  return { clock, fire: (index: number) => !timers[index]?.cancelled && timers[index]?.fn(), timers };
}

describe('the checkpoint command runner', () => {
  const rig = (child: Partial<ChildHandle>, place?: (argv: readonly string[]) => readonly string[] | string) => {
    const calls: { program: string; args: readonly string[]; options: Record<string, unknown> }[] = [];
    const spawn = {
      ...GIT_OK,
      start: (program: string, args: readonly string[], options: Record<string, unknown>) => {
        calls.push({ program, args, options });
        return {
          pid: 1,
          stdout: bytes(''),
          stderr: bytes(''),
          exited: Promise.resolve(0),
          kill: () => undefined,
          ...child,
        } as ChildHandle;
      },
    } as unknown as SpawnPort;
    const time = manualClock();
    const commands = commandsAdapter({
      spawn,
      clock: time.clock,
      work: () => root,
      placement: () =>
        ({
          place: async (_ferret: string, argv: readonly string[]) => {
            const placed = place?.(argv);
            return typeof placed === 'string' ? err(placed) : ok(placed ?? argv);
          },
        }) as never,
      commandName: ferret => `its/${ferret}`,
    });
    return { calls, commands, time };
  };

  test('a command runs as the lead: sealed, in its limits, in its own group, in a folder under the lead’s root', async () => {
    const r = rig({ stdout: bytes('all green\n') });
    const result = await exec(r.commands, {
      lead: 'fy-lead',
      folder: '/work/lead/wt',
      command: 'bun test',
      timeoutMs: 5000,
    });
    expect(result).toEqual({ exitCode: 0, timedOut: false, tail: 'all green' });
    expect(r.calls[0]).toMatchObject({
      program: 'sh',
      args: ['-c', 'bun test'],
      options: { sealed: true, forFerret: 'fy-lead', ownGroup: true, env: { FY_TERMINAL: 'its/fy-lead' } },
    });
    // it ran in a checkout of the commit under the lead's own work root, and the checkout was removed afterwards
    expect(String(r.calls[0]?.options.cwd)).toMatch(/^\/work\/lead\/\.fy-round-check-aaaaaaaaaaaa-[0-9a-f]{8}$/u);
    expect(gitCalls.at(-2)?.args).toEqual([
      ...['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'],
      ...['worktree', 'add', '--detach', r.calls[0]?.options.cwd as string, SHA],
    ]);
    expect(gitCalls.at(-1)?.args).toEqual(['worktree', 'remove', '--force', r.calls[0]?.options.cwd as string]);
  });

  test('the placement wrapper is what is exec’d, and a refusal means the command never starts', async () => {
    const wrapped = rig({}, argv => ['systemd-run', '--', ...argv]);
    await exec(wrapped.commands, { lead: 'fy-lead', folder: '/work/lead', command: 'x', timeoutMs: 1 });
    expect(wrapped.calls[0]?.program).toBe('systemd-run');
    const refused = rig({}, () => 'limits are on but cannot be honoured');
    const result = await exec(refused.commands, { lead: 'fy-lead', folder: '/work/lead', command: 'x', timeoutMs: 1 });
    expect(result).toMatchObject({ exitCode: null, tail: 'limits are on but cannot be honoured' });
    expect(refused.calls).toEqual([]);
  });

  test('a folder outside the lead’s root never starts a child', async () => {
    const r = rig({});
    expect(r.commands.reaches('fy-lead', '/etc')).toBe(false);
    expect(r.commands.reaches('fy-lead', '/work/lead/sub')).toBe(true);
    expect(r.commands.reaches('fy-lead', '/work/lead')).toBe(true);
    const result = await exec(r.commands, { lead: 'fy-lead', folder: '/etc', command: 'x', timeoutMs: 1 });
    expect(result.exitCode).toBeNull();
    expect(r.calls).toEqual([]);
  });

  test('the timeout kills the group: SIGTERM, then SIGKILL, and the result says timed out', async () => {
    const killed: string[] = [];
    let end!: (code: number | null) => void;
    const exited = new Promise<number | null>(resolve => {
      end = resolve;
    });
    const r = rig({ exited, kill: (signal?: string) => void killed.push(signal ?? '') });
    const pending = exec(r.commands, { lead: 'fy-lead', folder: '/work/lead', command: 'sleep 9', timeoutMs: 10 });
    for (let turn = 0; turn < 100 && r.time.timers.length === 0; turn += 1) await Promise.resolve();
    expect(r.time.timers[0]?.delay).toBe(10);
    r.time.fire(0);
    expect(killed).toEqual(['SIGTERM']);
    r.time.fire(1);
    expect(killed).toEqual(['SIGTERM', 'SIGKILL']);
    end(null);
    expect(await pending).toMatchObject({ exitCode: null, timedOut: true });
  });

  test('only the last bytes of a long output are kept', async () => {
    const long = `${'x'.repeat(200_000)}the end`;
    const r = rig({ stdout: bytes(long) });
    const result = await exec(r.commands, { lead: 'fy-lead', folder: '/work/lead', command: 'x', timeoutMs: 1 });
    expect(result.tail.length).toBeLessThanOrEqual(64 * 1024);
    expect(result.tail.endsWith('the end')).toBe(true);
  });

  test('a spawn that throws is a failed command that says so, never a crash', async () => {
    const spawn = {
      ...GIT_OK,
      start: () => {
        throw new Error('no such program');
      },
    } as unknown as SpawnPort;
    const commands = commandsAdapter({
      spawn,
      clock: manualClock().clock,
      work: () => root,
      placement: () => PASS_THROUGH,
      commandName: () => 'its',
    });
    const result = await exec(commands, { lead: 'fy-lead', folder: '/work/lead', command: 'x', timeoutMs: 1 });
    expect(result.exitCode).toBeNull();
    expect(result.tail).toContain('no such program');
  });
});

describe('reading the head', () => {
  const git = (run: { exitCode: number | null; stdout: string; stderr: string }) =>
    gitAdapter({ spawn: { run: async () => ({ signal: null, ...run }) } as unknown as SpawnPort, work: () => root });

  test('a full sha is the head; anything else is a sentence', async () => {
    const sha = 'a'.repeat(40);
    expect(await git({ exitCode: 0, stdout: `${sha}\n`, stderr: '' }).head('fy-lead', '/work/lead')).toEqual(ok(sha));
    expect((await git({ exitCode: 0, stdout: 'HEAD', stderr: '' }).head('fy-lead', '/work/lead')).ok).toBe(false);
    expect((await git({ exitCode: 128, stdout: '', stderr: 'not a repo' }).head('fy-lead', '/work/lead')).ok).toBe(
      false,
    );
    expect((await git({ exitCode: 0, stdout: sha, stderr: '' }).head('fy-lead', '/etc')).ok).toBe(false);
  });
});

describe('a command with no limits to run in', () => {
  test('is not run at all: never in the daemon’s own slice', async () => {
    let started = false;
    const spawn = {
      ...GIT_OK,
      start: () => {
        started = true;
        throw new Error('must not start');
      },
    } as unknown as SpawnPort;
    const commands = commandsAdapter({
      spawn,
      clock: manualClock().clock,
      work: () => root,
      placement: () => undefined,
      commandName: () => 'its',
    });
    const result = await exec(commands, { lead: 'fy-lead', folder: '/work/lead', command: 'x', timeoutMs: 1 });
    expect(started).toBe(false);
    expect(result.exitCode).toBeNull();
    expect(result.tail).toContain('limits are not available');
  });
});

describe('the snapshot a command runs in', () => {
  const host = (spawn: object, workRoot: RootHandle = root) => ({
    spawn: spawn as SpawnPort,
    clock: manualClock().clock,
    work: () => workRoot,
    placement: () => PASS_THROUGH,
    commandName: () => 'its',
  });

  test('a commit that cannot be checked out is a sentence, and nothing runs', async () => {
    const spawn = {
      run: async () => ({ exitCode: 128, signal: null, stdout: '', stderr: 'fatal: invalid reference' }),
    };
    const opened = await commandsAdapter(host(spawn)).open('fy-lead', '/work/lead', SHA);
    expect(opened.ok).toBe(false);
    if (!opened.ok) expect(opened.error).toContain('invalid reference');
  });

  test('a git that cannot start is a sentence, a folder outside the lead’s root is refused, and a removal that fails is swallowed', async () => {
    const throwing = { run: async () => Promise.reject(new Error('no git')) };
    const failed = await commandsAdapter(host(throwing)).open('fy-lead', '/work/lead', SHA);
    expect(failed.ok).toBe(false);
    const outside = await commandsAdapter(host(GIT_OK)).open('fy-lead', '/etc', SHA);
    expect(outside.ok).toBe(false);
    const nameless: RootHandle = {
      resolve: (name: string) => (name === '' ? ok('/work/lead') : err('no such place')),
    } as unknown as RootHandle;
    const noPlace = await commandsAdapter(host(GIT_OK, nameless)).open('fy-lead', '/work/lead', SHA);
    expect(noPlace.ok).toBe(false);
    let removals = 0;
    const brittle = {
      run: async (_program: string, args: readonly string[]) => {
        if (args[1] === 'remove') {
          removals += 1;
          throw new Error('cannot remove');
        }
        return { exitCode: 0, signal: null, stdout: '', stderr: '' };
      },
    };
    const snapshot = await commandsAdapter(host(brittle)).open('fy-lead', '/work/lead', SHA);
    expect(snapshot.ok).toBe(true);
    if (snapshot.ok) await snapshot.value.close();
    expect(removals).toBe(1);
  });
});
