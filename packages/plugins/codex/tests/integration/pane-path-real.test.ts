/**
 * The `sh` that pins a ferret's PATH, run for real (no Codex): what it hands the program it execs, when it hands nothing, and
 * the links it makes. The program it execs is `printf`, which prints each word on its own line.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PANE_PATH_WORDS, panePathFolder, panePathLaunchPrefix, panePathLines } from '../../daemon/lib/pane-path.ts';

const PRINTF = Bun.which('printf') ?? '/usr/bin/printf';

describe('the PATH pin, run for real', () => {
  let root: string;
  let script: string;
  /** A real executable that is not a script: the one the links point at. */
  const real = process.execPath;
  const run = (home: string, executable: string, path: string | undefined) => {
    const words = [...panePathLaunchPrefix(home, executable), PRINTF, '%s\n', 'word'];
    const done = Bun.spawnSync(words, {
      env: path === undefined ? {} : { PATH: path },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { code: done.exitCode, lines: done.stdout.toString().split('\n').filter(Boolean) };
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'fy-pane-path-'));
    script = join(root, 'a-script');
    writeFileSync(script, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("a safe PATH becomes one -c pair: the links' folder first, then the pane's PATH, and the links point at the program", () => {
    const home = join(root, 'safe');
    mkdirSync(home);
    const pane = '/opt/own/bin:/usr/bin:/bin:/a b/c';
    const { code, lines } = run(home, real, pane);
    expect(code).toBe(0);
    expect(lines).toEqual(['word', '-c', `shell_environment_policy.set.PATH='${panePathFolder(home)}:${pane}'`]);
    for (const name of ['apply_patch', 'applypatch', 'codex-linux-sandbox']) {
      expect(readlinkSync(join(panePathFolder(home), name))).toBe(real);
    }
  });

  test('the links are made anew at every launch, pointing at the program started now', () => {
    const home = join(root, 'again');
    mkdirSync(home);
    run(home, real, '/usr/bin:/bin');
    const other = join(root, 'other-binary');
    writeFileSync(other, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0]), { mode: 0o755 });
    run(home, other, '/usr/bin:/bin');
    expect(readlinkSync(join(panePathFolder(home), 'apply_patch'))).toBe(other);
  });

  for (const [name, path] of [
    ['an empty PATH', ''],
    ['a PATH with a quote', "/usr/bin:/it's/bin"],
    ['a PATH with a backslash', '/usr/bin:/a\\b'],
    ['a PATH with a line break', '/usr/bin:/a\nb'],
  ] as const)
    test(`${name} pins nothing: the program runs with its own words only`, () => {
      const home = join(root, `refused-${name.replaceAll(' ', '-')}`);
      mkdirSync(home);
      const { code, lines } = run(home, real, path);
      expect(code).toBe(0);
      expect(lines).toEqual(['word']);
    });

  test('a program that is a script (a wrapper) gets no links and pins nothing', () => {
    const home = join(root, 'script');
    mkdirSync(home);
    const { lines } = run(home, script, '/usr/bin:/bin');
    expect(lines).toEqual(['word']);
    expect(existsSync(panePathFolder(home))).toBe(false);
  });

  test('a folder that cannot be made pins nothing', () => {
    const blocked = join(root, 'blocked');
    writeFileSync(blocked, 'a file where the home should be');
    const { lines } = run(blocked, real, '/usr/bin:/bin');
    expect(lines).toEqual(['word']);
    expect(lstatSync(blocked).isFile()).toBe(true);
  });

  test('the protocol pane lines leave the same value in fy_pp, and the same words come out of it', () => {
    const home = join(root, 'protocol');
    mkdirSync(home);
    const lines = panePathLines(`'${panePathFolder(home)}'`, `'${real}'`);
    const done = Bun.spawnSync(['sh', '-c', [...lines, `${PRINTF} '%s\\n' x ${PANE_PATH_WORDS} y`].join('\n')], {
      env: { PATH: '/usr/bin:/bin' },
      stdout: 'pipe',
    });
    expect(done.stdout.toString().split('\n').filter(Boolean)).toEqual([
      'x',
      '-c',
      `shell_environment_policy.set.PATH='${panePathFolder(home)}:/usr/bin:/bin'`,
      'y',
    ]);
  });
});
