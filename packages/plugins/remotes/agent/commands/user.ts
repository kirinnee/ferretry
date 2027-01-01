import { spawnSync } from 'node:child_process';
import { accessSync, constants, readFileSync } from 'node:fs';

/** Where the system keeps `id`. Named whole, so the answer is the system's and not that of a program of the same name further ahead. */
const ID_FILES = ['/usr/bin/id', '/bin/id', '/run/current-system/sw/bin/id'];

const asked = (file: string): string | undefined => {
  const { status, stdout } = spawnSync(file, ['-un'], { encoding: 'utf8', timeout: 5_000, env: { LC_ALL: 'C' } });
  return status === 0 && typeof stdout === 'string' ? stdout.trim() : undefined;
};

/**
 * THE USER EVERY COMMAND HERE RUNS AS, as the system says it: the owner signs this name. The runtime's own `userInfo()` only repeats the USER
 * variable, which can be empty or another user's. Number 0 is `root` whatever else it is called here, and a user the system has no name for is
 * told by its number.
 */
export function userHere(ask: (file: string) => string | undefined = asked, number = process.geteuid?.()): string {
  if (number === 0) return 'root';
  for (const file of ID_FILES) {
    const name = ask(file);
    if (name !== undefined && name !== '') return name;
  }
  return `number ${String(number)}`;
}

const askedFor = (file: string, args: readonly string[]): string => {
  const { status, stdout } = spawnSync(file, [...args], { encoding: 'utf8', timeout: 5_000, env: { LC_ALL: 'C' } });
  return status === 0 && typeof stdout === 'string' ? stdout : '';
};
const runs = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};
/** What the system writes down of this user's shell: its own file first, then a directory service, then the way of macOS. */
const shellEntries = (number: number): readonly (() => string | undefined)[] => {
  const ofLine = (lines: string): string | undefined =>
    lines
      .split('\n')
      .find(line => line.split(':')[2] === String(number))
      ?.split(':')
      .at(-1);
  return [
    () => ofLine(readFileSync('/etc/passwd', 'utf8')),
    () => ofLine(askedFor('/usr/bin/getent', ['passwd', String(number)])),
    () =>
      /^UserShell: (.+)$/mu.exec(askedFor('/usr/bin/dscl', ['.', '-read', `/Users/${userHere()}`, 'UserShell']))?.[1],
  ];
};

/** The login shell of the user this worker runs as, by what the system writes down and not by the SHELL variable. */
export function loginShell(entries = shellEntries(process.geteuid?.() ?? -1), may = runs): string {
  for (const entry of entries)
    try {
      const shell = entry()?.trim();
      if (shell !== undefined && shell.startsWith('/') && may(shell)) return shell;
    } catch {
      // Not written down there.
    }
  return '/bin/sh';
}
