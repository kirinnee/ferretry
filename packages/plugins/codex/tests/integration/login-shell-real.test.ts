/**
 * The probe's own script, run by a REAL `sh` and the user's real passwd shell in a throwaway HOME: with a login profile that
 * puts a second `fy` first in PATH it says "another", without one "same". This is the fault itself (version 4's `fy` first in
 * a login profile), not a stand-in for it.
 */
import { afterAll, describe, it } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import type { SpawnPort } from '@ferretry/kernel/contract';
import { LoginShellProbe } from '../../daemon/adapters/login-shell.ts';

const root = mkdtempSync(join(tmpdir(), 'fy-login-shell-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A spawn port over the real `sh`, in `home`, with the ferret's own fy first in PATH (so a non-login shell finds only that one). */
function realSpawn(home: string, own: string): SpawnPort {
  return {
    run: async (program: string, args: readonly string[]) => {
      const child = Bun.spawn([program, ...args], {
        env: { HOME: home, PATH: `${own}:/usr/bin:/bin`, LANG: 'C.UTF-8' },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { exitCode, signal: null, stdout, stderr };
    },
  } as unknown as SpawnPort;
}

const program = (folder: string, text: string): void => {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'fy'), `#!/bin/sh\necho ${text}\n`);
  chmodSync(join(folder, 'fy'), 0o755);
};

describe('the login-shell probe against real shells', () => {
  it('finds another fy when a login profile puts one first, and the same one when it does not', async () => {
    const own = join(root, 'own');
    program(own, 'own');
    // A distribution's /etc/profile may reset PATH for a login shell, so each home's own profile puts the ferret's fy back, the way
    // an ordinary user's setup keeps one fy; the other home puts a second one in front of it. Every profile a login shell may read.
    const profile = (home: string, path: string): void => {
      mkdirSync(home, { recursive: true });
      for (const file of ['.profile', '.bash_profile', '.zprofile', '.zlogin'])
        writeFileSync(join(home, file), `export PATH="${path}:$PATH"\n`);
    };
    const plain = join(root, 'plain');
    profile(plain, own);
    const profiled = join(root, 'profiled');
    program(join(profiled, 'v4bin'), 'decoy');
    profile(profiled, `${join(profiled, 'v4bin')}:${own}`);

    should(await new LoginShellProbe(realSpawn(plain, own)).foundAnotherFy(undefined)).be.false();
    should(await new LoginShellProbe(realSpawn(profiled, own)).foundAnotherFy(undefined)).be.true();
  });
});
