/**
 * The written `gh` shim, run for REAL through `/bin/sh`: it hands every argument to the pinned client untouched, a pane that puts the
 * shim folder first finds it as `gh` ahead of a host one, and a launch pins the client the daemon discovered even when the pane's
 * `PATH` holds none. The pure cases are tests/unit/gh-shim.test.ts.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installGhShim } from '../../../daemon/features/gh-shim/shim.ts';
import { bootGhShimDaemon as boot } from '../../support/gh-shim-daemon-rig.ts';
import { testClient, tmpRunFolder } from '../../unit/run-folder.ts';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0)) undo();
});
const scratch = (): string => {
  const path = mkdtempSync(join(tmpdir(), 'fy-b10-shim-'));
  cleanup.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
};
const runFolder = () => {
  const folder = tmpRunFolder();
  cleanup.push(() => folder.destroy());
  return folder;
};

describe('the gh shim file', () => {
  test('keeps argv intact through a real sh: spaces, newlines, quotes, globs, `--`, empty words', async () => {
    const folder = runFolder();
    const folders = await installGhShim(folder, testClient('fy'));
    // A stand-in `fy` that prints each argument on its own line, NUL-delimited so a newline inside one is visible.
    const bin = scratch();
    writeFileSync(join(bin, 'fy'), '#!/bin/sh\nfor a in "$@"; do printf \'%s\\0\' "$a"; done\n', { mode: 0o755 });
    const args = ['pr', 'list', '--search', 'is:open label:"a b"', 'two\nlines', "it's", '*', '--', '', '$HOME', '-x'];
    const run = Bun.spawnSync([`${folders?.shims}/gh`, ...args], { env: { PATH: `${bin}:/usr/bin:/bin` } });
    expect(run.exitCode).toBe(0);
    const seen = new TextDecoder().decode(run.stdout).split('\0');
    seen.pop();
    expect(seen).toEqual(['gh', '--', ...args]);
  });

  test('a pane that puts the shim folder first finds the shim as `gh`, ahead of a host gh', async () => {
    const folder = runFolder();
    const folders = await installGhShim(folder, testClient('fy'));
    const host = scratch();
    writeFileSync(join(host, 'gh'), '#!/bin/sh\necho host-gh\n', { mode: 0o755 });
    const found = Bun.spawnSync(['/bin/sh', '-c', 'command -v gh'], {
      env: { PATH: `${folders?.shims}:${host}:/usr/bin:/bin` },
    });
    expect(new TextDecoder().decode(found.stdout).trim()).toBe(`${folders?.shims}/gh`);
  });
});

describe('the daemon half', () => {
  test('E76: the launch pins the daemon-discovered client even when the pane PATH has no client', async () => {
    const folder = runFolder();
    const bin = scratch();
    const client = join(bin, 'fy-preview');
    writeFileSync(client, '#!/bin/sh\nprintf \'%s\\n\' "$@"\n', { mode: 0o755 });
    const { host, held } = await boot(folder, [client], 'fy-preview');
    try {
      await held.items.find(entry => entry.id === 'git-accounts-gh')?.item.parts({ folder: '/anywhere' });
      const run = Bun.spawnSync([`${folder.path}/shims/gh`, 'pr', 'list'], { env: { PATH: '/nonexistent' } });
      expect(run.exitCode).toBe(0);
      expect(new TextDecoder().decode(run.stdout)).toBe('gh\n--\npr\nlist\n');
    } finally {
      await host.stop();
    }
  });
});
