import { FsError, type FsErrorCode } from '@ferretry/kernel/contract';
import type { FsReadOnlyReason } from '../../../../contract/file-save.ts';

/**
 * The frozen vocabulary of the session working-tree viewer.
 *
 * This surface is an arbitrary-file-read primitive wearing a viewer costume, so containment is the
 * feature rather than a precaution. Threat model: the daemon's bearer token is assumed to be in a
 * visitor's hands, because the PWA reaches the daemon through a tunnel whose local proxy makes every
 * request arrive from loopback. Nothing in this subsystem may rely on "only the owner has the token".
 *
 * The layers a request meets, in order:
 *
 *  1. Syntactic gate, before any filesystem call — no absolute paths, no `..`, no backslashes, no
 *     NUL, no control characters, no empty segments ({@link normalizeRelativePath}).
 *  2. Containment by DESCRIPTOR, not by string. The root is opened once and held, and each component
 *     is then opened `O_DIRECTORY|O_NOFOLLOW` from its already-open parent. The walk that validates
 *     IS the walk that serves, which is what closes the component-level TOCTOU.
 *  3. Regular files only, read by HANDLE. Symlinks are never served — not at the leaf and not at any
 *     interior component.
 *  4. Unconditional denylist by basename/glob, plus all of `.git/` and `node_modules/`, refused in
 *     content and in diff, and applied to the LEXICAL path as well as the canonical one.
 *  5. Gitignore gate — content of a gitignored path is refused, and a gitignored DIRECTORY cannot be
 *     enumerated either, because the filenames inside one are themselves the leak.
 *  6. Caps — one mebibyte per file, two thousand entries per listing. A NUL inside the sniff window
 *     means binary and no *text* content; the explicitly requested, policy-gated base64 representation
 *     is how an isolated client preview can render a permitted image or PDF without a credential in its URL.
 */

/** Largest file whose bytes are served. Bigger files report their real size and no content. */
export const MAX_FILE_BYTES = 1024 * 1024;

/** Largest number of entries one listing reports. One dirent past this sets `truncated`. */
export const MAX_LISTING_ENTRIES = 2_000;

/** How far into a file a NUL byte still means "do not try to render this as text". */
export const BINARY_SNIFF_BYTES = 8 * 1024;

/**
 * The bounds on ONE whole-tree file index. Their owner is the shared tree index (`contract/tree-index.ts`, &F6061 U2),
 * which a project's file finder reads too; the wall-clock bound is re-exported here because this subsystem's tests read it.
 */
export { MAX_INDEX_WALL_MS } from '../../../../contract/tree-index.ts';

/**
 * Per-side cap for a diff. Both sides are held in memory and staged into a scratch directory before
 * Git sees them, so this bounds that cost; the rendered diff is separately capped by the runner's
 * stdout limit.
 *
 * Spelled out rather than aliased to {@link MAX_FILE_BYTES}: the two are equal today by coincidence of
 * judgement, not by a rule, and an alias would make one of them silently follow the other the next time
 * somebody tunes a viewer limit.
 */
export const MAX_DIFF_SIDE_BYTES = 1024 * 1024;

/**
 * Every refusal this subsystem raises. The class and its codes are the kernel's (`contract/pinned.ts`), because the
 * kernel's pinned walk is what raises them: one class, so a refusal from the walk and one from this service are caught
 * by the same `instanceof`. The code is the contract; the message is for a human.
 */
export { FsError, type FsErrorCode };

/** What a human calls the system they are running, so a refusal reads as a fact about their computer. */
const PLATFORM_NAMES: Readonly<Record<string, string>> = { darwin: 'macOS', win32: 'Windows' };

/**
 * The one refusal a viewer shows verbatim, so it is written for BOTH of its readers.
 *
 * The first clause is what a person needs: the feature is missing on their machine, and it is neither
 * their fault nor something they can configure away. The clause after the dash is what a developer
 * needs, because a surface that only says "unavailable" sends them into the source to find out WHICH
 * mechanism is absent. A client shows the first and folds the second away.
 *
 * The platform is an argument rather than something this layer reads, and an unknown one is named as
 * the runtime spells it — a wrong-but-honest "sunos" beats inventing a friendly name for a system
 * nobody here has tested.
 */
export function unsupportedPlatform(platform: string): FsError {
  return new FsError(
    'unsupported',
    `file browsing is not available on ${PLATFORM_NAMES[platform] ?? platform} yet — this daemon ` +
      'confines every read to the session folder by holding that folder open, and it has no way to ' +
      'do that here',
  );
}

/**
 * The frozen listing contract. Anything else on disk (fifo, socket, device) is omitted from a
 * listing rather than given a fourth type no viewer can render.
 */
export type FsEntryType = 'file' | 'dir' | 'symlink';

export interface FsEntry {
  readonly name: string;
  readonly type: FsEntryType;
  readonly size?: number;
  readonly mtime?: string;
  /** Gitignored: listed, never served. */
  readonly ignored?: boolean;
  /** On the unconditional denylist: listed, never served. */
  readonly denied?: boolean;
  /** A symlink resolving outside the session root, or broken: listed, never served. */
  readonly escapes?: boolean;
}

export interface FsListing {
  /** The session root as PINNED, not as configured. */
  readonly root: string;
  /** The listed directory relative to the root; `''` is the root itself. */
  readonly path: string;
  readonly entries: readonly FsEntry[];
  /** The directory held more than {@link MAX_LISTING_ENTRIES} entries. */
  readonly truncated?: boolean;
}

/** Why a view carries no bytes. Distinct from the flags so a client can branch without prose. */
type FsRefusalReason = 'denylist' | 'ignored' | 'escapes';

export interface FsFileView {
  readonly path: string;
  readonly size: number;
  readonly mtime?: string;
  /** Present only when content is actually served. */
  readonly content?: string;
  /**
   * Present only after the caller explicitly asks for the bounded byte representation.
   *
   * This remains JSON instead of a credential-bearing document URL: the PWA fetches it through the
   * paired daemon request, creates a short-lived object URL locally, and never hands the rendered
   * document a daemon token or device grant.
   */
  readonly base64?: string;
  /**
   * The bytes themselves, present only when the caller asked for them RAW. They never leave through a route as they are:
   * the caller owns what is done with them (the media route scans them, then serves a range). With a span, only that span.
   */
  readonly bytes?: Uint8Array;
  /** A NUL byte inside the first {@link BINARY_SNIFF_BYTES}. */
  readonly binary?: boolean;
  /** Larger than the cap; `size` still reports the real size. */
  readonly tooLarge?: boolean;
  /** Refused by the HARD denylist only, so a client can say "never served". */
  readonly denied?: boolean;
  /** Refused by the gitignore gate, or because we could not prove otherwise. */
  readonly ignored?: boolean;
  readonly reason?: FsRefusalReason;
  /**
   * WHICH rule refused it, in words a reader can act on: the ignore file, line and pattern Git matched,
   * the Git failure that stopped the check, or the denied name. Absent when bytes were served.
   */
  readonly rule?: string;
  /** Served from `HEAD` rather than from the working tree. */
  readonly rev?: 'head';
  /** Set by the route, never the service: a vault value was masked in the bytes served, so this is not the file. */
  readonly redacted?: true;
  /**
   * SHA-256 of the exact bytes on disk, asked for by a person's working-tree read (`edit`) and present only for a file that
   * may be edited. The route drops it for a file holding a vault value (a hash can confirm a guess).
   */
  readonly version?: string;
  /** Why a file that was asked for editing carries no {@link version}; the route adds `masked`. */
  readonly readOnly?: FsReadOnlyReason;
}

export interface FsDiffView {
  readonly path: string;
  readonly diff: string;
  readonly kind: 'tracked' | 'untracked' | 'none';
  readonly truncated?: boolean;
  /** Hard denylist. */
  readonly denied?: boolean;
  /** Gitignore gate. The same split as {@link FsFileView}. */
  readonly ignored?: boolean;
  readonly reason?: 'denylist' | 'ignored';
  /**
   * The two sides the diff was built from: bytes the service had ALREADY read, kept so the route can ask whether
   * either holds a vault value. Internal: the route answers with the diff text and never with these.
   */
  readonly sides?: { readonly head?: Uint8Array; readonly working?: Uint8Array };
}

/** Where a validated relative path landed, for callers that only want the location. */
export interface ResolvedTarget {
  /** Realpath of the root AS PINNED. */
  readonly rootReal: string;
  /** The normalised path relative to the root. */
  readonly rel: string;
  /**
   * The absolute path after the pinned walk, guaranteed inside the root.
   *
   * This is a NAME derived from the walk that proved containment. Anything that goes on to read
   * bytes must use the walk's own handle instead, because a name can be redirected the moment it is
   * returned.
   */
  readonly absolute: string;
}

/**
 * What a person's save carries to the service: the whole new text and the version it was made from. The route has already
 * parsed and bounded it.
 */
export interface FsSaveInput {
  readonly content: string;
  readonly version: string;
}
