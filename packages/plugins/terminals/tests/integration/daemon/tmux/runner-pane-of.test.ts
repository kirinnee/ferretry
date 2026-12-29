/**
 * `TmuxRunner.paneOf`: the live pane of a ferret's OWN session, asked by the ferret's name (every target the exact `=name`),
 * so a start replayed after a crash adopts the pane it left instead of spawning a second one. `'gone'` only on proof.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId, RunnerHandle } from '@ferretry/core-ferrets/contract';
import { TmuxRunner } from '../../../../daemon/adapters/tmux/tmux-runner.ts';

const FERRET = 'ferret-one' as FerretId;

interface Reply {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function world(reply: () => Promise<Reply> | Reply) {
  const calls: (readonly string[])[] = [];
  const runner = new TmuxRunner({
    tmux: {
      execute: async args => {
        calls.push(args);
        return await reply();
      },
    },
    spawn: {
      run: async () => {
        throw new Error('paneOf must not spawn');
      },
      runBytes: () => Promise.reject(new Error('paneOf must not spawn')),
      start: () => {
        throw new Error('paneOf must not spawn');
      },
    },
    socketPath: '/fixture/tmux.sock',
    instantOf: () => 'now' as never,
    now: () => 'now' as never,
  });
  return { runner, calls };
}

const listed = (stdout: string): Reply => ({ code: 0, stdout, stderr: '' });
const refused = (stderr: string): Reply => ({ code: 1, stdout: '', stderr });

describe('TmuxRunner.paneOf', () => {
  test('names the live pane of the ferret by its exact session name and only asks', async () => {
    const { runner, calls } = world(() => listed('%3|1\n%4|0\n'));

    expect(await runner.paneOf(FERRET)).toBe('%4' as RunnerHandle);
    expect(calls).toEqual([['list-panes', '-s', '-t', '=fy-ferret-one', '-F', '#{pane_id}|#{pane_dead}']]);
  });

  test('is gone when the session holds only dead panes, or panes it cannot recognise', async () => {
    expect(await world(() => listed('%3|1\n')).runner.paneOf(FERRET)).toBe('gone');
    expect(await world(() => listed('not-a-pane|0\n')).runner.paneOf(FERRET)).toBe('gone');
  });

  test.each([
    ["can't find session: fy-ferret-one"],
    ["can't find window: fy-ferret-one"],
    ['no current target'],
    ['no server running on /fixture/tmux.sock'],
    ['error connecting to /fixture/tmux.sock (No such file or directory)'],
  ])('is gone when tmux proves there is no session: %s', async stderr => {
    expect(await world(() => refused(stderr)).runner.paneOf(FERRET)).toBe('gone');
  });

  test('is undefined, never gone, for a refusal that proves nothing', async () => {
    expect(
      await world(() => refused('error connecting to /fixture/tmux.sock (Permission denied)')).runner.paneOf(FERRET),
    ).toBeUndefined();
    expect(await world(() => Promise.reject(new Error('timed out'))).runner.paneOf(FERRET)).toBeUndefined();
  });

  test('is undefined, asking tmux nothing, for an id that cannot name a session', async () => {
    const { runner, calls } = world(() => listed('%4|0\n'));

    expect(await runner.paneOf('Not A Lowercase Name' as FerretId)).toBeUndefined();
    expect(calls).toEqual([]);
  });
});
