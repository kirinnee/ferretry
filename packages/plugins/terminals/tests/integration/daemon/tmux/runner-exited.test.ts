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
  readonly panes?: string;
  readonly listCode?: number;
  readonly listStderr?: string;
  readonly screen?: string;
  readonly captureCode?: number;
  readonly watched?: boolean;
  readonly held?: boolean;
  /** The runner's clock: a test moves it (default: fixed). */
  readonly clock?: { at: string };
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
          return { code: answers.listCode ?? 0, stdout: answers.panes ?? '', stderr: answers.listStderr ?? '' };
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
    now: () => (answers.clock?.at ?? NOW) as never,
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

  test('a dead pane tmux has recorded nothing for YET is not proven, and stays "not recorded" only after the grace', async () => {
    const clock = { at: NOW };
    const { subject } = runner({ panes: '%7|1||\n', clock });
    expect(await subject.exited(FERRET, HANDLE)).toBeUndefined();
    clock.at = '2026-11-08T10:00:04.900Z';
    expect(await subject.exited(FERRET, HANDLE)).toBeUndefined();
    clock.at = '2026-11-08T10:00:05.000Z';
    expect(await subject.exited(FERRET, HANDLE)).toEqual({});
  });

  for (const [late, ms] of [
    ['143 late by 0.4 s', 400],
    ['143 late by 1 s', 1_000],
    ['143 late by 4 s', 4_000],
  ] as const)
    test(`the exit code ${late}: the first look says nothing, the later one the real status`, async () => {
      const clock = { at: NOW };
      let panes = '%7|1||\n';
      const { subject } = runner({ get panes() { return panes; }, clock } as never);
      expect(await subject.exited(FERRET, HANDLE)).toBeUndefined();
      clock.at = new Date(Date.parse(NOW) + ms).toISOString();
      panes = '%7|1|143|\n';
      expect(await subject.exited(FERRET, HANDLE)).toEqual({ status: 143 });
    });

  test('an /exit that is caught in that moment ends with 0 when it is known: a clean exit, never "not recorded"', async () => {
    const clock = { at: NOW };
    let panes = '%7|1||\n';
    const { subject } = runner({ get panes() { return panes; }, clock } as never);
    expect(await subject.exited(FERRET, HANDLE)).toBeUndefined();
    clock.at = '2026-11-08T10:00:01.000Z';
    panes = '%7|1|0|\n';
    expect(await subject.exited(FERRET, HANDLE)).toEqual({ status: 0 });
  });

  test('the grace starts over for a pane that was relaunched or left, and one ferret never holds another', async () => {
    const clock = { at: NOW };
    let panes = '%7|1||\n';
    const { subject } = runner({ get panes() { return panes; }, clock } as never);
    expect(await subject.exited(FERRET, HANDLE)).toBeUndefined();
    panes = '%7|0||\n'; // a live pane on the same id: the memory of the dead one goes
    expect(await subject.exited(FERRET, HANDLE)).toBeUndefined();
    clock.at = '2026-11-08T10:00:06.000Z';
    panes = '%7|1||\n'; // dead again: the clock of the grace starts now
    expect(await subject.exited(FERRET, HANDLE)).toBeUndefined();
    expect(await subject.exited('other-ferret' as FerretId, HANDLE)).toBeUndefined();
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
