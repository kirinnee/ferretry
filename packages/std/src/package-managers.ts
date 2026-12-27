/**
 * THE PACKAGE MANAGERS Ferretry offers a line for, and the one line each gives for a program a computer lacks. THE ONE OWNER:
 * the daemon's rows ("Tools on this machine", `fy doctor`), the refusal a git-less `fy worktree fork` gives and every other
 * sentence that says how to get a program read this table; the installer (`scripts/release/install.sh`, plain `sh`, which
 * cannot import it) spells the same lines once more in `package_line`, and `package-managers.test.ts` in `scripts/release/tests`
 * runs that function against this table, manager by manager, so the two cannot drift.
 *
 * Nothing here runs a program: a line is OFFERED to a person, never executed by Ferretry.
 */

/** The same two features as program arguments, for a nix the daemon RUNS (a program and its args, so no quoting is involved): put these first, before the nix subcommand. */
export const NIX_FEATURE_ARGS: readonly string[] = ['--extra-experimental-features', 'nix-command flakes'];

/** Any other nix command a person is told to type, with the same two features named: `nixLine('profile upgrade --refresh name')`. */
export function nixLine(subcommand: string): string {
  return `nix --extra-experimental-features "nix-command flakes" ${subcommand}`;
}

/** One word of a line shown to a person: double-quoted when it holds a blank or a quote, so a shell reads the line back as the same arguments. */
export function shellWord(word: string): string {
  return /[\s"'\\$`]/u.test(word) ? `"${word.replace(/(["\\$`])/gu, '\\$1')}"` : word;
}

/**
 * THE ONE LINE THAT INSTALLS nixpkgs PACKAGES WITH NIX, for a person to run. A fresh Nix (the official installer, no `nix.conf`) has
 * `nix-command` and flakes switched off, and a bare `nix profile install` then fails with "experimental Nix feature 'nix-command' is
 * disabled"; the two features are named on the command itself, in double quotes (the line is pasted into sh, bash and zsh), so it works
 * everywhere. Every Nix line for a nixpkgs package reads THIS (the installer's `package_line` and `tool_line` spell it once more, pinned
 * by `scripts/release/tests/package-managers.test.ts`). A line for Ferretry itself (`github:kirinnee/ferretry`) is not one of them.
 */
export function nixInstallLine(...packages: readonly string[]): string {
  return nixLine(`profile install ${packages.map(each => `"nixpkgs#${each}"`).join(' ')}`);
}

/**
 * THE SAME LINE FOR AN UNFREE nixpkgs PACKAGE (Claude Code): nixpkgs refuses to evaluate it without `NIXPKGS_ALLOW_UNFREE=1`, which Nix reads only with `--impure`.
 * Only a package known to be unfree takes this form; codex, chromium, xvfb, x11vnc, liberation_ttf, git and tmux do not need it.
 */
export function nixUnfreeInstallLine(pkg: string): string {
  return `NIXPKGS_ALLOW_UNFREE=1 ${nixLine(`profile install --impure "nixpkgs#${pkg}"`)}`;
}

/** One manager: the program that proves it is there, and the line that installs a package with it. */
interface PackageManager {
  readonly id: 'apt' | 'dnf' | 'yum' | 'pacman' | 'zypper' | 'apk' | 'brew' | 'nix';
  /** The program looked up by name on the search path (apt's is `apt-get`, the installer's own). */
  readonly program: string;
  /** The one line, shown to a person to run themselves. */
  readonly line: (pkg: string) => string;
}

/**
 * In the order they are looked for: the system's own manager first, then Homebrew (a Mac's, or Linuxbrew), then Nix. A Mac has
 * none of the first six, so it reads brew, then nix.
 */
export const PACKAGE_MANAGERS: readonly PackageManager[] = [
  { id: 'apt', program: 'apt-get', line: pkg => `sudo apt install ${pkg}` },
  { id: 'dnf', program: 'dnf', line: pkg => `sudo dnf install ${pkg}` },
  { id: 'yum', program: 'yum', line: pkg => `sudo yum install ${pkg}` },
  { id: 'pacman', program: 'pacman', line: pkg => `sudo pacman -S ${pkg}` },
  { id: 'zypper', program: 'zypper', line: pkg => `sudo zypper install ${pkg}` },
  { id: 'apk', program: 'apk', line: pkg => `sudo apk add ${pkg}` },
  { id: 'brew', program: 'brew', line: pkg => `brew install ${pkg}` },
  { id: 'nix', program: 'nix', line: pkg => nixInstallLine(pkg) },
];

/** Every program the table looks for, so a probe knows what to ask. */
export const PACKAGE_MANAGER_PROGRAMS: readonly string[] = PACKAGE_MANAGERS.map(manager => manager.program);

/**
 * The line of the first manager that is there, or `undefined`. `has` answers whether a program is on the search path (it
 * runs nothing). On a Mac only Homebrew and Nix can apply.
 */
export function installLine(
  pkg: string,
  has: (program: string) => boolean,
  platform: 'linux' | 'darwin' | 'other',
): string | undefined {
  const candidates =
    platform === 'darwin'
      ? PACKAGE_MANAGERS.filter(manager => manager.id === 'brew' || manager.id === 'nix')
      : PACKAGE_MANAGERS;
  return candidates.find(manager => has(manager.program))?.line(pkg);
}

const lineOf = (id: PackageManager['id'], pkg: string): string =>
  PACKAGE_MANAGERS.find(manager => manager.id === id)?.line(pkg) ?? '';

/**
 * How to get git when nothing is known of the computer (its package manager could not be looked up): the commonest line of each
 * kind, from the table, so a sentence that cannot look still names real commands.
 */
export function gitAdviceAnywhere(): string {
  return `Install it with \`${lineOf('apt', 'git')}\` (Debian, Ubuntu), \`${lineOf('dnf', 'git')}\` (Fedora) or \`${lineOf('brew', 'git')}\` (Mac).`;
}

/**
 * How a person gets git on THIS computer, as the end of a sentence ("... Install it with `brew install git`."). The package
 * manager that is there decides. When none is known: Linux names the two commonest (Debian and Ubuntu, Fedora), a Mac names
 * Apple's Command Line Tools for what they are (several hundred megabytes) and Homebrew, anything else says to use the system's
 * package manager.
 */
export function gitAdvice(has: (program: string) => boolean, platform: 'linux' | 'darwin' | 'other'): string {
  const found = installLine('git', has, platform);
  if (found !== undefined) return `Install it with \`${found}\`.`;
  if (platform === 'darwin')
    return `Install it with \`xcode-select --install\` (Apple’s Command Line Tools, several hundred megabytes), or get Homebrew from https://brew.sh and run \`${lineOf('brew', 'git')}\`.`;
  if (platform === 'linux')
    return `Install it with \`${lineOf('apt', 'git')}\` (Debian, Ubuntu) or \`${lineOf('dnf', 'git')}\` (Fedora).`;
  return 'Install git with your system’s package manager.';
}
