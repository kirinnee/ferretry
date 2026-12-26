/**
 * `TmuxRunner.exited`: the proof that a ferret's pane is still THERE with its program ended (`remain-on-exit`), and how
 * it ended. A live pane, a pane the session does not hold, a missing session and every refusal prove nothing.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId, RunnerHandle } from '@ferretry/core-ferrets/contract';
import type { Redaction } from '@ferretry/kernel/contract';
import { testActRunner, TestMintedIds } from '@ferretry/kernel/testing';
import { TmuxRunner } from '../../../../daemon/adapters/tmux/tmux-runner.ts';

const FERRET = 'mw7bp88g-50e00159' as FerretId;
const HANDLE = '%7' as RunnerHandle;
const SECRET = 'sk-live-exited';
const NOW = '2026-11-08T10:00:00.000Z';

interface Answers {
  /** What list-panes prints; a function is read at EVERY ask (a pane whose code appears later). */
  readonly panes?: string | (() => string);
  /** Called when a small child is started on the server (`run-shell`); the throw of a failing one is the failure. */
  readonly onPoke?: () => void | Promise<void>;
  /** Without it the runner has no sleep port. */
  readonly sleeps?: number[];
  readonly listCode?: number;
  readonly listStderr?: string;
  readonly screen?: string;
  readonly captureCode?: number;
  readonly watched?: boolean;
  readonly held?: boolean;
}

function runner(answers: Answers) {
  const calls: (readonly string[])[] = [];
  const redaction: Redaction = {
    read: async fn =>
      await fn({
        text: text => text.replaceAll(SECRET, '*'.repeat(SECRET.length)),
        cells: cells => cells,
        lines: lines => lines,
      }),
  };
  const subject = new TmuxRunner({
    tmux: {
      execute: async args => {
        calls.push(args);
        if (args[0] === 'list-panes')
          return {
            code: answers.listCode ?? 0,
            stdout: typeof answers.panes === 'function' ? answers.panes() : (answers.panes ?? ''),
            stderr: answers.listStderr ?? '',
          };
        if (args[0] === 'run-shell') {
          await answers.onPoke?.();
          return { code: 0, stdout: '', stderr: '' };
        }
        if (args[0] === 'capture-pane')
          return { code: answers.captureCode ?? 0, stdout: answers.screen ?? '', stderr: '' };
        throw new Error(`exited must not run ${args[0]}`);
      },
    },
    spawn: {
      run: async () => {
        throw new Error('exited must not spawn');
      },
      runBytes: () => Promise.reject(new Error('exited must not spawn')),
      start: () => {
        throw new Error('exited must not spawn');
      },
    },
    socketPath: '/fixture/tmux.sock',
    instantOf: () => NOW as never,
    now: () => NOW as never,
    ...(answers.sleeps === undefined
      ? {}
      : {
          sleep: async (ms: number) => {
            answers.sleeps?.push(ms);
          },
        }),
    ...(answers.watched === false
      ? {}
      : {
          look: {
            act: testActRunner({
              holds: () => ({ decide: () => (answers.held === true ? { refused: 'input_pending' } : 'allow') }),
              actor: () => 'ferret',
              minted: new TestMintedIds(),
            }),
            redaction,
            digest: text => `digest:${text.length}`,
          },
        }),
  });
  return { subject, calls };
}

describe('TmuxRunner.exited', () => {
  test("asks list-panes of the ferret's own session by its exact name, and reads no screen", async () => {
    const { subject, calls } = runner({ panes: '%7|1||9\n', screen: 'bye\n' });
    await subject.exited(FERRET, HANDLE);
    expect(calls).toEqual([
      [
        'list-panes',
        '-s',
        '-t',
        `=fy-${FERRET}`,
        '-F',
        '#{pane_id}|#{pane_dead}|#{pane_dead_status}|#{pane_dead_signal}',
      ],
    ]);
  });

  test('a pane killed by a signal answers the signal and NOTHING the pane showed', async () => {
    const screen = `token ${SECRET}\n\nKilled\n\n\n`;
    const exit = await runner({ panes: '%7|1||9\n', screen }).subject.exited(FERRET, HANDLE);
    expect(exit).toEqual({ signal: 9 });
    expect(JSON.stringify(exit)).not.toContain('Killed');
  });

  test('a pane whose program exited answers its status, 0 included', async () => {
    expect(await runner({ panes: '%7|1|2|\n' }).subject.exited(FERRET, HANDLE)).toEqual({ status: 2 });
    expect(await runner({ panes: '%7|1|0|\n' }).subject.exited(FERRET, HANDLE)).toEqual({ status: 0 });
  });

  test('a dead pane tmux gave nothing for, with no sleep port, is asked for ONCE and then said as it is', async () => {
    const calls = runner({ panes: '%7|1||\n' });
    expect(await calls.subject.exited(FERRET, HANDLE)).toEqual({});
    expect(calls.calls.map(call => call[0])).toEqual(['list-panes', 'run-shell', 'list-panes']);
    expect(calls.calls[1]).toEqual(['run-shell', 'true']);
  });

  /** A tmux that keeps the exit code back until another child of its server ends (3.4): `ended` fills it in. */
  function holding(code: string, pokesNeeded: number) {
    let pokes = 0;
    return {
      pokes: () => pokes,
      answers: {
        panes: () => (pokes >= pokesNeeded ? `%7|1|${code}\n` : '%7|1||\n'),
        onPoke: () => {
          pokes++;
        },
      },
    };
  }

  test('the code tmux holds back comes with the first small child on its server: no waiting at all', async () => {
    const tmux = holding('143|', 1);
    const sleeps: number[] = [];
    expect(await runner({ ...tmux.answers, sleeps }).subject.exited(FERRET, HANDLE)).toEqual({ status: 143 });
    expect(sleeps.filter(ms => ms === 250)).toEqual([]);
    expect(tmux.pokes()).toBe(1);
  });

  test('a signal comes the same way (KILL: 9, TERM: 15), and an /exit that was held back is a clean 0, never "not recorded"', async () => {
    expect(await runner({ ...holding('|9', 1).answers, sleeps: [] }).subject.exited(FERRET, HANDLE)).toEqual({
      signal: 9,
    });
    expect(await runner({ ...holding('|15', 1).answers, sleeps: [] }).subject.exited(FERRET, HANDLE)).toEqual({
      signal: 15,
    });
    expect(await runner({ ...holding('0|', 1).answers, sleeps: [] }).subject.exited(FERRET, HANDLE)).toEqual({
      status: 0,
    });
  });

  test('a code that only the SECOND small child brings (at about 2 s) is read; the waits are 250 ms steps, 5 s at most', async () => {
    const tmux = holding('143|', 2);
    const sleeps: number[] = [];
    expect(await runner({ ...tmux.answers, sleeps }).subject.exited(FERRET, HANDLE)).toEqual({ status: 143 });
    expect(tmux.pokes()).toBe(2);
    expect(sleeps.filter(ms => ms === 250)).toHaveLength(7);
  });

  test('a code that never comes: 5 s of reading, two small children, then "not recorded" at once on every later ask', async () => {
    const tmux = holding('143|', 99);
    const sleeps: number[] = [];
    const { subject, calls } = runner({ ...tmux.answers, sleeps });
    expect(await subject.exited(FERRET, HANDLE)).toEqual({});
    expect(tmux.pokes()).toBe(2);
    expect(sleeps.filter(ms => ms === 250)).toHaveLength(18);
    const before = calls.length;
    expect(await subject.exited(FERRET, HANDLE)).toEqual({});
    expect(calls.length - before).toBe(1);
  });

  test('a small child that fails or hangs holds nobody up beyond its limit', async () => {
    const failing = runner({
      panes: '%7|1||\n',
      sleeps: [],
      onPoke: () => {
        throw new Error('no such server');
      },
    });
    expect(await failing.subject.exited(FERRET, HANDLE)).toEqual({});
    const hanging = runner({
      panes: '%7|1||\n',
      sleeps: [],
      onPoke: async () => await new Promise<void>(() => undefined),
    });
    expect(await hanging.subject.exited(FERRET, HANDLE)).toEqual({});
  });

  test('twenty dead panes asking together on one server start a few small children, not twenty', async () => {
    let pokes = 0;
    const { subject } = runner({
      panes: '%7|1||\n',
      sleeps: [],
      onPoke: async () => {
        pokes++;
        await Promise.resolve();
        await Promise.resolve();
      },
    });
    const ferrets = Array.from({ length: 20 }, (_, index) => `mw7bp88g-${String(index).padStart(8, '0')}` as FerretId);
    await Promise.all(ferrets.map(async ferret => await subject.exited(ferret, HANDLE)));
    expect(pokes).toBeLessThanOrEqual(4);
  });

  test('a pane that turns out live or gone while it is waited for proves nothing, and nothing is remembered', async () => {
    let asks = 0;
    const { subject } = runner({ panes: () => (++asks === 1 ? '%7|1||\n' : '%7|0||\n'), sleeps: [] });
    expect(await subject.exited(FERRET, HANDLE)).toBeUndefined();
    expect(await subject.exited(FERRET, HANDLE)).toBeUndefined();
  });

  test('a live pane is never read dead', async () => {
    const { subject, calls } = runner({ panes: '%7|0||\n' });
    expect(await subject.exited(FERRET, HANDLE)).toBeUndefined();
    expect(calls.map(call => call[0])).toEqual(['list-panes']);
  });

  test('only the exact pane id counts: a dead pane that is not the handle proves nothing', async () => {
    expect(await runner({ panes: '%8|1|1|\n%7|0||\n' }).subject.exited(FERRET, HANDLE)).toBeUndefined();
    expect(await runner({ panes: '%70|1|1|\n' }).subject.exited(FERRET, HANDLE)).toBeUndefined();
  });

  test('a session that is not there, or any refusal, proves nothing', async () => {
    expect(
      await runner({ listCode: 1, listStderr: `can't find session: fy-${FERRET}` }).subject.exited(FERRET, HANDLE),
    ).toBeUndefined();
    expect(
      await runner({ listCode: 1, listStderr: 'no server running' }).subject.exited(FERRET, HANDLE),
    ).toBeUndefined();
    expect(await runner({ panes: 'garbage' }).subject.exited(FERRET, HANDLE)).toBeUndefined();
  });

  test('a handle that is not a pane id is not asked about', async () => {
    const { subject, calls } = runner({ panes: '%7|1||9\n' });
    expect(await subject.exited(FERRET, 'not-a-pane' as RunnerHandle)).toBeUndefined();
    expect(calls).toEqual([]);
  });
});

describe('TmuxRunner.deadScreen', () => {
  test('re-proves the pane is dead, then answers the whole screen MASKED (the keeper cuts it)', async () => {
    const screen = `token ${SECRET}\n\nKilled\n\n\n`;
    const { subject, calls } = runner({ panes: '%7|1||9\n', screen });
    const shown = await subject.deadScreen(FERRET, HANDLE);
    expect(shown).toContain(`token ${'*'.repeat(SECRET.length)}`);
    expect(shown).toContain('Killed');
    expect(shown).not.toContain(SECRET);
    expect(calls.map(call => call[0])).toEqual(['list-panes', 'capture-pane']);
  });

  test('a live pane, a pane that is not the handle and a handle that is no pane id show nothing and read nothing', async () => {
    for (const panes of ['%7|0||\n', '%8|1|1|\n', '']) {
      const { subject, calls } = runner({ panes, screen: 'x' });
      expect(await subject.deadScreen(FERRET, HANDLE)).toBeUndefined();
      expect(calls.map(call => call[0])).not.toContain('capture-pane');
    }
    const { subject, calls } = runner({ panes: '%7|1||9\n', screen: 'x' });
    expect(await subject.deadScreen(FERRET, 'not-a-pane' as RunnerHandle)).toBeUndefined();
    expect(calls).toEqual([]);
  });

  test('a held pane, a runner with no look wiring and an unreadable pane show nothing', async () => {
    expect(
      await runner({ panes: '%7|1||9\n', screen: 'x', held: true }).subject.deadScreen(FERRET, HANDLE),
    ).toBeUndefined();
    expect(
      await runner({ panes: '%7|1||9\n', screen: 'x', watched: false }).subject.deadScreen(FERRET, HANDLE),
    ).toBeUndefined();
    expect(await runner({ panes: '%7|1||9\n', captureCode: 1 }).subject.deadScreen(FERRET, HANDLE)).toBeUndefined();
  });
});
