/**
 * `TmuxRunner.exited` on a REAL tmux: how a ferret's program ended is read from the pane tmux kept (`remain-on-exit`).
 *
 * Why this file exists: on Ubuntu's own tmux 3.4 a pane is `pane_dead=1` with NO status and NO signal until ANY later
 * child of that tmux server ends (seen up to 107 s on a lone ferret); only then are the codes filled in. A runner that took
 * the empty answer as final wrote "how it ended was not recorded" for a ferret that was killed by TERM, which looks exactly
 * like an owner's /exit. The runner now starts one small child on its own server (`run-shell true`) and reads again.
 *
 * The rows hold on any tmux: on one that fills the codes in by itself they pass without the child being needed. Each one
 * names the tmux it ran on in its title.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FerretId, RunnerHandle } from '@ferretry/core-ferrets/contract';
import { TmuxRunner, ferretTmuxSession } from '../../../../daemon/adapters/tmux/tmux-runner.ts';
import { remainOnExitArguments } from '../../../../daemon/lib/tmux/commands.ts';
import { BunTmuxProcess, hostSpawn } from '../support/host-spawn.ts';
import { waitFor, waitForValue } from '../support/wait-for.ts';

/** `FY_TEST_TMUX` names the tmux to run on (the rows are run on Ubuntu's own 3.4 and on the nix 3.7b); default: the first on PATH. */
const TMUX = process.env.FY_TEST_TMUX ?? Bun.which('tmux');
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A real tmux server of its own (own socket), nothing else running on it. */
async function server() {
  if (TMUX === null) throw new Error('tmux is required for this test and was not found');
  const root = await mkdtemp(join(tmpdir(), 'fy-exited-'));
  const socket = join(root, 's');
  const tmux = new BunTmuxProcess(TMUX, socket);
  cleanups.push(async () => {
    await tmux.execute(['kill-server']);
    await rm(root, { recursive: true, force: true });
  });
  const runner = new TmuxRunner({
    tmux,
    spawn: hostSpawn,
    socketPath: socket,
    instantOf: () => 'then' as never,
    now: () => 'now' as never,
    sleep: async ms => await Bun.sleep(ms),
  });
  const version = Bun.spawnSync([TMUX, '-V']).stdout.toString().trim();
  /** One ferret's pane: the program IS the pane's process (`exec`), and the pane is kept when it ends. */
  const ferretPane = async (ferret: FerretId, program: string) => {
    const session = ferretTmuxSession(ferret);
    const created = await tmux.execute([
      'new-session',
      '-d',
      '-P',
      '-F',
      '#{pane_id}|#{pane_pid}',
      '-s',
      session,
      `exec '${process.execPath}' -e '${program}'`,
    ]);
    expect(created.code, `new-session: ${created.stderr}`).toBe(0);
    const [handle = '', pid = ''] = created.stdout.trim().split('|');
    // The machine's tmux.conf may keep an empty server alive (`exit-empty off`); the rows need it to go when its last session does.
    const empty = await tmux.execute(['set-option', '-s', 'exit-empty', 'on']);
    expect(empty.code, `exit-empty: ${empty.stderr}`).toBe(0);
    const kept = await tmux.execute([...remainOnExitArguments(session)]);
    expect(kept.code, `remain-on-exit: ${kept.stderr}`).toBe(0);
    return { handle: handle as RunnerHandle, pid: Number(pid), session };
  };
  const dead = async (session: string) => {
    const read = async () =>
      await tmux.execute(['list-panes', '-s', '-t', `=${session}`, '-F', '#{pane_id} dead=#{pane_dead}']);
    await waitFor(async () => (await read()).stdout.includes('dead=1'), `the pane of ${session} to be dead`, {
      within: 8_000,
    }).catch(async (error: unknown) => {
      const last = await read();
      throw new Error(
        `${String(error)}; list-panes said code ${last.code}: ${last.stdout.trim()} ${last.stderr.trim()}`,
      );
    });
  };
  /**
   * Ends a ferret's session AND waits for the server to be gone. These rows start a pane per round on the same socket, and a session
   * killed last leaves the server empty and exiting: a `new-session` sent while it is still going is answered "server exited
   * unexpectedly" (seen on GitHub, tmux 3.7b, a later round of the KILL row; plain tmux: 106 of 300). The server leaves its socket file
   * behind, so "gone" is read from the server itself: `list-sessions` fails once nobody answers.
   */
  const closeSession = async (session: string) => {
    await tmux.execute(['kill-session', '-t', `=${session}`]);
    await waitFor(
      async () => (await tmux.execute(['list-sessions'])).code !== 0,
      `the tmux server of ${session} to be gone`,
      {
        within: 8_000,
      },
    );
  };
  return { tmux, runner, version, ferretPane, dead, closeSession };
}

/** Dominik's rule: ten times each, never once. */
const TIMES = 10;
const WORKING = 'setInterval(() => {}, 1000)';
const A = 'mw7bp88g-aaaaaaaa' as FerretId;
const B = 'mw7bp88g-bbbbbbbb' as FerretId;

describe('TmuxRunner.exited on a real tmux', () => {
  test(`TERM while it works, ${TIMES} times on a lone ferret with no other child: always read as TERM (143 or signal 15)`, async () => {
    const { runner, ferretPane, dead, version, closeSession } = await server();
    console.log(`tmux under test: ${version}`);
    for (let round = 0; round < TIMES; round++) {
      const pane = await ferretPane(A, WORKING);
      process.kill(pane.pid, 'SIGTERM');
      await dead(pane.session);
      const exit = await runner.exited(A, pane.handle);
      expect(exit?.status === 143 || exit?.signal === 15, `${version} round ${round}: ${JSON.stringify(exit)}`).toBe(
        true,
      );
      await closeSession(pane.session);
    }
  }, 120_000);

  test(`KILL while it works, ${TIMES} times: always signal 9`, async () => {
    const { runner, ferretPane, dead, version, closeSession } = await server();
    for (let round = 0; round < TIMES; round++) {
      const pane = await ferretPane(A, WORKING);
      process.kill(pane.pid, 'SIGKILL');
      await dead(pane.session);
      expect(await runner.exited(A, pane.handle), `${version} round ${round}`).toEqual({ signal: 9 });
      await closeSession(pane.session);
    }
  }, 120_000);

  test(`the program ends by itself with 0 (an /exit), ${TIMES} times: always status 0, so the ferret stays stopped`, async () => {
    const { runner, ferretPane, dead, version, closeSession } = await server();
    for (let round = 0; round < TIMES; round++) {
      const pane = await ferretPane(A, 'setTimeout(() => process.exit(0), 300)');
      await dead(pane.session);
      expect(await runner.exited(A, pane.handle), `${version} round ${round}`).toEqual({ status: 0 });
      await closeSession(pane.session);
    }
  }, 120_000);

  test('two ends at once on one server: both are read, with their own code', async () => {
    const { runner, ferretPane, dead, version } = await server();
    const first = await ferretPane(A, WORKING);
    const second = await ferretPane(B, WORKING);
    process.kill(first.pid, 'SIGKILL');
    process.kill(second.pid, 'SIGKILL');
    await dead(first.session);
    await dead(second.session);
    const [one, two] = await Promise.all([runner.exited(A, first.handle), runner.exited(B, second.handle)]);
    expect([one, two], version).toEqual([{ signal: 9 }, { signal: 9 }]);
  }, 30_000);

  test('the pane is closed while it is waited for: nothing is proven and nothing hangs', async () => {
    const { runner, tmux, ferretPane, dead, version } = await server();
    const pane = await ferretPane(A, WORKING);
    process.kill(pane.pid, 'SIGKILL');
    await dead(pane.session);
    const asking = runner.exited(A, pane.handle);
    await tmux.execute(['kill-session', '-t', `=${pane.session}`]);
    const exit = await asking;
    // Either the code was read before the session went (a signal) or the session was gone: never "not recorded".
    expect(exit === undefined || exit.signal === 9, `${version}: ${JSON.stringify(exit)}`).toBe(true);
  }, 30_000);

  test('the small child touches no pane and no ferret: the pane list and the screens are as before', async () => {
    const { runner, tmux, ferretPane, dead } = await server();
    const pane = await ferretPane(A, WORKING);
    const before = (await tmux.execute(['list-panes', '-a', '-F', '#{session_name}|#{pane_id}|#{pane_pid}'])).stdout;
    process.kill(pane.pid, 'SIGKILL');
    await dead(pane.session);
    await runner.exited(A, pane.handle);
    const after = await waitForValue(
      async () => (await tmux.execute(['list-panes', '-a', '-F', '#{session_name}|#{pane_id}|#{pane_pid}'])).stdout,
      'the pane list',
    );
    expect(after).toBe(before);
  }, 30_000);
});

describe('TmuxRunner.paneOf on a real tmux: whether a new program ENDED at its start', () => {
  test('a program that lives is its pane; one that ended (pane kept) and a session that is gone are both gone', async () => {
    const { runner, ferretPane, dead, closeSession } = await server();
    const pane = await ferretPane(A, WORKING);
    await Bun.sleep(500);
    expect(await runner.paneOf(A)).toBe(pane.handle);

    process.kill(pane.pid, 'SIGTERM');
    await dead(pane.session);
    expect(await runner.paneOf(A)).toBe('gone');

    await closeSession(pane.session);
    expect(await runner.paneOf(A)).toBe('gone');
  }, 60_000);
});
