/**
 * `Runner.stop`'s LAST LOOK (`options.beforeKill`): the runner asks it once its own proof of ownership and its preparation
 * (naming the processes under the session) are done, immediately before the FIRST destructive command, and a no, a throw or
 * anything but `true` ends the stop with NOTHING pressed or killed.
 */
import { describe, expect, test } from 'bun:test';
import { type FerretId, type RunnerHandle, StopGuardDeclined } from '@ferretry/core-ferrets/contract';
import { ferretTmuxSession, TmuxRunner } from '../../../../daemon/adapters/tmux/tmux-runner.ts';

const FERRET = 'stubborn' as FerretId;
const HANDLE = '%7' as RunnerHandle;
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
const fail = (stderr: string) => ({ code: 1, stdout: '', stderr });

interface Script {
  /** The session the pane belongs to (`undefined`: the pane is not there). */
  readonly session?: string;
  /** Whether the ferret's own session is there when asked by name. */
  readonly named?: 'present' | 'absent';
  /** The pane_dead column `list-panes -F #{pane_dead}` answers for the session. */
  readonly panes?: string;
  /** What `list-panes -F #{pane_dead}` answers instead, when set. */
  readonly panesRefused?: string;
  /** A process under the pane, named before anything is ended and gone once its session is killed. */
  readonly process?: boolean;
}

function world(script: Script) {
  const trace: string[] = [];
  let killed = false;
  const runner = new TmuxRunner({
    tmux: {
      execute: async args => {
        trace.push(args[0] ?? '');
        switch (args[0]) {
          case 'display-message':
            return script.session === undefined
              ? fail("can't find pane")
              : ok([HANDLE, '123', '0', script.session, '1000'].join('|'));
          case 'list-panes':
            if (args.includes('#{pane_dead}'))
              return script.panesRefused === undefined ? ok(script.panes ?? '0') : fail(script.panesRefused);
            return ok('123');
          case 'has-session':
            return (script.named ?? 'present') === 'present' ? ok() : fail("can't find session: fy-stubborn");
          case 'kill-session':
            killed = true;
            return ok();
          case 'send-keys':
            return ok();
          default:
            throw new Error(`unexpected tmux command ${args[0] ?? ''}`);
        }
      },
    },
    processes: {
      protectedPids: async () => [],
      startOf: async () => (script.process === true && !killed ? 77 : undefined),
      tree: async () => {
        throw new Error('no process roots');
      },
      signal: () => {
        throw new Error('must never signal a real process');
      },
    },
    spawn: {
      run: async () => {
        throw new Error('a stop must not spawn');
      },
      runBytes: () => Promise.reject(new Error('a stop must not spawn')),
      start: () => {
        throw new Error('a stop must not spawn');
      },
    },
    socketPath: '/fixture/tmux.sock',
    sleep: async () => undefined,
    politeGraceMs: 0,
    instantOf: () => 'now' as never,
    now: () => 'now' as never,
  });
  return { runner, trace };
}

const own = { session: ferretTmuxSession(FERRET) };
const guard = (trace: string[], answer: boolean | 'throw' | 'text') => async (): Promise<boolean> => {
  trace.push('last look');
  if (answer === 'throw') throw new Error('could not look');
  return (answer === 'text' ? 'yes' : answer) as boolean;
};

describe('the last look of a stop through the pane', () => {
  test('is asked after the proof and the preparation, immediately before the kill', async () => {
    const { runner, trace } = world(own);

    await runner.stop(HANDLE, 'now', FERRET, { beforeKill: guard(trace, true) });

    expect(trace).toEqual(['display-message', 'list-panes', 'last look', 'kill-session']);
  });

  test.each([[false], ['throw'], ['text']] as const)(
    'kills nothing when it answers %s, and rejects as declined',
    async answer => {
      const { runner, trace } = world(own);

      await expect(runner.stop(HANDLE, 'now', FERRET, { beforeKill: guard(trace, answer) })).rejects.toBeInstanceOf(
        StopGuardDeclined,
      );

      expect(trace).toEqual(['display-message', 'list-panes', 'last look']);
    },
  );

  test('is asked once, before the harness interrupt of a polite stop, and a no presses nothing', async () => {
    const polite = world(own);
    await polite.runner.stop(HANDLE, 'polite', FERRET, { beforeKill: guard(polite.trace, true) });
    expect(polite.trace.filter(call => call === 'last look')).toHaveLength(1);
    expect(polite.trace.indexOf('last look')).toBeLessThan(polite.trace.indexOf('send-keys'));

    const refused = world(own);
    await expect(
      refused.runner.stop(HANDLE, 'polite', FERRET, { beforeKill: guard(refused.trace, false) }),
    ).rejects.toBeInstanceOf(StopGuardDeclined);
    expect(refused.trace).not.toContain('send-keys');
    expect(refused.trace).not.toContain('kill-session');
  });

  test('is asked before the kill when a process was named, and the stop then ends it', async () => {
    const { runner, trace } = world({ ...own, process: true });

    await runner.stop(HANDLE, 'now', FERRET, { beforeKill: guard(trace, true) });

    expect(trace).toEqual(['display-message', 'list-panes', 'last look', 'kill-session']);
  });

  test('is never asked of an ordinary stop, which is unchanged, nor where nothing would be ended', async () => {
    const ordinary = world(own);
    await ordinary.runner.stop(HANDLE, 'now', FERRET);
    expect(ordinary.trace).toEqual(['display-message', 'list-panes', 'kill-session']);

    // A person's own shell is never ended through a handle, so there is nothing to look last at.
    const shell = world({ session: 'main' });
    await shell.runner.stop(HANDLE, 'now', undefined, { beforeKill: guard(shell.trace, false) });
    expect(shell.trace).toEqual(['display-message']);
  });
});

describe('the last look of a stop by the ferret’s exact session name', () => {
  test('is asked before the kill, after the processes are named', async () => {
    const { runner, trace } = world({ named: 'present' });

    await runner.stop(HANDLE, 'now', FERRET, { beforeKill: guard(trace, true) });

    expect(trace).toEqual(['display-message', 'has-session', 'list-panes', 'last look', 'kill-session']);
  });

  test('kills nothing when it says no', async () => {
    const { runner, trace } = world({ named: 'present' });

    await expect(runner.stop(HANDLE, 'now', FERRET, { beforeKill: guard(trace, false) })).rejects.toBeInstanceOf(
      StopGuardDeclined,
    );

    expect(trace).not.toContain('kill-session');
  });

  test('is asked before the interrupt of a polite stop, and a no presses nothing', async () => {
    const { runner, trace } = world({ named: 'present', panes: '0' });

    await expect(runner.stop(HANDLE, 'polite', FERRET, { beforeKill: guard(trace, false) })).rejects.toBeInstanceOf(
      StopGuardDeclined,
    );

    expect(trace).not.toContain('send-keys');
    expect(trace).not.toContain('kill-session');
  });

  test('a session that vanishes between the checks asks nothing when no process was named', async () => {
    const { runner, trace } = world({ named: 'present', panesRefused: "can't find session: fy-stubborn" });

    await runner.stop(HANDLE, 'polite', FERRET, { beforeKill: guard(trace, false) });

    expect(trace).not.toContain('last look');
    expect(trace).not.toContain('kill-session');
  });

  test('a session already gone asks nothing and ends nothing', async () => {
    const { runner, trace } = world({ named: 'absent' });

    await runner.stop(HANDLE, 'now', FERRET, { beforeKill: guard(trace, false) });

    expect(trace).not.toContain('last look');
    expect(trace).not.toContain('kill-session');
  });
});
