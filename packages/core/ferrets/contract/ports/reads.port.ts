import type { CallContext, FerretId } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import type { ScriptName } from '../automatic-message.ts';
import type { FerretCausesRead } from '../causes.ts';
import type { FerretState, FerretSummary, HarnessKey, LoginKindKey, PackId } from '../ids.ts';
import type { ConversationImport, HarnessFacts, PackedConversation, SitrepLine } from '../kinds.ts';
import type { HarnessRuntimeDescriptor } from '../kinds/runtime-descriptor.ts';
import type { HarnessHistorySource } from '../history.ts';
import type { RepoWorktreeListResponse } from '../worktrees.ts';

/**
 * What a ferret's work folder is on right now (`FerretsApi.workBranch`): a branch, a checkout with no usable branch (a
 * detached head), or no checkout at all.
 */
export type FerretWorkBranch =
  | { readonly state: 'branch'; readonly branch: string }
  | { readonly state: 'detached' }
  | { readonly state: 'not-git' };

/**
 * One checkout in the managed worktree registry (`<home>-worktrees`, `state/ferrets/worktrees.json`): the durable
 * facts of today's `ManagedWorktreeView` (`protocol/src/lib/worktrees.ts`), copied. Live Git state, the removal
 * verdict and who stands in it are left out — reading them runs Git. `projectId` is not here: Ferrets is core and
 * cannot read Projects (§2.1), so a reader joins `commonDirectory` to a project's own (today's `projectForWorktree`).
 */
export interface ManagedWorktreeSummary {
  readonly origin?: 'managed' | 'adopted';
  readonly path: string;
  readonly branch: string;
  readonly repositoryRoot: string;
  /** The repository's common directory: what joins a checkout to its project. */
  readonly commonDirectory: string;
  /** Where inside the source checkout the fork was taken from; the empty string is its root. */
  readonly relativeCwd: string;
  readonly createdAt: string;
  readonly initialHead: string;
  readonly branchPreexisted: boolean;
  readonly removedAt?: string;
  /** Why this row is not a finished checkout: a creation declared and never finished (today's `unresolved`). */
  readonly unresolved?: string;
}

/**
 * Whether one harness is on this machine, as its last `discover()` said: the version when it is, the harness's own
 * sentence when it is not. The binary's path is left out on purpose.
 */
export type HarnessInstallReading =
  | { readonly found: true; readonly version: string }
  | { readonly found: false; readonly reason: string };

/** What a person is told about a harness's install: the login kinds it can spend, and the reading when there is one. */
export interface HarnessInstallFacts {
  readonly accepts: readonly LoginKindKey[];
  /** Absent while the first reading is still being taken. */
  readonly install?: HarnessInstallReading;
}

/** A ferret's whole status: its state, its turn, what plugins add, and its blockers from the Asks port. */
export interface Sitrep {
  readonly ferret: FerretSummary;
  readonly lines: readonly SitrepLine[];
  /** Open asks about this ferret (ids, `!A3`). */
  readonly blockers: readonly string[];
}

/**
 * One name in a ferret's folder as {@link FerretsApi.listFolder} lists it. A name flagged `denied`, `ignored` or `escapes`
 * is LISTED but never served (the file browser's own badges): a reader that offers it says so and offers nothing more.
 * Never a size, a time, a link target or a path outside the ferret's folder.
 */
export interface FerretFolderEntry {
  readonly name: string;
  readonly type: 'file' | 'dir' | 'symlink';
  /** On the unconditional denylist (secrets, `.git/`, `node_modules/`), or fenced from this reader. */
  readonly denied?: boolean;
  /** Gitignored. */
  readonly ignored?: boolean;
  /** A symlink resolving outside the ferret's folder, or broken. */
  readonly escapes?: boolean;
}

/** One level of a ferret's folder: directories first, then files. */
export interface FerretFolderListing {
  /** The listed folder relative to the ferret's root; `''` is the root itself. */
  readonly path: string;
  readonly entries: readonly FerretFolderEntry[];
  /** The folder held more names than one listing reports. */
  readonly truncated?: boolean;
}

/** What an id-or-callsign reference addresses (see {@link FerretsApi.resolve}). */
export type FerretAddress =
  | { readonly kind: 'ferret'; readonly id: FerretId }
  /** Two ferrets hold the name on one footing: refused with this sentence, never guessed between. */
  | { readonly kind: 'ambiguous'; readonly message: string }
  | { readonly kind: 'unknown' };

/** Who each ferret is and what it holds, read only: identity, lineage, the folder and worktree it works in, its sitrep and summary. */
export interface ReadsApi {
  get(ferret: FerretId): Promise<FerretSummary | undefined>;
  /** True only after the lineage index confirms a committed completed purge; undefined when it cannot answer. */
  purgeDone?(ferret: FerretId): Promise<boolean | undefined>;
  /** Current exact launch model and effort, including newer pane observations. Unknown or unreadable: undefined. */
  launchFacts(ferret: FerretId): Promise<{ readonly model: string; readonly effort?: string } | undefined>;
  /**
   * The conversation a ferret is bound to and whether its harness still has it: the SAME read a move onto another login judges
   * before it writes anything. `id` is `undefined` when the ferret never recorded one (it has not answered once); `present`
   * is `false` only when its absence is proved, `undefined` when the harness cannot tell. Absent where it is not served,
   * and `undefined` for a ferret that is not known or cannot be read: callers then act as before.
   */
  boundConversation?(
    ferret: FerretId,
  ): Promise<{ readonly id: string | undefined; readonly present: boolean | undefined } | undefined>;
  /**
   * The ferret an id or a callsign (`:name`, case-insensitive) addresses: the ONE rule every surface that takes a ferret in a
   * path applies. An exact id wins; a live holder of a name wins over a dormant one; two on one footing are `ambiguous`.
   */
  resolve(reference: string): Promise<FerretAddress>;
  list(filter?: {
    readonly state?: FerretState;
    readonly parent?: FerretId;
    readonly pack?: PackId;
    /** Only ferrets that are not stopped: what a timer that has nothing to do for an ended ferret asks for. */
    readonly live?: true;
  }): Promise<readonly FerretSummary[]>;
  /** Synchronous, memory-only: whether `caller` may act on `target` (itself, or a helper of its own lineage). */
  mayTouch(caller: FerretId, target: FerretId): boolean;
  children(ferret: FerretId): readonly FerretId[];
  /** The harness keys currently provided under `harnesses` (a plugin off is absent). */
  harnesses(): readonly HarnessKey[];
  /**
   * What the harness `key` says about itself as data (`Harness.facts`): the ONE place a caller learns a harness's
   * instruction file, skills folder, MCP format, display name, transcript parser id and catalog half. `undefined` when no
   * installed harness has that key: a caller refuses by name and never falls back to another harness.
   */
  harnessFacts(key: HarnessKey): HarnessFacts | undefined;
  harnessRuntime?(key: HarnessKey): HarnessRuntimeDescriptor | undefined;
  /**
   * Whether harness `key` is installed (its cached `discover()`), and what login kinds it accepts. Synchronous and memory-only,
   * so it is safe on a request path: a harness's discovery may start the tool to ask its version, which never happens in
   * the caller. The first ask for a key starts ONE background reading (and says nothing yet); later asks answer from it, and
   * a stale one is refreshed behind the answer. `undefined` when no installed harness has that key.
   */
  harnessInstall?(key: HarnessKey): HarnessInstallFacts | undefined;
  /**
   * Asks harness `key` AGAIN, now, and waits for its answer, so every later {@link harnessInstall} says what is true after an
   * install (Runtimes calls it when one ended). Never on a read's path: it may start the tool. An unknown key does nothing.
   */
  rereadHarnessInstall?(key: HarnessKey): Promise<void>;
  /**
   * Additive (shared history): asks the harness `harness` to copy one conversation of the owner's own history into its
   * shared pool (`Harness.importConversation`). Conversation's alone (it writes no other plugin's state: the harness does);
   * any other plugin is refused 403 `forbidden`. A harness that is off, or offers none, answers a refusal sentence.
   */
  importConversation?(
    harness: HarnessKey,
    input: ConversationImport,
  ): Promise<Result<void, { readonly reason: string }>>;
  /**
   * Additive (Conversation's name refresh): whether {@link list} answers the WHOLE roster, as one that may CLEAR something
   * for a ferret missing from it needs to know. It never waits: it answers `false` while the records are still loading, when the load failed or
   * left a record unread (a ferret that exists would then be missing). `list` itself never waits and is unchanged.
   */
  rosterComplete?(): Promise<boolean>;
  /**
   * Additive (Loops' watches that start without a yes): whether the settings the ferret's process was LAUNCHED under (its permission mode among them)
   * are the ones its harness would launch it under now. `current`: they are; `mode`: the process still runs on another PERMISSION MODE; `other`: only another section (settings, hooks, the fixed layer) differs, the mode is the one it would get now; `unknown`: the
   * harness cannot say, is late, is off or throws. Bounded and never throws; names no value. A reader that gives a ferret more than it may do on its
   * own treats everything but `current` as "ask".
   */
  launchDrift?(ferret: FerretId): Promise<'current' | 'mode' | 'other' | 'unknown'>;
  /**
   * The past conversations each provided harness holds, as read-only trees (additive, the conversation index): one entry per
   * harness that answered (its `sources` empty when it holds none now), in no particular order. A harness that fails is left
   * out. Reads nothing itself.
   */
  historySources?(): Promise<
    readonly { readonly harness: HarnessKey; readonly sources: readonly HarnessHistorySource[] }[]
  >;
  /**
   * The folder a ferret was started in (its work folder), for Accounts' sign-in ordering, as its REAL path resolved
   * through Ferrets' fenced `work` root. The recorded folder must still be its own real path (today's
   * `sign-in-context.ts` `folderOf`): a folder swapped for a symlink elsewhere, a failed resolve or an unknown ferret
   * answers `undefined`. Accounts compares the folder under the owner's home (kernel `paths.home()`). The PROJECT is
   * not Ferrets': today it came from the Board (`projectOf(session)`), and core cannot import Board or Projects, so
   * Accounts gets it from the Board.
   */
  workFolder(ferret: FerretId): Promise<{ readonly folder: string } | undefined>;
  /**
   * The branch a ferret's work folder is on NOW (additive, read only): `.git/HEAD` read as bounded text inside the ferret's
   * fenced `work` root (a linked worktree's `.git` file is followed), so it is the live branch and not the one a managed
   * worktree was made on. `undefined` for an unknown ferret or a work folder that fails {@link workFolder}'s checks.
   */
  workBranch?(ferret: FerretId): Promise<FerretWorkBranch | undefined>;
  /**
   * Whose script made a call that no ferret's own credential made (additive, read only): a ferret's, by its name, nobody's that is known (`{}`), or
   * `undefined` for a person who typed it. A label that proves nothing: it only ever takes the owner's name off a message.
   */
  scriptBehind?(call: CallContext): Promise<ScriptName | undefined>;
  /**
   * Why a ferret was started, stopped and revived, newest last: the latest few lines of its cause record (additive, read
   * only; what `GET /v1/ferrets/:ferretId/causes` answers). Each line carries the machine's boot id from when it was written,
   * so the Warden can tell a reboot from a crash (`bootId`). Four answers, so a reader never mistakes "unreadable" for "no
   * stop": `read` (every line checked), `damaged` (some did not; one of them may be a stop), `absent` (no record on disk, or no
   * such ferret) and `unavailable` (it could not be read whole). It does not reject for any of them.
   */
  causes?(ferret: FerretId): Promise<FerretCausesRead>;
  /**
   * This machine's boot id now (Linux `boot_id`, macOS `kern.bootsessionuuid`), the same one each cause line was written
   * with; `undefined` when the host cannot say (additive, read only).
   */
  bootId?(): Promise<string | undefined>;
  /**
   * Whether the ferret's turn was FINISHED when it last ended: `true` when it sat at its prompt (so a restart can bring it back
   * with nothing typed, `SAY_NOTHING`), `false` when it was somewhere else (mid-turn, retrying, rate limited), `undefined` when
   * that cannot be said (no such ferret, no journal, a read that fails): a caller then keeps what it said before. Read only.
   * Additive and optional.
   */
  endedBetweenTurns?(ferret: FerretId): Promise<boolean | undefined>;
  /**
   * The instant of the latest `session.resumed` line at the end of the ferret's journal file: the ferret was brought back with its
   * conversation then. It is written AFTER the launch succeeded, so it is LATER than the process's real start (a reader subtracts
   * a margin), and a start that wrote no such line (a first start, a Restart CLI, a move) leaves an OLDER one or none: too early
   * is always safe for a reader, too late never. `undefined` when there is none in the journal's end, no journal, or a read that
   * fails. Read only. Additive and optional.
   */
  lastResumedAt?(ferret: FerretId): Promise<string | undefined>;
  /**
   * One folder of a ferret's work tree, listed the way the file browser lists it (`GET /v1/ferrets/:ferretId/fs`), so
   * the composer's `@` menu offers exactly what the browser would. Additive, read only, names only.
   *
   * ALWAYS FENCED as an agent's read is: nothing inside the daemon's state home, no hard link, and `path` is resolved
   * UNDER the ferret's root (a `..` segment, an absolute path or a link out of it is refused `403 escapes_root`; a
   * gitignored or denylisted folder is refused `403 ignored` / `403 denied`; a missing one `404 not_found`, a file
   * `400 not_a_directory`). With `caller` (a ferret acting), only itself and its helpers are reachable, by the same
   * `mayTouch` rule as `harness`: anyone else is refused `403 forbidden`, before the folder is touched. `undefined` for
   * a ferret this daemon does not know. A grant (`filesystem.use`) is the CALLER'S to ask: this member does not.
   */
  listFolder?(ferret: FerretId, path: string | undefined, caller?: FerretId): Promise<FerretFolderListing | undefined>;
  /**
   * A PERSON's masked read of one file below a registered project's folder, for Projects' file reader. HANDED TO THE
   * NEEDER `projects` ALONE: any other plugin's port has no such member. `folder` is the registered folder AFTER
   * Projects' own gate (Ferrets cannot tell a registered folder from any other string, so it pins what it is given the
   * way it pins a ferret's folder: through the same pinner, fence and path policy as `fs/file`). It is a person's read
   * only, so a call a ferret made (`byFerret`) is refused `403`, and the answer never offers an edit, a version or a write.
   * The answer is the file view `GET /v1/ferrets/:ferretId/fs/file` serves: secret values masked, flag-only for a denied,
   * ignored, too-large or binary file. Read only.
   */
  readProjectFileAsPerson?(
    folder: string,
    path: string,
    byFerret?: boolean,
  ): Promise<Readonly<Record<string, unknown>>>;
  sitrep(ferret: FerretId): Promise<Sitrep | undefined>;
  /**
   * What a finished ferret handed back with `signal done`: its `summary.md` as it wrote it (today's session
   * `summary.md`), or `undefined` when there is no such ferret, it has not finished (is not `stopped`; an archived one is), or it wrote
   * none. NOT masked: a reader that shows it
   * masks it inside one `Redaction.read`. Read only.
   */
  summary(ferret: FerretId): Promise<string | undefined>;
  /**
   * The managed worktree registry as it is now (today's `ManagedWorktreeService.list()` rows, durable facts only):
   * every recorded checkout, removed ones included with `removedAt`, then every interrupted creation with
   * `unresolved`. MCP reads it to map a managed worktree to its project, as today's `mcpInventoryFolders`. Read only;
   * no Git inspection (only the registry's own settling, as `list()`). Optional, so it is additive: absent reads as no
   * managed worktree.
   */
  managedWorktrees?(): Promise<readonly ManagedWorktreeSummary[]>;
  /**
   * Projects' alone, after a project's folder moved: every managed worktree record whose repository or checkout sat under
   * `from` now names the same place under `to`, so the moved project's checkouts stay tracked. Only the registry's paths
   * change; no Git runs. Optional: absent when this daemon keeps no worktree registry.
   */
  relocateWorktrees?(from: string, to: string): Promise<void>;
  /**
   * Every worktree of one repository, as `git worktree list` names them (`GET /v1/worktrees/repo?commonDir=`): each with
   * its live state, whether Ferretry tracks it (`managed`, `adopted`, `none`) and the ferrets standing in it. At most 500
   * rows; a row Git could not be read for says so (`live.undetermined`), never a guess. `commonDir` must be an absolute
   * path to an existing git common directory: anything else is refused `422 invalid_common_directory` (`422 linked_checkout` for the `.git` file of a linked checkout). Read only. Optional,
   * so it is additive: absent on a host with no managed worktree root. `only` names one of its checkouts: Git's list is
   * read whole, but only that row's live state is inspected (so one big repository costs one row, not all of them).
   */
  repoWorktrees?(commonDir: string, only?: string): Promise<RepoWorktreeListResponse>;
  /**
   * The next free callsign of a session Ferretry starts ITSELF (additive; today's `SystemCallsignIssuer`): the
   * Learning miner and Pack clean-up take `learning-000001` / `pack-00002A`, never a pool name. The counter is
   * persisted (`system-callsigns.json`) and skips every id the running fleet still holds.
   */
  systemCallsign?(prefix: 'warden' | 'learning' | 'pack'): Promise<string>;
  /**
   * Additive (C-45, the move to another machine): what a ferret holds that MAY leave this machine in a move, read only.
   * Relocate's alone (any other consumer's port has no such member): it reads the ferret's session files, which only
   * Ferrets can reach. `undefined` for a ferret this daemon does not know. See {@link RelocationSource}.
   */
  relocationSource?(ferret: FerretId): Promise<RelocationSource | undefined>;
  /**
   * Additive (C-45, U16): the other end of {@link relocationSource}. Writes the turns, queued messages and attachments a move
   * carried into the NEW ferret's own session folder, below `turns/`, `channel/` and `attachments/` only, each as a new file
   * (an existing name is refused, never replaced; a link is never followed). Relocate's alone. Rejects, having written
   * nothing it could not name, for a ferret this daemon does not know or a path outside the three folders.
   */
  relocationRestore?(ferret: FerretId, files: readonly RelocatedFile[]): Promise<void>;
  /** Relocate alone permanently protects a stopped source stub, without rewriting any of its original files. */
  relocationProtect?(
    ferret: FerretId,
    to: { readonly daemonId: string; readonly ferretId: string; readonly machine: string },
  ): Promise<void>;
}

/** One file a move restores: its path below the ferret's session folder and its bytes. */
export interface RelocatedFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** One file of a ferret that may travel: where it is (`area`), its path below that area, and its size in bytes. */
export interface RelocationFile {
  /** `session`: its own session folder (`turns/`, `channel/`, `attachments/` only); `history`: its `history.jsonl`. */
  readonly area: 'session' | 'history';
  readonly path: string;
  readonly size: number;
}

/**
 * What {@link ReadsApi.relocationSource} answers, bound to one ferret. It lists and reads ONLY the files the move names:
 * the turn documents, the queued-message files and the attachments of the ferret's session folder, and its journal. The
 * session credential file (`environment.json`), the effect ledger, the completion markers and the harness's secret-bearing
 * leftovers are not listed and cannot be read through it, whatever path a caller asks for. A link is never followed.
 */
export interface RelocationSource {
  /** Secret NAMES referenced by this ferret's composed launch (profile, MCP and environment). */
  secretNames(): Promise<readonly string[]>;
  /** Every file that may travel, in a stable order, each with its size: the caller weighs the whole before it reads any. */
  files(): Promise<readonly RelocationFile[]>;
  /** One listed file's bytes, at most `limitBytes` of them (a longer file rejects); rejects for a name `files()` did not list. */
  read(file: Pick<RelocationFile, 'area' | 'path'>, limitBytes: number): Promise<Uint8Array>;
  /** Sentences saying why this ferret cannot be moved right now (not at its prompt, a job attached); empty when it can. */
  busy(): Promise<readonly string[]>;
  /** The conversation through its harness (`Harness.packConversation`), or why it cannot be packed. */
  conversation(): Promise<Result<PackedConversation, { readonly reason: string }>>;
}
