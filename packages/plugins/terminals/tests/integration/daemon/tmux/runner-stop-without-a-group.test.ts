import { afterEach, describe, expect, it } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fenced, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { ChildEnvironment } from '@ferretry/core-vault/contract';
import { bunSpawn } from '@ferretry/kernel/host';
import { paneProcessHost } from '../../../../daemon/adapters/tmux/pane-process-host.ts';
import { TmuxRunner } from '../../../../daemon/adapters/tmux/tmux-runner.ts';
import { waitFor } from '../support/wait-for.ts';

/**
 * A FERRET WITHOUT A GROUP OF ITS OWN (limits off, or no systemd), ON A REAL TMUX: its Stop ends an agent and a helper that ignore every
 * signal they may ignore, and touches nothing of the ferret beside it. Before 2026-12-28 nothing below such a pane was ever named, and
 * the Stop said it was done over a living agent. `apart` false: tmux is given no way to a user manager, so both ferrets stand in the
 * ONE group of the terminal server; true: as the host has it (tmux with systemd gives each pane a group).
 */
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const alive = async (pid: number): Promise<boolean> => {
  if (process.platform !== 'linux') {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  }
  const stat = await readFile(`/proc/${String(pid)}/stat`, 'utf8').catch(() => '');
  return stat !== '' && !/\) [ZX] /u.test(stat);
};

async function world(apart: boolean, own = false, browser = false) {
  const root = await mkdtemp(join(tmpdir(), 'fy-nogroup-'));
  const environment: Record<string, string> = {
    PATH: process.env['PATH'] ?? '/usr/bin:/bin',
    HOME: root,
    TERM: 'xterm',
  };
  if (apart)
    for (const name of ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'])
      if (process.env[name] !== undefined) environment[name] = process.env[name];
  const socket = join(root, 's');
  const tmux = {
    execute: async (args: readonly string[]) => {
      const child = Bun.spawn(['tmux', '-S', socket, '-f', '/dev/null', ...args], {
        env: environment,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { code, stdout, stderr };
    },
  };
  const handle = Object.freeze({ names: [] }) as unknown as ChildEnvironment;
  const spawn = bunSpawn(environment, () => ({
    open: env => (env === handle ? environment : undefined),
    searchPathOf: () => undefined,
  }));
  const pids: number[] = [];
  cleanups.push(async () => {
    for (const pid of pids) if (await alive(pid)) process.kill(pid, 'SIGKILL');
    await tmux.execute(['kill-server']);
    await rm(root, { recursive: true, force: true });
  });
  const said: string[] = [];
  const runner = new TmuxRunner({
    log: { warn: (text: string) => void said.push(text) } as never,
    tmux,
    spawn,
    socketPath: socket,
    instantOf: () => 'then' as never,
    now: () => 'now' as never,
    processes: paneProcessHost(spawn),
    sleep: async ms => await Bun.sleep(ms),
    politeGraceMs: 300,
    treeEnd: { stepMs: 1_000, pollMs: 25 },
  });
  const script = join(root, 'agent.sh');
  await writeFile(
    script,
    [
      '#!/bin/sh',
      'trap "" HUP INT TERM',
      // tmux lets the pane begin after about a second even when its group is not there yet: a helper born before it stays in the old one. So the
      // agent waits for the group (10 s, for a tmux that makes none) where the row compares the two.
      ...(browser
        ? [
            'n=0; until grep -q /tmux-spawn- "/proc/$$/cgroup" || [ "$n" -ge 100 ]; do sleep 0.1; n=$((n + 1)); done',
          ]
        : []),
      `sh -c 'trap "" HUP INT TERM; echo $$ > "${root}/helper-$1"; while :; do sleep 0.2; done' sh "$1" &`,
      // A program that puts itself in a group of its own, as a server started for the person might.
      ...(own
        ? [
            `systemd-run --user --scope --quiet sh -c 'trap "" HUP INT TERM; echo $$ > "${root}/server-$1"; while :; do sleep 0.2; done' sh "$1" &`,
          ]
        : []),
      // As Chrome does it: a helper first, then the main program takes a desktop's group and leaves the helper where it was.
      ...(browser
        ? [
            `[ -e "${root}/browser" ] || sh -c 'trap "" HUP INT TERM; sleep 300 & echo $! > "${root}/browser-helper"; echo $$ > "${root}/browser"; exec systemd-run --user --scope --quiet --unit="app-fytest-$$.scope" sleep 300' &`,
          ]
        : []),
      `echo $$ > "${root}/agent-$1"`,
      'while :; do sleep 0.2; done',
    ].join('\n'),
  );
  await chmod(script, 0o755);
  const launch = async (name: string) => {
    for (const file of ['agent', 'helper', 'server']) await rm(join(root, `${file}-${name}`), { force: true });
    const started = await runner.start({
      ferret: ferretId(name),
      command: ['sh', script, name],
      cwd: fenced(root),
      env: handle,
    });
    if (!started.ok) throw new Error(`the pane did not start: ${JSON.stringify(started.error)}`);
    const read = async (file: string) => Number((await readFile(join(root, file), 'utf8').catch(() => '')).trim());
    await waitFor(
      async () => (await read(`agent-${name}`)) > 0 && (await read(`helper-${name}`)) > 0,
      'the agent and its helper',
    );
    if (own) await waitFor(async () => (await read(`server-${name}`)) > 0, 'the server in its own group');
    const pidsOf = [
      await read(`agent-${name}`),
      await read(`helper-${name}`),
      ...(own ? [await read(`server-${name}`)] : []),
    ];
    pids.push(...pidsOf);
    return { handle: started.value.handle, own: pidsOf };
  };
  const browserOf = async () => {
    const read = async (file: string) => Number((await readFile(join(root, file), 'utf8').catch(() => '')).trim());
    await waitFor(
      async () => (await groupOf(await read('browser'))).includes('app-fytest-'),
      'the browser in its own group',
    );
    const both = [await read('browser'), await read('browser-helper')];
    pids.push(...both);
    return both;
  };
  return { launch, runner, said, browserOf, tmux };
}
const groupOf = async (pid: number) => await readFile(`/proc/${String(pid)}/cgroup`, 'utf8').catch(() => 'no procfs');
const living = async (pids: readonly number[]) => (await Promise.all(pids.map(alive))).filter(Boolean).length;

/** Whether this host has a user manager to ask for a group. */
const manager = Bun.spawnSync(['sh', '-c', 'systemd-run --user --scope --quiet true']).exitCode === 0;

describe('TmuxRunner stop of a ferret without a group of its own', () => {
  it.skipIf(!manager)(
    'should leave the browser a person got from the ferret, with its helper, through a stop, a new start and a stop',
    async () => {
      const { launch, runner, said, browserOf } = await world(true, false, true);
      const first = await launch('abcd');
      const browser = await browserOf();
      expect(await groupOf(browser[1] ?? 0)).toBe(await groupOf(first.own[0] ?? 0));

      await runner.stop(first.handle, 'now', ferretId('abcd'));
      expect([await living(first.own), await living(browser)]).toEqual([0, 2]);

      const second = await launch('abcd');
      await runner.stop(second.handle, 'polite', ferretId('abcd'));
      expect([await living(second.own), await living(browser)]).toEqual([0, 2]);
      expect(said).toHaveLength(1);
      expect(said[0]).toContain(`pid ${String(browser[0])} looks like a browser of your own`);
    },
    60_000,
  );

  it.skipIf(!manager)(
    'should end a program that had put itself in a group of its own',
    async () => {
      const { launch, runner } = await world(true, true);
      const ferret = await launch('abcc');
      expect(ferret.own).toHaveLength(3);
      expect(await groupOf(ferret.own[2] ?? 0)).not.toBe(await groupOf(ferret.own[0] ?? 0));

      await runner.stop(ferret.handle, 'now', ferretId('abcc'));

      expect(await living(ferret.own)).toBe(0);
    },
    30_000,
  );

  // Real tmux answers "can't find window", not "can't find session", for a session that is gone while another one runs.
  for (const how of ['now', 'polite'] as const)
    it(`should say it is stopped (${how}) when its window is gone already and another ferret is open`, async () => {
      const { launch, runner } = await world(false);
      const gone = await launch('abca');
      const beside = await launch('abcb');
      await runner.stop(gone.handle, 'now', ferretId('abca'));

      await runner.stop(gone.handle, how, ferretId('abca'));
      expect(await runner.paneOf(ferretId('abca'))).toBe('gone');

      expect([await living(gone.own), await living(beside.own)]).toEqual([0, 2]);
    }, 30_000);

  it('should end its agent and its helper when the window ends by itself during a polite stop and another ferret is open', async () => {
    const { launch, runner, tmux } = await world(false);
    const leaving = await launch('abca');
    const beside = await launch('abcb');
    const ask = tmux.execute;
    tmux.execute = async args => {
      const answered = await ask(args);
      if (args[0] === 'send-keys') await ask(['kill-session', '-t', '=fy-abca']);
      return answered;
    };

    await runner.stop(leaving.handle, 'polite', ferretId('abca'));

    expect([await living(leaving.own), await living(beside.own)]).toEqual([0, 2]);
  }, 30_000);

  for (const apart of [false, true])
    for (const how of ['now', 'polite'] as const)
      it(`should end the agent and its helper (${how}), and leave the ferret beside it alone, ${apart ? 'as this host groups panes' : 'both in one group'}`, async () => {
        // Arrange
        const { launch, runner } = await world(apart);
        const first = await launch('abca');
        const second = await launch('abcb');
        if (!apart) expect(await groupOf(first.own[0] ?? 0)).toBe(await groupOf(second.own[0] ?? 0));

        // Act
        await runner.stop(first.handle, how, ferretId('abca'));

        // Assert: gone by the time the stop answers.
        expect(await living(first.own)).toBe(0);
        expect(await living(second.own)).toBe(2);
      }, 30_000);
});
