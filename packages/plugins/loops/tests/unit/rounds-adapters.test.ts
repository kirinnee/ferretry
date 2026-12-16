import { describe, expect, test } from 'bun:test';
import type { ChildHandle, Clock, RootHandle, SpawnPort } from '@ferretry/kernel/contract';
import { ok, err } from '@ferretry/std';
import { commandsAdapter, gitAdapter } from '../../daemon/lib/rounds/adapters.ts';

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
    });
    return { calls, commands, time };
  };

  test('a command runs as the lead: sealed, in its limits, in its own group, in a folder under the lead’s root', async () => {
    const r = rig({ stdout: bytes('all green\n') });
    const result = await r.commands.run({
      lead: 'fy-lead',
      folder: '/work/lead/wt',
      command: 'bun test',
      timeoutMs: 5000,
    });
    expect(result).toEqual({ exitCode: 0, timedOut: false, tail: 'all green' });
    expect(r.calls[0]).toMatchObject({
      program: 'sh',
      args: ['-c', 'bun test'],
      options: { sealed: true, forFerret: 'fy-lead', ownGroup: true, cwd: '/work/lead/wt' },
    });
  });

  test('the placement wrapper is what is exec’d, and a refusal means the command never starts', async () => {
    const wrapped = rig({}, argv => ['systemd-run', '--', ...argv]);
    await wrapped.commands.run({ lead: 'fy-lead', folder: '/work/lead', command: 'x', timeoutMs: 1 });
    expect(wrapped.calls[0]?.program).toBe('systemd-run');
    const refused = rig({}, () => 'limits are on but cannot be honoured');
    const result = await refused.commands.run({ lead: 'fy-lead', folder: '/work/lead', command: 'x', timeoutMs: 1 });
    expect(result).toMatchObject({ exitCode: null, tail: 'limits are on but cannot be honoured' });
    expect(refused.calls).toEqual([]);
  });

  test('a folder outside the lead’s root never starts a child', async () => {
    const r = rig({});
    expect(r.commands.reaches('fy-lead', '/etc')).toBe(false);
    expect(r.commands.reaches('fy-lead', '/work/lead/sub')).toBe(true);
    expect(r.commands.reaches('fy-lead', '/work/lead')).toBe(true);
    const result = await r.commands.run({ lead: 'fy-lead', folder: '/etc', command: 'x', timeoutMs: 1 });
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
    const pending = r.commands.run({ lead: 'fy-lead', folder: '/work/lead', command: 'sleep 9', timeoutMs: 10 });
    await Promise.resolve();
    await Promise.resolve();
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
    const result = await r.commands.run({ lead: 'fy-lead', folder: '/work/lead', command: 'x', timeoutMs: 1 });
    expect(result.tail.length).toBeLessThanOrEqual(64 * 1024);
    expect(result.tail.endsWith('the end')).toBe(true);
  });

  test('a spawn that throws is a failed command that says so, never a crash', async () => {
    const spawn = {
      start: () => {
        throw new Error('no such program');
      },
    } as unknown as SpawnPort;
    const commands = commandsAdapter({
      spawn,
      clock: manualClock().clock,
      work: () => root,
      placement: () => PASS_THROUGH,
    });
    const result = await commands.run({ lead: 'fy-lead', folder: '/work/lead', command: 'x', timeoutMs: 1 });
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
    });
    const result = await commands.run({ lead: 'fy-lead', folder: '/work/lead', command: 'x', timeoutMs: 1 });
    expect(started).toBe(false);
    expect(result.exitCode).toBeNull();
    expect(result.tail).toContain('limits are not available');
  });
});
