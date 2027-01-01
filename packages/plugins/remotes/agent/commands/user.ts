import { spawnSync } from 'node:child_process';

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
