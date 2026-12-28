/**
 * The package manager lines have ONE owner, the table in `packages/std/src/package-managers.ts`. The installer is plain `sh` and
 * cannot import it, so it spells the same lines again in `package_line`; this file runs that function, manager by manager,
 * on each system the table covers, and requires exactly the table's line. A manager added to one and not the other fails here.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PACKAGE_MANAGERS, installLine } from '../../../packages/std/src/package-managers.ts';

const SCRIPT = join(import.meta.dir, '..', 'install.sh');
const SH = Bun.which('dash') ?? '/bin/sh';
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** install.sh without its last line (`main "$@"`), so its functions can be read without running an install. */
const library = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'package-managers-'));
  dirs.push(dir);
  const lines = readFileSync(SCRIPT, 'utf8').trimEnd().split('\n');
  expect(lines.at(-1)).toBe('main "$@"');
  const file = join(dir, 'install-functions.sh');
  writeFileSync(file, `${lines.slice(0, -1).join('\n')}\n`);
  return file;
};

/** What the installer's `package_line git` prints on `os` when only `programs` are on the search path. */
const installerLine = (os: 'linux' | 'darwin', programs: readonly string[]): string => {
  const file = library();
  const bin = mkdtempSync(join(tmpdir(), 'package-managers-bin-'));
  dirs.push(bin);
  mkdirSync(bin, { recursive: true });
  for (const program of programs) {
    writeFileSync(join(bin, program), '#!/bin/sh\nexit 0\n');
    chmodSync(join(bin, program), 0o755);
  }
  const run = Bun.spawnSync([SH, '-c', `os=${os}; . "${file}"; trap - EXIT; package_line git`], {
    env: { PATH: bin },
  });
  expect(run.exitCode).toBe(0);
  return run.stdout.toString().trim();
};

describe('the installer`s package_line is held to the table the daemon reads', () => {
  for (const manager of PACKAGE_MANAGERS) {
    test(`${manager.id}: on Linux with only ${manager.program} there`, () => {
      expect(installerLine('linux', [manager.program])).toBe(manager.line('git'));
      expect(installLine('git', program => program === manager.program, 'linux')).toBe(manager.line('git'));
    });
  }

  test('on a Mac only Homebrew and Nix count, in that order', () => {
    expect(installerLine('darwin', ['brew'])).toBe('brew install git');
    expect(installerLine('darwin', ['nix'])).toBe(
      'nix --extra-experimental-features "nix-command flakes" profile install "nixpkgs#git"',
    );
    expect(installerLine('darwin', ['brew', 'nix'])).toBe('brew install git');
    // A Linux manager on a Mac is not read: the line points at Homebrew's own site.
    expect(installerLine('darwin', ['apt-get'])).toContain('https://brew.sh');
    expect(installLine('git', () => true, 'darwin')).toBe('brew install git');
  });

  test('the system manager comes before Homebrew and Nix, in the table and in the installer', () => {
    const all = PACKAGE_MANAGERS.map(manager => manager.program);
    expect(installerLine('linux', all)).toBe(installLine('git', () => true, 'linux') ?? '');
    expect(installerLine('linux', ['nix', 'brew'])).toBe('brew install git');
    expect(installLine('git', program => program === 'nix' || program === 'brew', 'linux')).toBe('brew install git');
  });

  test('with no manager at all the installer says so and the table gives nothing', () => {
    expect(installerLine('linux', [])).toBe('install git with your package manager');
    expect(installLine('git', () => false, 'linux')).toBeUndefined();
  });
});
