import { describe, expect, test } from 'bun:test';
import { gitAdvice, installLine, PACKAGE_MANAGER_PROGRAMS, PACKAGE_MANAGERS } from '../../src/package-managers.ts';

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
    expect(installLine('git', only('nix'), 'linux')).toBe('nix profile install nixpkgs#git');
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
