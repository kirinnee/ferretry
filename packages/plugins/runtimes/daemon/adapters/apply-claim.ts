/**
 * An exclusive claim over the fleet folder, held across separate invocations, over the kernel's `fleet` root.
 *
 * Two applies that overlap capture each other's writes as "the state before", so their rollbacks undo one another and
 * neither report is true. An in-memory queue orders the applies made through one object; the claim orders this daemon
 * against anything else that applies (a second daemon on the same state home), so it lives in the folder it protects.
 *
 * **A claim is a small directory, and it is published whole.** It is built under a private name (a directory holding
 * one file named after an unguessable token) and moved onto the lock's name with `rename`, which the root refuses when
 * anything is already at the name: an existing claim is never replaced, and a claim is never seen half-written.
 *
 * **Release never moves the lock's name.** It removes THIS holder's own token file, whose name only this holder can
 * know, and then the folder it emptied. A holder that was superseded (a person cleared its claim, as the refusal
 * invites, and a successor took the name) finds no token file of its own and touches nothing, so a lock name that a
 * successor holds is never free, not for one step: today's release protocol, which rejected "aside, then judge" because
 * it frees the name under a live successor and a third contender takes it. The folder is removed only if it is empty and
 * still the very folder this holder published (identity), and what is left in it is never removed. The last step is ONE
 * `rmdir` (`onlyIfEmpty`): a folder that holds anything, a successor's claim included, is refused, never emptied.
 *
 * **A claim whose holder is provably gone is taken over, and only that.** Every claim names the RUN that made it: one id
 * minted when this process started. Only ONE daemon process serves a state home (the home lock is an operating-system
 * lock, released with the process), so a claim made by a run that is not this one was made by a process that has ended;
 * a claim made by this run is a live holder in this process and is always respected. The claim's own time is never compared and no process table is
 * read, so a clock set back, a recycled process id or an unreadable `/proc` cannot make a live claim look dead (the
 * grace below is the one place the clock is read, and only to delay: a clock set back delays a takeover, a jump forward
 * shortens the grace, neither takes a live claim, because the run id decides). A claim
 * written before runs were recorded names none and counts as a dead run's too, for the same reason.
 *
 * **The home lock is released a moment before the old process exits** (a job it gave up on may still be running while it
 * flushes its log), so a new daemon may boot while the old one is still finishing a write. A takeover therefore waits
 * until this process has run for `graceMs` (30 s, far past that exit), so it never reaches a claim whose process is
 * merely finishing.
 *
 * The takeover removes exactly the dead run's own token file (a name no live claim can have, so a successor that already
 * took the name is never touched, and a token file that is no longer there means somebody else took it over first) and
 * then the folder it emptied with one `rmdir` that refuses a folder holding anything; the lock's name is never moved. The originals the dead apply moved aside (`.fy-fleet-backup-*`) are NEVER touched: each is the only copy of what
 * it replaced, and the journal that knew what each one replaced was in that process's memory. The next apply publishes
 * the fleet again from the configuration files (it is the same desired state), so the interrupted work is finished
 * forwards, never half-undone; the originals stay, are named in the one line said when the claim is taken over, and a
 * person removes them when they have looked. WHAT THE ORIGINALS ARE: a kill while a file was moved aside leaves the next
 * apply writing that file again from the configuration files, so a key a person added by hand to a generated file (the
 * harness's `settings.json`) is in the original and not in the new file until they put it back. `ids.json` is not in the
 * configuration files at all: the runtime-ids reader refuses to plan while it is missing and an original sits beside it
 * (`account-model-files.ts`), because a plan made without it would give every runtime a new id and an empty home.
 *
 * An EMPTY directory at the lock name is what a release leaves when its process dies between removing the token file and
 * the folder. It is taken over the same way (removed only while still empty and still the same folder), unless a release
 * in this very process is between those two steps. A folder holding anything else, or a claim that cannot be read, is
 * never taken over and is reported as a claim that cannot be read.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FleetDisk } from './fleet-disk.ts';
import { isOriginalsName } from './mutation-journal.ts';
import type { ApplyLock } from './ports.ts';

/** The lock's name beside the manifest. */
const LOCK_NAME = '.fy-fleet-apply.lock';
/** The token file inside a claim, named after the token only its holder knows. */
const CLAIM_PREFIX = 'claim-';
/** A claim being built, before it is published under the lock's name. */
const STAGED_CLAIM_PREFIX = '.fy-fleet-apply.';
/** The most entries the refusal looks through for originals an interrupted apply left moved aside. */
const MAX_LEFTOVER_SCAN = 5000;

/** The most dead claims one acquire takes over: a claim that keeps coming back is not residue, and is then reported. */
const MAX_TAKEOVERS = 5;
/** How long after this process started a takeover may begin: past the exit of a daemon that gave up its home lock. */
const DEFAULT_GRACE_MS = 30 * 1000;
const DEFAULT_WAIT_MS = 60 * 1000;
const DEFAULT_POLL_MS = 25;
const MAX_CLAIM_BYTES = 4096;

/** Lock paths a release in THIS process is in the middle of, with how many: an empty folder there is not residue yet. */
const RELEASING = new Map<string, number>();

/** This process's run: minted once at start; a claim that names another run was made by a process that has ended. */
const PROCESS_RUN = randomUUID();

const ClaimSchema = z.strictObject({
  /** Unguessable per-claim value, so a holder can prove a lock is still the one it took. */
  token: z.string().min(1),
  /** Epoch milliseconds the claim was made. */
  at: z.number().int().nonnegative(),
  /** The run (process) that made the claim; absent on a claim written before runs were recorded. */
  run: z.string().min(1).optional(),
});
type Claim = z.output<typeof ClaimSchema>;

type ClaimState =
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'held'; readonly claim: Claim };

const isoOf = (ms: number): string => new Date(ms).toISOString();

/** What a claim waits with: the kernel's clock (a plugin has no timer of its own) and how long it waits. */
export interface ApplyClaimOptions {
  /** Milliseconds since the epoch, from the kernel's clock. */
  readonly now: () => number;
  /** Resolves after `ms` milliseconds of the kernel's clock. */
  readonly sleep: (ms: number) => Promise<void>;
  readonly waitMs?: number;
  readonly pollMs?: number;
  /** This process's run id; tests give a second one to stand for a process that was killed. Defaults to the process's own. */
  readonly run?: string;
  /** When this process started, on the same clock as `now`; a takeover waits `graceMs` after it. Defaults to now. */
  readonly startedMs?: number;
  /** How long after `startedMs` a takeover may begin (default 30 s). */
  readonly graceMs?: number;
  /** Told once when a dead run's claim was taken over, with the originals it left (the one line a person reads). */
  readonly reaped?: (sentence: string) => void;
}

/** The claim for the fleet whose manifest is at `manifestPath`: it sits in the manifest's folder. */
export function applyClaimFor(disk: FleetDisk, manifestPath: string, options: ApplyClaimOptions): ApplyLock {
  const folder = manifestPath.slice(0, manifestPath.lastIndexOf('/'));
  return new FleetApplyClaim(disk, `${folder}/${LOCK_NAME}`, folder, options);
}

class FleetApplyClaim implements ApplyLock {
  readonly #waitMs: number;
  readonly #pollMs: number;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #run: string;
  readonly #startedMs: number;
  readonly #graceMs: number;
  readonly #reaped: ((sentence: string) => void) | undefined;
  /** The folder each claim this object published was moved onto the lock's name as, by its token. */
  readonly #published = new Map<string, string | undefined>();

  constructor(
    private readonly disk: FleetDisk,
    readonly path: string,
    private readonly folder: string,
    options: ApplyClaimOptions,
  ) {
    this.#waitMs = options.waitMs ?? DEFAULT_WAIT_MS;
    this.#pollMs = options.pollMs ?? DEFAULT_POLL_MS;
    this.#now = options.now;
    this.#sleep = options.sleep;
    this.#run = options.run ?? PROCESS_RUN;
    this.#startedMs = options.startedMs ?? options.now();
    this.#graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
    this.#reaped = options.reaped;
  }

  async acquire(): Promise<string> {
    const deadline = this.#now() + this.#waitMs;
    let takeovers = 0;
    for (;;) {
      const token = randomUUID();
      if (await this.#claim(token)) return token;
      // A claim of a run that has ended is taken over at once and the claim is tried again, without waiting.
      if (takeovers < MAX_TAKEOVERS && (await this.#takeOverDead())) {
        takeovers += 1;
        continue;
      }
      if (this.#now() >= deadline) throw new Error(await this.#refusal());
      await this.#sleep(this.#pollMs);
    }
  }

  #tokenFile(directory: string, token: string): string {
    return `${directory}/${CLAIM_PREFIX}${token}.json`;
  }

  /** One attempt: build the claim whole under a private name, then move it onto the lock's name. */
  async #claim(token: string): Promise<boolean> {
    await this.disk.makeFolder(this.folder, 0o700);
    // Something is at the name already: held (or residue), whatever it is. Looked at first so a plain refusal of the
    // move below is only ever the race of two claimers, never a reason to build a claim for nothing.
    if ((await this.disk.lstat(this.path)) !== undefined) return false;
    const staged = `${this.folder}/${STAGED_CLAIM_PREFIX}${randomUUID()}`;
    const claim: Claim = { token, at: this.#now(), run: this.#run };
    await this.disk.makeFolder(staged, 0o700);
    try {
      await this.disk.create(
        this.#tokenFile(staged, token),
        new TextEncoder().encode(`${JSON.stringify(claim)}\n`),
        0o600,
      );
      // The folder as built: a rename keeps it, so the release can tell the folder it published from any other.
      const identity = await this.disk.identity(staged);
      try {
        await this.disk.rename(staged, this.path);
        this.#published.set(token, identity);
        return true;
      } catch (error) {
        // The root refuses a name that is taken; anything else about the move is the same refusal (no copy fallback).
        if ((await this.disk.lstat(this.path)) !== undefined) return false;
        throw error;
      }
    } finally {
      await this.disk.remove(staged).catch(() => undefined);
    }
  }

  /**
   * Takes over the claim at the lock's name when it was made by a run that has ended; answers whether it did. A claim of
   * this run, one that cannot be read, an empty folder and anything else is left exactly as it is.
   */
  async #takeOverDead(): Promise<boolean> {
    try {
      if (this.#now() - this.#startedMs < this.#graceMs) return false;
      const state = await this.#read(this.path);
      if (state.kind === 'unreadable') return await this.#takeOverEmptied();
      if (state.kind !== 'held' || state.claim.run === this.#run) return false;
      // Only the dead claim's own token file: no live claim can have this name, so a successor is never reached. Gone
      // already means another taker has it: this one did nothing, so it says nothing.
      const tokenFile = this.#tokenFile(this.path, state.claim.token);
      if ((await this.disk.lstat(tokenFile)) === undefined) return false;
      await this.disk.remove(tokenFile);
      // One rmdir that refuses a folder holding anything: a successor's claim that arrived in between is never removed.
      await this.disk.remove(this.path, { onlyIfEmpty: true }).catch(() => undefined);
      const left = await this.#leftovers();
      this.#reaped?.(
        `took over the fleet apply claim at ${this.path}, made at ${isoOf(state.claim.at)} by a process that has ended; its apply was interrupted${left === '' ? '' : left}. The next apply publishes the fleet again from its configuration files`,
      );
      return true;
    } catch {
      return false;
    }
  }

  /** The folder a killed release emptied: removed only while it is still empty, still the same folder, and no release here is mid-way. */
  async #takeOverEmptied(): Promise<boolean> {
    if (RELEASING.has(this.path)) return false;
    // A link or anything but a real folder at the name is a malformed lock: left exactly as it is.
    if ((await this.disk.lstat(this.path))?.kind !== 'directory') return false;
    const identity = await this.disk.identity(this.path);
    if (identity === undefined || (await this.disk.entries(this.path)).length !== 0) return false;
    if (RELEASING.has(this.path) || (await this.disk.identity(this.path)) !== identity) return false;
    await this.disk.remove(this.path, { onlyIfEmpty: true });
    this.#reaped?.(
      `took over an empty fleet apply claim folder at ${this.path}, left by a release in a process that has ended; nothing was inside it`,
    );
    return true;
  }

  async #refusal(): Promise<string> {
    const state = await this.#read(this.path);
    if (state.kind === 'absent') {
      return `could not take ${this.path} before the deadline, and the claim is now gone; run the apply again`;
    }
    const left = await this.#leftovers();
    if (state.kind === 'unreadable') {
      return `another fleet apply holds ${this.path} and its claim could not be read; remove that folder once no apply is running${left}`;
    }
    return `another fleet apply holds ${this.path}, claimed at ${isoOf(state.claim.at)}; if no fleet change is running it was left behind by an interrupted apply, and it can be removed${left}`;
  }

  /**
   * What an apply that was killed leaves beside its claim: the originals it moved aside (`.fy-fleet-backup-*`, `.fy-fleet-
   * displaced-*`), each the ONLY copy of a file or folder it replaced. Nothing recovers them on boot, so the sentence
   * that tells a person to remove the claim names them too, or removing the claim looks like the whole cleanup. Bounded:
   * past the bound it says so rather than walking a whole home.
   */
  async #leftovers(): Promise<string> {
    const found: string[] = [];
    let seen = 0;
    let complete = true;
    const walk = async (folder: string, shown: string): Promise<void> => {
      let entries: Awaited<ReturnType<FleetDisk['entries']>>;
      try {
        entries = await this.disk.entries(folder);
      } catch {
        return;
      }
      for (const entry of entries) {
        seen += 1;
        if (seen > MAX_LEFTOVER_SCAN) {
          complete = false;
          return;
        }
        const name = shown === '' ? entry.name : `${shown}/${entry.name}`;
        if (isOriginalsName(entry.name)) found.push(name);
        else if (entry.kind === 'directory' && !entry.name.startsWith(STAGED_CLAIM_PREFIX))
          await walk(`${folder}/${entry.name}`, name);
      }
    };
    await walk(this.folder, '');
    if (found.length === 0) return '';
    return `. That apply also left ${found.length === 1 ? 'an original' : `${found.length} originals`} of what it replaced moved aside beside the ${found.length === 1 ? 'file' : 'files'} it replaced, and each is the only copy, so keep them: ${found.toSorted().join(', ')}${complete ? '' : ' (and more: the folder was only searched in part)'}`;
  }

  /**
   * Releases the claim; answers the path of a claim that could not be cleared.
   *
   * The order is today's: this holder's OWN token file goes first (its name carries a token only this holder knows, so the
   * call can never reach a successor's claim), then the folder it emptied, only if it is still empty and still the folder
   * this holder published. The lock's name is never moved, so it is never free under somebody else's claim.
   */
  async release(token: string): Promise<string | undefined> {
    // What this holder recorded for the token is read ONCE, before any await: a second release of the same token ends with
    // `#published.delete(token)`, and a look at the map after an await could see the entry gone between the two reads.
    const published = { known: this.#published.has(token), identity: this.#published.get(token) };
    RELEASING.set(this.path, (RELEASING.get(this.path) ?? 0) + 1);
    try {
      const tokenFile = this.#tokenFile(this.path, token);
      if ((await this.#exists(tokenFile)) === false) {
        // This holder's proof is not there, so it holds nothing and has nothing to remove: whatever occupies the name now
        // (a successor's claim, or nothing) is not its business, and is said only if something is there to be told.
        return (await this.#exists(this.path)) === false ? undefined : this.path;
      }
      try {
        await this.disk.remove(tokenFile);
      } catch {
        if ((await this.#exists(tokenFile)) !== false) return this.path;
        return (await this.#exists(this.path)) === false ? undefined : this.path;
      }
      return await this.#removeEmptied(published);
    } catch {
      // A taker that removed the emptied folder first leaves nothing of ours behind: not a residue.
      return (await this.#exists(this.path)) === false ? undefined : this.path;
    } finally {
      this.#published.delete(token);
      const left = (RELEASING.get(this.path) ?? 1) - 1;
      if (left <= 0) RELEASING.delete(this.path);
      else RELEASING.set(this.path, left);
    }
  }

  /**
   * The folder this holder emptied: removed only while it is empty and still the folder this holder published. Anything
   * left in it is somebody else's (a successor's claim, or what no claim reader can trust) and stays; only something
   * unreadable will block the next apply, so only that is named.
   */
  async #removeEmptied(published: {
    readonly known: boolean;
    readonly identity: string | undefined;
  }): Promise<string | undefined> {
    const names = (await this.disk.entries(this.path)).map(entry => entry.name);
    // A claim published by ANOTHER object (a release from a fresh handle) has no recorded folder to compare with: the
    // token file this holder just removed from it is the proof the folder was this holder's.
    const mine = !published.known || (await this.disk.identity(this.path)) === published.identity;
    if (names.length === 0 && mine) {
      try {
        await this.disk.remove(this.path, { onlyIfEmpty: true });
      } catch {
        // A claim arrived at the name since the look: it is the successor's, not ours to remove or to report.
        return (await this.#read(this.path)).kind === 'held' ? undefined : this.path;
      }
      return undefined;
    }
    return (await this.#read(this.path)).kind === 'unreadable' ? this.path : undefined;
  }

  /** Whether anything is at `path`; `undefined` when it could not be looked at (which is never "nothing"). */
  async #exists(path: string): Promise<boolean | undefined> {
    try {
      return (await this.disk.lstat(path)) !== undefined;
    } catch {
      return undefined;
    }
  }

  /** What is at `directory`: no claim, a claim a reader cannot trust, or a well-formed one. */
  async #read(directory: string): Promise<ClaimState> {
    let names: readonly string[];
    try {
      const found = await this.disk.lstat(directory);
      if (found === undefined) return { kind: 'absent' };
      if (found.kind !== 'directory') return { kind: 'unreadable' };
      const entries = await this.disk.entries(directory);
      // The one entry is a real file: a link that resolves inside the root is not a claim anyone published.
      if (entries.length === 1 && entries[0]?.kind !== 'file') return { kind: 'unreadable' };
      names = entries.map(entry => entry.name);
    } catch {
      return { kind: 'unreadable' };
    }
    const [name] = names;
    if (names.length !== 1 || name === undefined || !name.startsWith(CLAIM_PREFIX)) return { kind: 'unreadable' };
    let parsed: unknown;
    try {
      parsed = JSON.parse(await this.disk.readText(`${directory}/${name}`, MAX_CLAIM_BYTES));
    } catch {
      return { kind: 'unreadable' };
    }
    const claim = ClaimSchema.safeParse(parsed);
    if (!claim.success || name !== `${CLAIM_PREFIX}${claim.data.token}.json`) return { kind: 'unreadable' };
    return { kind: 'held', claim: claim.data };
  }
}
