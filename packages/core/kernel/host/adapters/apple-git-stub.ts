import { statSync } from 'node:fs';

/**
 * THE APPLE GIT STUB. On a Mac without the Command Line Tools `/usr/bin/git` is not git: it is a stub that, when RUN, opens
 * Apple's install window and exits. The daemon starts `git` by name in the background (Projects' clone and folder questions,
 * Board's watcher, Loops' rounds, Ferrets' runner, MCP's repository facts), so on such a Mac every one of those would open
 * that window again and again. The installer no longer installs git first, so the guard lives here, in the one place every
 * child is started (`bunSpawn`): such a start is refused exactly as a program that is not there is ("Executable not found"),
 * so every sentence that already says "git is not on this computer" works.
 *
 * The look is at FILES only and starts nothing, and a "no" is never remembered: it is asked again at each start, so git works
 * the moment the tools are installed, with no restart.
 */

/** What a path is, as far as a look can tell (it follows links); `undefined` when there is nothing there. Looks only, starts nothing. */
export type PathKind = 'file' | 'directory' | 'other' | undefined;

export interface AppleToolsFacts {
  /** `process.platform`. */
  readonly platform: string;
  readonly kind: (path: string) => PathKind;
}

/** The stub's own path: the first `git` on a stock Mac's search path. */
export const APPLE_GIT_STUB = '/usr/bin/git';

/** Any one of these is a developer tools install: the tools' own git, a selected developer directory, a full Xcode. */
export const DEVELOPER_TOOL_FILES: readonly string[] = [
  '/Library/Developer/CommandLineTools/usr/bin/git',
  '/var/db/xcode_select_link',
  '/Applications/Xcode.app',
];

/** The real look: one `stat` per path (counted in `scripts/validate/sync-io-allowlist.txt`), macOS only and only before a `git` start. */
export const realAppleToolsFacts: AppleToolsFacts = {
  platform: process.platform,
  kind: path => {
    try {
      const found = statSync(path);
      return found.isFile() ? 'file' : found.isDirectory() ? 'directory' : 'other';
    } catch {
      return undefined;
    }
  },
};

/**
 * Whether starting `program` would run Apple's stub with no developer tools behind it. True only on macOS, only for `git` (the bare
 * name, resolved on `searchPath` as a shell would, or the stub's own path), only when that resolves to `/usr/bin/git`, and only when none of
 * {@link DEVELOPER_TOOL_FILES} exists. A `git` from Homebrew or Nix that comes first on the path is a real git and is left alone.
 */
export function wouldRunAppleGitStub(program: string, searchPath: string | undefined, facts: AppleToolsFacts): boolean {
  if (facts.platform !== 'darwin') return false;
  if (program !== 'git' && program !== APPLE_GIT_STUB) return false;
  const resolved =
    program === APPLE_GIT_STUB
      ? program
      : (searchPath ?? '')
          .split(':')
          .filter(folder => folder.startsWith('/'))
          .map(folder => `${folder.replace(/\/+$/u, '')}/git`)
          .find(candidate => facts.kind(candidate) === 'file');
  if (resolved !== APPLE_GIT_STUB) return false;
  return !DEVELOPER_TOOL_FILES.some(file => facts.kind(file) !== undefined);
}

/** The error Bun raises for a program that is not on the search path, so every reader of it (`isProgramMissing`) treats the stub the same way. */
export function programNotFoundError(program: string): Error {
  return Object.assign(new Error(`Executable not found in $PATH: "${program}"`), {
    code: 'ENOENT',
    errno: -2,
    path: program,
  });
}
