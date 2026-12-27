/**
 * `Runner.unavailable` of the tmux runner, over the HOST's own spawn port and a stand-in `tmux` that is a shell script: a computer
 * with no tmux names how to get one, a tmux older than 3.2 is named with its release, a new one is left alone and remembered, and the
 * `TmuxRunner` hands the sentence on. The real `-V` read goes through the bounded spawn, as the daemon does it.
 */
import { describe, expect, test } from 'bun:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TmuxCommandPort } from '../../../../daemon/lib/tmux/contracts.ts';
import { TmuxRunner } from '../../../../daemon/adapters/tmux/tmux-runner.ts';
import { tmuxUnavailableOn } from '../../../../daemon/adapters/tmux/tmux-unavailable.ts';
import { hostSpawn, realAfter } from '../support/host-spawn.ts';

const noServer: TmuxCommandPort = { execute: async () => ({ code: 1, stdout: '', stderr: 'no server running\n' }) };

/** A stand-in tmux that prints `label` for `-V`, in its own folder. */
async function stand(label: string): Promise<{ readonly path: string; readonly dispose: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'ferretry-tmux-unavailable-'));
  const path = join(root, 'tmux');
  await writeFile(path, `#!/bin/sh\n[ "$1" = "-V" ] && echo "${label}"\n`);
  await chmod(path, 0o755);
  return { path, dispose: async () => await rm(root, { recursive: true, force: true }) };
}

/** The kernel's lookup as a computer that has exactly these programs, `tmux` at `tmuxAt` (or nowhere). */
const kernelWith = (programs: Readonly<Record<string, string>>) => ({
  paths: { which: async (name: string): Promise<string | undefined> => programs[name] },
  spawn: hostSpawn,
  clock: { after: (delay: unknown, fn: () => void) => realAfter(Number(delay), fn) },
});

describe('the tmux runner says why no ferret can start', () => {
  test('a computer with no tmux: the sentence with the line for it (apt, dnf, Homebrew, none for Nix or nothing)', async () => {
    const said = async (programs: Record<string, string>) => await tmuxUnavailableOn(kernelWith(programs), noServer)();
    expect(await said({ 'apt-get': '/usr/bin/apt-get' })).toContain('or in a terminal: sudo apt install tmux');
    expect(await said({ dnf: '/usr/bin/dnf' })).toContain('or in a terminal: sudo dnf install tmux');
    expect(await said({ brew: '/opt/homebrew/bin/brew' })).toContain('or in a terminal: brew install tmux');
    expect(await said({})).toMatch(/Computer tools installs it\.$/u);
    expect(await said({ nix: '/nix/bin/nix', 'apt-get': '/usr/bin/apt-get' })).toMatch(
      /Computer tools installs it\.$/u,
    );
  });

  test('a tmux older than 3.2 is named with its release; a new one is left alone, and so is one that cannot be read', async () => {
    const old = await stand('tmux 3.0a');
    const fresh = await stand('tmux 3.6a');
    const silent = await stand('');
    try {
      expect(await tmuxUnavailableOn(kernelWith({ tmux: old.path }), noServer)()).toContain(
        'The tmux on this computer is 3.0a,',
      );
      const check = tmuxUnavailableOn(kernelWith({ tmux: fresh.path }), noServer);
      expect(await check()).toBeUndefined();
      // Remembered for a path whose tmux was new enough: the second ask reads nothing.
      await rm(fresh.path);
      expect(await check()).toBeUndefined();
      expect(await tmuxUnavailableOn(kernelWith({ tmux: silent.path }), noServer)()).toBeUndefined();
    } finally {
      await Promise.all([old.dispose(), fresh.dispose(), silent.dispose()]);
    }
  });

  test('the TmuxRunner hands the sentence on, and says nothing when it was given none', async () => {
    const options = {
      tmux: noServer,
      spawn: hostSpawn,
      socketPath: '/fixture/tmux.sock',
      instantOf: () => '2026-12-26T10:00:00.000Z' as never,
      now: () => '2026-12-26T10:00:00.000Z' as never,
    };
    expect(await new TmuxRunner({ ...options, unavailable: async () => 'tmux is missing.' }).unavailable()).toBe(
      'tmux is missing.',
    );
    expect(await new TmuxRunner(options).unavailable()).toBeUndefined();
  });
});
