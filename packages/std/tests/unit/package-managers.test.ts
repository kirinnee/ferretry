import { describe, expect, test } from 'bun:test';
import {
  gitAdvice,
  installLine,
  nixInstallLine,
  nixUnfreeInstallLine,
  PACKAGE_MANAGER_PROGRAMS,
  PACKAGE_MANAGERS,
} from '../../src/package-managers.ts';

const only =
  (...programs: string[]) =>
  (program: string) =>
    programs.includes(program);

describe('package managers', () => {
  test('every manager is looked up by one program, once, and gives a line that names the package', () => {
    expect(new Set(PACKAGE_MANAGER_PROGRAMS).size).toBe(PACKAGE_MANAGERS.length);
    for (const manager of PACKAGE_MANAGERS) expect(manager.line('git')).toContain('git');
  });

  test('the first manager that is there wins; the system manager before Homebrew before Nix', () => {
    expect(installLine('git', only('nix', 'brew', 'apt-get'), 'linux')).toBe('sudo apt install git');
    expect(installLine('git', only('nix', 'brew'), 'linux')).toBe('brew install git');
    expect(installLine('git', only('nix'), 'linux')).toBe(
      'nix --extra-experimental-features "nix-command flakes" profile install "nixpkgs#git"',
    );
    expect(installLine('git', only(), 'linux')).toBeUndefined();
  });

  test('a Mac reads only Homebrew and Nix', () => {
    expect(installLine('git', only('apt-get', 'dnf'), 'darwin')).toBeUndefined();
    expect(installLine('git', only('nix', 'brew'), 'darwin')).toBe('brew install git');
  });

  test('git advice: the manager that is there; else the two commonest on Linux; else Apple’s tools said as what they are', () => {
    expect(gitAdvice(only('brew'), 'darwin')).toBe('Install it with `brew install git`.');
    expect(gitAdvice(only('apk'), 'linux')).toBe('Install it with `sudo apk add git`.');
    expect(gitAdvice(only(), 'linux')).toBe(
      'Install it with `sudo apt install git` (Debian, Ubuntu) or `sudo dnf install git` (Fedora).',
    );
    const mac = gitAdvice(only(), 'darwin');
    expect(mac).toContain('`xcode-select --install`');
    expect(mac).toContain('several hundred megabytes');
    expect(mac).toContain('https://brew.sh');
    expect(gitAdvice(only(), 'other')).toBe('Install git with your system’s package manager.');
  });
});

describe('nixInstallLine', () => {
  const PREFIX = 'nix --extra-experimental-features "nix-command flakes" profile install';

  test('names the two features on the command itself, so a Nix with no nix.conf runs it, in double quotes every shell reads', () => {
    expect(nixInstallLine('tmux')).toBe(`${PREFIX} "nixpkgs#tmux"`);
  });

  test('several packages are one line, each from nixpkgs, in the order given', () => {
    expect(nixInstallLine('xvfb', 'x11vnc')).toBe(`${PREFIX} "nixpkgs#xvfb" "nixpkgs#x11vnc"`);
  });

  test('an unfree package is the same line with the unfree switch and --impure, which Nix reads it with', () => {
    expect(nixUnfreeInstallLine('claude-code')).toBe(
      'NIXPKGS_ALLOW_UNFREE=1 nix --extra-experimental-features "nix-command flakes" profile install --impure "nixpkgs#claude-code"',
    );
  });

  test("is the table's own nix row", () => {
    expect(PACKAGE_MANAGERS.find(manager => manager.id === 'nix')?.line('git')).toBe(nixInstallLine('git'));
  });
});
