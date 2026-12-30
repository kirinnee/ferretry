/**
 * `TmuxRunner.stop` polite: after the harness's own interrupt the stop WAITS, up to the grace, for the harness to leave by itself (its session is
 * gone, or every pane of it is dead: a pane outlives its program), asking tmux each poll and sleeping between polls; a session still there when the grace is spent is killed as a `now` stop kills it.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId, RunnerHandle } from '@ferretry/core-ferrets/contract';
import { TmuxRunner, type PaneProcessHost } from '../../../../daemon/adapters/tmux/tmux-runner.ts';

const OWNER = 'mw7bp99h-61f11260' as FerretId;
const PANE = '%5' as RunnerHandle;

/** A host that finds no process anywhere: what remains to prove is only the stop's own waiting. */
const nobody: PaneProcessHost = {
  startOf: async () => undefined,
  tree: async () => ({ kind: 'read', rows: [] }),
  signal: () => {
    throw new Error('nothing was named, so nothing may be signalled');
  },
  protectedPids: async () => [],
};

function world(
  leaving: (poll: number) => { code: number; stderr: string; stdout?: string },
  listPanes = { code: 0, stdout: '' },
) {
  const calls: string[] = [];
  const slept: number[] = [];
  let polls = 0;
  const runner = new TmuxRunner({
    tmux: {
      execute: async args => {
        calls.push(args[0] ?? '');
        if (args[0] === 'display-message') return { code: 0, stdout: `%5|10|0|fy-${OWNER}|1\n`, stderr: '' };
        if (args[0] === 'list-panes' && args.at(-1)?.startsWith('#{pane_dead}|') === true) {
          polls += 1;
          return { stdout: '', ...leaving(polls) };
        }
        if (args[0] === 'list-panes')
          return { ...listPanes, stderr: listPanes.code === 0 ? '' : 'no server running on /fixture/tmux.sock' };
        return { code: 0, stdout: '', stderr: '' };
      },
    },
    spawn: {} as never,
    socketPath: '/fixture/tmux.sock',
    processes: nobody,
    sleep: async ms => void slept.push(ms),
    politeGraceMs: 50,
    treeEnd: { stepMs: 0, pollMs: 10 },
    instantOf: () => 'then' as never,
    now: () => 'now' as never,
  });
  return { runner, calls, slept, polls: () => polls };
}

describe('a polite stop waits for the session to end by itself', () => {
  test('polls tmux and sleeps between polls until the session is gone, then still kills what the check might have missed', async () => {
    const w = world(poll => (poll < 3 ? { code: 0, stderr: '' } : { code: 1, stderr: "can't find session" }));

    await w.runner.stop(PANE, 'polite', OWNER);

    expect(w.polls()).toBe(3);
    expect(w.slept).toEqual([10, 10]);
    expect(w.calls.filter(call => call === 'send-keys')).toHaveLength(1);
    expect(w.calls.at(-1)).toBe('kill-session');
  });

  test('takes a session whose every pane is dead for one that ended, and one with a live pane beside it not', async () => {
    const dead = '1|%5|10|0|claude\n';
    const w = world(poll => ({
      code: 0,
      stderr: '',
      stdout: poll < 3 ? `${dead}0|%6|11|0|sh\n` : `${dead}1|%6|11|0|sh\n`,
    }));

    await w.runner.stop(PANE, 'polite', OWNER);

    expect(w.polls()).toBe(3);
    expect(w.calls.at(-1)).toBe('kill-session');
  });

  test('a look that fails says neither, and the next one is made', async () => {
    const w = world(poll => {
      if (poll === 1) throw new Error('tmux did not answer');
      return { code: 1, stderr: "can't find session" };
    });

    await w.runner.stop(PANE, 'polite', OWNER);

    expect(w.polls()).toBe(2);
  });

  test('spends the whole grace on a session that never ends, then kills it', async () => {
    const w = world(() => ({ code: 0, stderr: '' }));

    await w.runner.stop(PANE, 'polite', OWNER);

    expect(w.slept).toEqual([10, 10, 10, 10, 10]);
    expect(w.calls.at(-1)).toBe('kill-session');
  });

  test('names no process from a pane listing tmux refused, and still ends the session', async () => {
    const w = world(() => ({ code: 1, stderr: "can't find session" }), { code: 1, stdout: '' });

    await w.runner.stop(PANE, 'polite', OWNER);

    expect(w.calls).toContain('list-panes');
    expect(w.calls.at(-1)).toBe('kill-session');
  });
});
