/**
 * What a login's folder (`state/logins/credentials/<id>`) may hold, and what a harness leaves there that it may not.
 *
 * A login folder holds the sign-in and nothing else. Logins still starts the harness's own CLI with its home set to that
 * folder for three short jobs: a Codex sign-in or sign-out, a Codex renewal (`codex app-server`), and a Claude sign-in (its
 * `sign-in/` config folder). A harness writes its caches into its home whatever the job: MEASURED with codex-cli 0.170.0
 * on a fresh `CODEX_HOME` with no login, 12 seconds of `codex app-server` left 8,467 entries — a plugin clone under
 * `.tmp/plugins`, `skills/.system`, four SQLite databases with their `-wal` and `-shm`, and `installation_id`. In 4.x that
 * grew to 18,527 entries in one credentials tree and a stat loop over it stalled the daemon.
 *
 * Relocating the harness's home needs a rename between two roots, which the kernel does not offer (Logins holds the one
 * `credentials` root and `rename` is refused there), so this is the other half of the answer: **the folder is swept of the
 * harness's own cache names after the child exits and before the next one starts**, by an EXPLICIT allow-list of names and
 * never by "everything except". Anything not named here (`auth.json`, `usage.json`, `sign-in/`, `config.toml`, a name no
 * one has seen) stays, so a harness that starts writing something new costs disk, never a login.
 *
 * Pure: names in, decisions out.
 */

import type { DoctorCheck } from '@ferretry/kernel/contract';

/** The most entries a login folder may hold before the doctor says so. A real one holds two or three. */
export const CREDENTIAL_FOLDER_WARN_ENTRIES = 500;

/** The most entries the doctor looks at in one folder: a count past this says "at least", and the walk stops. */
export const CREDENTIAL_FOLDER_COUNT_CAP = 10_000;

/** The most login folders the doctor counts in one pass. */
export const CREDENTIAL_FOLDERS_MAX = 256;

/** The most cache names one sweep removes from one folder, and the longest it runs: both bound it, neither is a promise. */
export const CREDENTIAL_SWEEP_MAX_REMOVALS = 64;
export const CREDENTIAL_SWEEP_MAX_MS = 5_000;

/** The sign-in files and folders a sweep never touches, whatever else it decides (a second lock on the allow-list). */
const NEVER_SWEPT: ReadonlySet<string> = new Set([
  'auth.json',
  'usage.json',
  '.credentials.json',
  '.claude.json',
  'config.toml',
  'sign-in',
]);

/** Codex's own caches, by exact name (MEASURED at 0.170.0 for `.tmp`, `skills`, `installation_id`; the rest are its documented homes). */
const CODEX_CACHE_NAMES: ReadonlySet<string> = new Set([
  '.tmp',
  'skills',
  'installation_id',
  'plugins',
  'cache',
  'log',
  'sessions',
  'shell_snapshots',
  'memories',
  'history.jsonl',
]);

/** Claude's own caches inside its config folder (documented, not measured here). */
const CLAUDE_CACHE_NAMES: ReadonlySet<string> = new Set([
  'projects',
  'todos',
  'statsig',
  'shell-snapshots',
  'ide',
  'plugins',
  'cache',
  '.tmp',
]);

/** Codex's SQLite files: `state_5.sqlite`, `logs_2.sqlite-wal` … (MEASURED: `<word>_<version>.sqlite` and its `-wal` / `-shm`). */
const SQLITE_CACHE = /^[a-z]+_\d+\.sqlite(?:-wal|-shm)?$/u;

/** The folder inside a login folder that Claude's sign-in uses as its config directory. */
export const CLAUDE_SIGN_IN_FOLDER = 'sign-in';

/** Whether `name`, found directly in a login folder, is a cache the sweep may remove. */
export function isFolderCacheName(name: string): boolean {
  if (NEVER_SWEPT.has(name)) return false;
  return CODEX_CACHE_NAMES.has(name) || SQLITE_CACHE.test(name);
}

/** Whether `name`, found directly in a login's Claude `sign-in/` folder, is a cache the sweep may remove. */
export function isSignInCacheName(name: string): boolean {
  return !NEVER_SWEPT.has(name) && CLAUDE_CACHE_NAMES.has(name);
}

/** The cache names among `names`, in order. */
export function cacheNamesOf(names: readonly string[], inSignInFolder: boolean): readonly string[] {
  return names.filter(inSignInFolder ? isSignInCacheName : isFolderCacheName);
}

/** What the doctor knows of one login folder. */
export interface CredentialFolderCount {
  readonly id: string;
  /** Entries counted, never more than {@link CREDENTIAL_FOLDER_COUNT_CAP}. */
  readonly entries: number;
  /** The count is a floor, not the whole: it stopped at the cap or the time bound, or skipped a folder it could not open. */
  readonly capped: boolean;
  /** The cache names found directly in the folder, sorted. */
  readonly caches: readonly string[];
}

/** The login folders that hold too many entries, largest first. */
export function crowdedFolders(counts: readonly CredentialFolderCount[]): readonly CredentialFolderCount[] {
  return counts
    .filter(count => count.entries > CREDENTIAL_FOLDER_WARN_ENTRIES)
    .toSorted((left, right) => right.entries - left.entries || (left.id < right.id ? -1 : 1));
}

/** How many of a crowded folder to name in one sentence. */
const NAMED_FOLDERS = 3;

/** The one sentence a doctor row carries for the crowded folders: which, how many entries, and what to delete. */
export function crowdedFoldersFinding(crowded: readonly CredentialFolderCount[]): {
  readonly detail: string;
  readonly fix: string;
} {
  const named = crowded.slice(0, NAMED_FOLDERS);
  const where = named
    .map(count => `"${count.id}" holds ${count.capped ? 'at least ' : ''}${count.entries} entries`)
    .join('; ');
  const more = crowded.length > named.length ? `; ${crowded.length - named.length} more are as crowded` : '';
  const found = [...new Set(named.flatMap(count => count.caches))].sort();
  return {
    detail:
      `A login folder holds only its sign-in, and more than ${CREDENTIAL_FOLDER_WARN_ENTRIES} entries means a harness ` +
      `left its caches there: ${where}${more}.`,
    fix:
      found.length > 0
        ? `Delete ${found.join(', ')} inside the login's folder under state/logins/credentials/ (never auth.json); Ferretry also clears them itself after the next sign-in, sign-out or renewal.`
        : `Delete everything in the login's folder under state/logins/credentials/ except auth.json, usage.json and sign-in/; Ferretry clears the caches it knows itself after the next sign-in, sign-out or renewal.`,
  };
}

/**
 * Tells a sweep when it may run: never while a harness child Logins started for the same folder is still running, so a
 * cache the child is writing is never pulled from under it. The child that finishes last sweeps; one that finds another
 * still running leaves it to that one. A sweep also runs before a child starts, to clear what a crash left behind. A child
 * that arrives while a sweep of its folder is in flight waits for that sweep to end before it starts.
 *
 * Holds only counters and the sweeps in flight, in memory: a restart forgets them, and nothing is running then.
 */
export class ChildFolderGuard {
  readonly #running = new Map<string, number>();
  /** The sweep in flight per folder: a child that arrives meanwhile waits for it, so it never starts under a sweep. */
  readonly #sweeping = new Map<string, Promise<void>>();

  constructor(private readonly sweep: (folder: string) => Promise<void>) {}

  /** Runs `run` — one harness child in `folder` — with the sweeps around it. A sweep that fails never fails the child. */
  async around<T>(folder: string, run: () => Promise<T>): Promise<T> {
    for (let inflight = this.#sweeping.get(folder); inflight !== undefined; inflight = this.#sweeping.get(folder))
      await inflight;
    if (!this.#running.has(folder)) await this.#startSweep(folder);
    this.#running.set(folder, (this.#running.get(folder) ?? 0) + 1);
    try {
      return await run();
    } finally {
      const left = (this.#running.get(folder) ?? 1) - 1;
      if (left === 0) {
        this.#running.delete(folder);
        await this.#startSweep(folder);
      } else this.#running.set(folder, left);
    }
  }

  /** Starts the one sweep of `folder`, remembered until it ends. The caller has seen that none is in flight and no child is running. */
  #startSweep(folder: string): Promise<void> {
    const sweep = (async () => await this.sweep(folder))()
      .catch(() => {
        /* the sweep is housekeeping: what it could not remove is said by the doctor */
      })
      .finally(() => this.#sweeping.delete(folder));
    this.#sweeping.set(folder, sweep);
    return sweep;
  }
}

/**
 * The doctor row for the login folders (`logins-store`): ok while every folder holds only its sign-in, a warning naming the
 * crowded folders, their entry counts and what to delete once one holds more than {@link CREDENTIAL_FOLDER_WARN_ENTRIES}.
 * `count` is the bounded, names-only count; it is asked only when the doctor runs, never on a request.
 */
export function loginFoldersCheck(count: () => Promise<readonly CredentialFolderCount[]>): DoctorCheck {
  return {
    id: 'logins-store',
    title: 'Login folders hold only sign-ins',
    run: async () => {
      let counts: readonly CredentialFolderCount[];
      try {
        counts = await count();
      } catch {
        return {
          state: 'warn',
          detail: 'The login folders could not be listed, so their size was not checked.',
          fix: 'Check that state/logins/credentials exists and is readable by the daemon.',
        };
      }
      const crowded = crowdedFolders(counts);
      if (crowded.length === 0)
        return {
          state: 'ok',
          detail: `${counts.length} login folder(s), none past ${CREDENTIAL_FOLDER_WARN_ENTRIES} entries.`,
        };
      return { state: 'warn', ...crowdedFoldersFinding(crowded) };
    },
  };
}
