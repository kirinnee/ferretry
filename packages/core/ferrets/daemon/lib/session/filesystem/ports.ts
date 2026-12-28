import type { PinOptions } from '@ferretry/kernel/contract';
import type { GitWorkingDirectory } from '../../worktrees/ports.ts';
import type { FsEntryType } from './types.ts';

/**
 * The two capabilities the session working-tree viewer needs from the outside world.
 *
 * WHY CONTAINMENT IS A PORT AND NOT A HELPER. The gates in this directory judge PATHS, and a check
 * performed on a name is not a check performed on the file that is eventually opened. What makes the
 * viewer safe is that the walk which proves containment is the same walk that produces the descriptor
 * the bytes come from — so that walk cannot be a string function in the domain. It is declared here as
 * {@link SessionRootPinner} and implemented once, against a kernel that can express "open this
 * component from that already-open parent, and refuse to follow a link".
 *
 * WHY GIT IS A PORT. Two of the six gates are Git policy — is this path ignored, is it tracked — and
 * both of them are answered by a process that only speaks pathnames. That is a real weakness, and the
 * domain compensates for it by re-walking the name afterwards and proving every component is still the
 * object whose descriptor served the request ({@link PinnedTarget.identities}). Declaring Git as a port
 * keeps that compensation in the domain where it is unit-testable, rather than inside an adapter where
 * a fake could not exercise it.
 */

/**
 * Identity of one component in the descriptor-backed walk.
 *
 * `dev` + `ino` detect replacement with another object. `mode` catches a type change that preserved the
 * inode. Both are exact, and nothing about them depends on a clock.
 *
 * `ctimeNs` detects an ABA rename — the old directory moved away, the replacement used for the Git policy
 * check, then the old directory moved back — because a rename stamps the moved inode's ctime even when the
 * final name once again resolves to the original inode. That detection is BEST-EFFORT: a timestamp only
 * moves when the clock it is read from has ticked, and Linux stamps from the coarse clock (one tick is
 * 1–10 ms) unless the filesystem has fine-grained timestamps, so a round trip inside one tick leaves ctime
 * where it was and is invisible. It is kept at full nanosecond precision so that nothing the kernel DID
 * record is thrown away here.
 *
 * Best-effort is safe because of what an ABA can and cannot change. The object at the name afterwards is
 * the SAME directory the descriptor holds, and every byte is served through that descriptor, so containment,
 * the state-home fence (by device and inode), the hard-link refusal and the denylist are decided on the
 * object served and never consult ctime. What a round trip can launder is only the Git verdict, which is a
 * verdict on a NAME — and whoever can rename inside the worktree can already move an ignored file to a name
 * Git does not ignore, with no race at all. The ignore gate keeps a tree's own secrets out of the viewer; it
 * was never a boundary against the tree's writer.
 */
export interface ComponentIdentity {
  /** Exact, as a `bigint` stat gives it: an inode past 2^53 rounded to a number could match another, or miss. */
  readonly dev: bigint;
  readonly ino: bigint;
  /** Nanoseconds, from the same `bigint` stat: the millisecond figure would hide a change the kernel recorded. */
  readonly ctimeNs: bigint;
  readonly mode: number;
}

/** What the walk learned about the object it opened, from an `fstat` of the handle itself. */
export interface PinnedMetadata {
  /** `other` covers a fifo, socket or device: a thing no viewer can render. */
  readonly type: 'file' | 'dir' | 'other';
  readonly size: number;
  readonly mtime: string;
  /** POSIX mode bits. Only the executable bit is used, to keep a diff's file mode honest. */
  readonly mode: number;
  /**
   * How many names (hard links) the object has, from the same `fstat`. Absent where the platform did not
   * say. A read for an agent refuses a file with more than one: another name could be inside the state home.
   */
  readonly links?: number;
}

/**
 * One child of a pinned directory, already classified through the pinned descriptor.
 *
 * `escapes` and `target` are resolved by the adapter because they need a `realpath` and a containment
 * comparison against the pinned root — both IO. Everything the DOMAIN then decides about this entry
 * (denylist, gitignore, ordering) is decided from these fields alone.
 */
export interface PinnedDirectoryEntry {
  readonly name: string;
  readonly type: FsEntryType;
  readonly size?: number;
  readonly mtime?: string;
  /** A symlink whose target resolves outside the pinned root, or a broken one. Never served. */
  readonly escapes?: boolean;
  /** Root-relative canonical path of a CONTAINED symlink's target, so the gates can judge it. */
  readonly target?: string;
}

export interface PinnedListing {
  readonly entries: readonly PinnedDirectoryEntry[];
  /** The directory held at least one entry past the cap, or the budget ran out part-way through it. */
  readonly truncated: boolean;
}

/**
 * A cooperative stop, asked BETWEEN steps and never able to interrupt one.
 *
 * The whole-tree index is the one read here that can run long enough for a caller to give up on it or
 * for a deadline to matter, and neither can be honoured by abandoning the work: a `Promise.race` that
 * resolves early leaves enumerations and opens running against a root the domain has already closed,
 * which is a use-after-close in the one subsystem whose entire purpose is holding descriptors correctly.
 * So nothing is ever abandoned. Every loop that could take another step asks first, and a step already
 * begun is always awaited and always closed.
 *
 * The RESIDUAL that buys is exact and worth stating: at most one already-started operation finishes
 * after `expired()` first turns true. For a walk to one path that is a bounded component walk — depth
 * many opens, microseconds. For an enumeration it would be a whole directory, which is why
 * {@link PinnedTarget.list} takes a budget and stops mid-directory rather than at its end. Underneath
 * both sits one filesystem call that no cooperative check can shorten; a hung mount is bounded by the
 * kernel, not by this.
 *
 * A Git child is the one residual this cannot shorten AT ALL. Nothing here can reach into a spawn
 * already running, so an abort arriving mid-command is not felt until that command ends — which is why
 * every Git question in an index read is given the caller's REMAINING budget as its own timeout, and why
 * the budget is asked again before each one. The guarantee is therefore precise: no new child is started
 * after cancellation, and one already started is bounded by the timeout it was given, never by the abort.
 */
export interface WorkBudget {
  /** Has the deadline passed, or has the caller gone away? Asked often; must stay cheap and pure. */
  expired(): boolean;
}

/**
 * The same budget, handed to something that starts a CHILD.
 *
 * A spawn cannot be interrupted from here at all, so it gets the two facts that let it be bounded from
 * the outside instead: whether to start at all, and how long it may take if it does. An implementation
 * that runs more than one command must ask BOTH between them — a timeout alone would let a caller who
 * allowed ten seconds wait twenty, and a cancellation the first command never saw would still start the
 * second.
 */
export interface SpawnBudget extends WorkBudget {
  /** Milliseconds left. Zero exactly when {@link WorkBudget.expired} is true, so it is never a licence. */
  remainingMs(): number;
}

/** A span of a file: `length` bytes from `start`. */
export interface ByteWindow {
  readonly start: number;
  readonly length: number;
}

/** What a caller learns of a regular file once every gate has passed and before one byte is read. */
export interface ReadTarget {
  /** The leaf's identity from the open descriptor itself (device, inode, ctime). */
  readonly identity: ComponentIdentity;
  readonly size: number;
  readonly mtime: string;
}

/**
 * Chooses what to read of a file that passed every gate: a span, or `undefined` for all of it. Asked after the gates and
 * before the read, and it may refuse by throwing, which ends the read with nothing served.
 */
export type SpanChooser = (file: ReadTarget) => Promise<ByteWindow | undefined>;

/**
 * An object opened through the pinned walk, held OPEN.
 *
 * Every read goes through this handle rather than through a pathname, which is the whole point: `stat`
 * then `readFile` checks one path and reads another, and everything in between — the leaf, a parent, the
 * root itself — can be replaced with a symlink pointing anywhere.
 */
export interface PinnedTarget {
  readonly metadata: PinnedMetadata;
  /**
   * Root-relative canonical path of what was actually opened, `''` for the root.
   *
   * The walk refuses interior symlinks, so this equals the requested path today. The gates check it
   * anyway, because they must not depend on that invariant holding through a future refactor.
   */
  readonly canonical: string;
  /** The identity of every component of the walk, root first and leaf last. */
  readonly identities: readonly ComponentIdentity[];
  /**
   * Bytes of an already-open regular file, or `undefined` when the FILE exceeds `maxBytes`. With a `window` only that
   * span is read (clamped to the file), so a caller who needs one piece of a large file does not pay for all of it;
   * the size cap still judges the whole file.
   */
  read(maxBytes: number, window?: ByteWindow): Promise<Uint8Array | undefined>;
  /** A fresh `fstat` of the SAME open descriptor: what a verdict keyed on the open-time stat must still match after a read. */
  restat(): Promise<ReadTarget>;
  /**
   * One level of an already-open directory, streamed and stopped one entry past `maxEntries`.
   *
   * A `budget` that expires part-way stops the stream where it stands and reports `truncated`, which is
   * the same thing the entry cap already means: entries exist that this answer does not name. Classifying
   * one child needs its own filesystem calls, so a directory of thousands is the one enumeration long
   * enough to be worth abandoning from the inside rather than after it finishes.
   */
  list(maxEntries: number, budget?: WorkBudget): Promise<PinnedListing>;
  close(): Promise<void>;
}

/** How a walk should treat the LEAF. Interior components are always required to be directories. */
export interface PinnedOpenOptions {
  readonly wantDirectory?: boolean;
}

/**
 * What a {@link PinnedFileProbe} found at one name.
 *
 * - `file`: a regular file, reached by the pinned walk with no symlink at ANY component.
 * - `unsupported`: nothing a read would serve — absent, a directory, a symlink anywhere on the way, or
 *   a path no walk accepts. The same answer an `open` refusal with a domain code gives.
 * - `unreadable`: the kernel refused for a reason that is not about the object's kind (`EACCES` on a
 *   directory, `EIO`), so the name was not proved either way.
 */
export type PinnedFileKind = 'file' | 'unsupported' | 'unreadable';

/**
 * Many "is this a regular file?" questions against ONE pin, sharing every directory walk between them.
 *
 * WHY THIS EXISTS. An index proves tens of thousands of names. Asking each through {@link PinnedRoot.open}
 * re-walked every component from the root, opened a descriptor per component and opened the leaf itself
 * — on a host whose endpoint security intercepts every `open`, that was seconds of synchronous work in
 * one turn of the event loop. A probe keeps the chain of directories it last walked OPEN, so siblings
 * and cousins re-walk nothing, and it answers the leaf from the leaf's own metadata without opening it.
 *
 * WHAT IT STILL PROMISES. No symlink is followed: every directory on the chain was opened by the same
 * refusing step a read uses, and the leaf's verdict is the leaf's OWN type, so a link at the leaf is
 * `unsupported` rather than whatever it points at.
 *
 * WHAT IT IS NOT. A verdict about names, never a licence to serve: no bytes come from here, and every
 * read re-walks through {@link PinnedRoot.open}. A probe is scoped to the one call that opened it and
 * holds descriptors until closed, so a caller MUST close it.
 */
export interface PinnedFileProbe {
  /**
   * The kind of each of `rels`, in order, for a PREFIX of them.
   *
   * `budget` is asked once before each name; the first time it has expired the answer stops there and is
   * shorter than `rels`, which is how a caller tells "not looked at" from any verdict. An implementation
   * that works synchronously hands the event loop back before it starts, so a caller asking in batches
   * never holds the loop for longer than one batch.
   */
  classify(rels: readonly string[], budget?: WorkBudget): Promise<readonly PinnedFileKind[]>;
  close(): Promise<void>;
}

/**
 * A session root held OPEN, so nothing can be substituted underneath it.
 *
 * A resolved root STRING is only a claim about the past. Between validating a cwd and using it, the
 * directory it names can be renamed away and replaced with a symlink to anywhere — after which every
 * subsequent open, enumeration and Git spawn that re-walks the string lands outside the tree, having
 * passed containment, the denylist and the gitignore gate on a path that no longer describes the bytes
 * being served. Holding the descriptor makes the root an OBJECT rather than a name.
 */
export interface PinnedRoot {
  /** Realpath of the root AS PINNED — for reporting and for the root gate, never for re-opening. */
  readonly rootReal: string;
  /**
   * The pinned DESCRIPTOR, in whatever shape this platform can hand to a capability that only speaks
   * paths — Git's working directory. A caller reached from HTTP must pass this and never the configured
   * cwd.
   *
   * A string here is a path that resolves to the descriptor itself rather than to a name that can be
   * re-pointed (Linux spells that `/proc/<pid>/fd/<n>`); a {@link PinnedWorkingDirectory} is the same
   * guarantee on a platform with no such alias, installed for the instant of the spawn. What both
   * spellings promise is identical, and neither is the configured pathname.
   */
  readonly policyCwd: GitWorkingDirectory;
  /** Walk `rel` component by component from the pin, refusing a symlink at ANY component. */
  open(rel: string, options?: PinnedOpenOptions): Promise<PinnedTarget>;
  /** A batch of regular-file questions sharing one walk. Closing the root does not close it. */
  probe(): PinnedFileProbe;
  /**
   * The kernel's NAME verdict (`HeldRoot.fenced`, S47): for each root-relative name, whether it is inside the state
   * home or one of its pinned key paths, by name and, where it exists, by identity. Asked for an agent's read
   * wherever a name never passes through {@link open} (Git's output, a `HEAD` blob, a badge). A root without one
   * fences every name for an agent.
   */
  fenced?(rels: readonly string[]): Promise<readonly boolean[]>;
  close(): Promise<void>;
}

/**
 * Pins one session's working directory.
 *
 * An implementation that cannot hand an already-open descriptor to a path-only API must FAIL, not fall
 * back to the configured pathname: the fallback re-opens the root-swap hole this port exists to close.
 * The whole surface failing closed on such a platform is the correct outcome.
 */
export interface SessionRootPinner {
  /** `cwd` is the CONFIGURED pathname from the session document — the last name this subsystem trusts. */
  pin(cwd: string, options?: PinOptions): Promise<PinnedRoot>;
}

export interface SessionRepoInfo {
  readonly repo: boolean;
  /** Absolute worktree top level. */
  readonly root?: string;
  /** The session cwd relative to the repo root: `''` at the root, otherwise slash-terminated. */
  readonly prefix: string;
  /** The current branch, or `undefined` when detached. */
  readonly branch?: string;
  /** False in a freshly initialised repo with no commits. */
  readonly hasHead: boolean;
}

export interface SessionGitChange {
  /** Relative to the SESSION cwd, never to the repo root. */
  readonly path: string;
  /** The two-character porcelain XY code, for example `" M"`, `"A "`, `"??"`. */
  readonly status: string;
  /** Rename or copy source, relative to the session cwd. Omitted when the source sits outside it —
   *  reporting it would leak a sibling path. */
  readonly from?: string;
  readonly additions?: number;
  readonly deletions?: number;
}

export interface SessionChangesView {
  readonly repo: boolean;
  readonly branch?: string;
  readonly changes: readonly SessionGitChange[];
  /** Git's own output hit the byte cap, so the list may be incomplete. */
  readonly truncated?: boolean;
}

/** One side of a diff, as bytes the caller already holds. */
export interface DiffSide {
  readonly bytes: Uint8Array;
  /** A Git file mode: `0o100644`, `0o100755`, or `0o120000` for a symlink whose bytes are link TEXT. */
  readonly mode: number;
}

/** The HEAD entry for one path: its recorded mode plus its bytes, which the diff formatter needs so a
 *  mode change or a symlink-to-file type change still renders. */
export interface HeadEntry {
  readonly mode: number;
  readonly bytes: Uint8Array;
  readonly truncated: boolean;
}

export interface HeadBlob {
  readonly size: number;
  /** Absent when the blob is larger than the caller's cap. */
  readonly bytes?: Uint8Array;
}

export interface RenderedDiff {
  readonly diff: string;
  readonly truncated: boolean;
}

/**
 * Every path under the session cwd that Git does not exclude, in ONE answer.
 *
 * The gitignore rule is applied by the tool that owns it — `--exclude-standard` — rather than being
 * re-derived a directory at a time, which is both the correct owner and the difference between one
 * question and one per directory. `truncated` means Git's own output hit the caller's byte cap, so the
 * list is short by an amount nobody can know without asking again for more.
 */
export interface SessionFileList {
  /** Relative to the session cwd, in Git's own order, each name at most once. */
  readonly paths: readonly string[];
  readonly truncated: boolean;
}

/** Git answers nothing about a name inside a submodule: `rel` is the name it stopped at. */
export class InsideSubmodule extends Error {
  constructor(readonly rel: string) {
    super('that name is inside a submodule');
    this.name = 'InsideSubmodule';
  }
}

/**
 * The Git reads this viewer needs, every one of them taking a PINNED working directory.
 *
 * `ignoredPaths` must THROW when it cannot tell, rather than answering "not ignored": a viewer that
 * cannot prove a file is unignored must not claim it is safe to serve, and the domain turns that throw
 * into a refusal.
 */
export interface SessionGit {
  /**
   * Is this a worktree, and what is its shape?
   *
   * A `budget` bounds this WHOLE question rather than each command needed to answer it, and answering it
   * takes more than one: the second is started only if the budget still allows one, and is given only
   * what the first one left.
   *
   * THE CONTRACT THAT BUYS: a caller who supplies a budget must re-ask `expired()` before trusting this
   * answer. An expired budget short-circuits, so the result then describes only what was already known
   * and its remaining fields are placeholders rather than findings. That is the honest shape — the
   * alternative is spawning a child for a caller who has already stopped waiting.
   */
  repoInfo(cwd: GitWorkingDirectory, budget?: SpawnBudget): Promise<SessionRepoInfo>;
  /**
   * Every unexcluded path beneath this working directory, bounded by `maxBytes` of Git output and by
   * `timeoutMs` of waiting for it.
   *
   * Throws when Git could not answer, and the DOMAIN turns that into an index that reports itself
   * incomplete rather than into a refusal of the whole read: a search surface that answers "no files"
   * and a search surface that answers "I could not look" must not be the same response, because only one
   * of them tells a reader to stop trusting the result. What this returns is a candidate list and never
   * a permission — every gate still runs on the read that follows.
   *
   * A `budget` is how much of the caller's OVERALL time this question may spend. What the runner can
   * enforce on a child it started is a timeout, which is the one kind of cancellation available here:
   * the cooperative {@link WorkBudget} cannot reach inside a spawn once it is running.
   */
  listFiles(cwd: GitWorkingDirectory, maxBytes: number, budget?: SpawnBudget): Promise<SessionFileList>;
  /**
   * `noIndex` asks as if nothing were tracked (`check-ignore --no-index`): a folder that holds one tracked file is still "ignored" by its
   * rule. Only the questions about FOLDERS and made-up names use it (a tracked file under an ignored folder must not open the folder).
   *
   * `below` asks the repository whose top is that folder below the working directory; `rels` are then relative to it. THROWS when no
   * repository answers with exactly that folder as its top.
   *
   * Throws {@link InsideSubmodule} when one of `rels` lies inside a submodule: the caller asks about the submodule itself instead.
   */
  ignoredPaths(
    cwd: GitWorkingDirectory,
    rels: readonly string[],
    options?: { readonly noIndex?: true; readonly below?: string },
  ): Promise<ReadonlySet<string>>;
  /**
   * The rule Git applies to the first of these paths it ignores, as `<source>:<line>: <pattern>`, or
   * `undefined` when none is ignored. Asked only after a refusal, so the reader can be told which rule.
   */
  ignoreRule(cwd: GitWorkingDirectory, rels: readonly string[]): Promise<string | undefined>;
  isTracked(cwd: GitWorkingDirectory, rel: string): Promise<boolean>;
  changes(cwd: GitWorkingDirectory): Promise<SessionChangesView>;
  headEntry(cwd: GitWorkingDirectory, rel: string, maxBytes: number): Promise<HeadEntry | undefined>;
  readHeadBlob(cwd: GitWorkingDirectory, rel: string, maxBytes: number): Promise<HeadBlob | undefined>;
  /** Render a unified diff between two byte snapshots the CALLER obtained, using Git as a formatter. */
  diffSnapshots(rel: string, oldSide: DiffSide | undefined, newSide: DiffSide | undefined): Promise<RenderedDiff>;
}

/**
 * Barrier awaited at the exact moment the TOCTOU window would open: after this request's path has been
 * validated and its descriptor obtained, but before any byte is read or handed to Git.
 *
 * Tests pass this; routes never do. It exists because the race it guards is real but rare — measured at
 * well under one percent of calls against a name-reopening implementation — so a stress test finds it
 * only by lottery and a green run proves nothing. With this hook a regression swaps the parent, the leaf
 * or the root precisely inside the window and asserts deterministically that only pinned bytes come
 * back. Any future refactor that reopens a path by name after validation fails those tests every run.
 *
 * Deliberately a per-call argument rather than service state: requests run concurrently, and a shared
 * mutable hook would fire for whichever request happened to be in flight.
 *
 * @internal
 */
export type AfterValidationHook = () => Promise<void>;

/**
 * Replaces the bytes of ONE EXISTING regular file of a session's folder, atomically, and nothing else: it makes no file,
 * follows no link, keeps the file's mode, and refuses (`FsError`) what the folder's own fence refuses. The save's one
 * write, behind the gates the service ran; the kernel's root does the replacing, so no temp-and-rename lives here.
 */
export interface SessionFileWriter {
  /**
   * `lastLook` is asked after the new file is written and synced and right before it is renamed over the name; a throw
   * from it drops the new file and replaces nothing, and is raised as it is.
   */
  replace(rel: string, bytes: Uint8Array, lastLook?: () => Promise<void>): Promise<void>;
}
