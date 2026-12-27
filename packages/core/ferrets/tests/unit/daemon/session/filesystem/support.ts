import { posix } from 'node:path';
import type { PinOptions } from '@ferretry/kernel/contract';
import {
  type ByteWindow,
  type ComponentIdentity,
  type DiffSide,
  FsError,
  type HeadBlob,
  type HeadEntry,
  type PinnedDirectoryEntry,
  type PinnedFileKind,
  type PinnedFileProbe,
  type PinnedListing,
  type PinnedOpenOptions,
  type PinnedRoot,
  type PinnedTarget,
  type ReadTarget,
  type RenderedDiff,
  type SessionChangesView,
  type SessionFileList,
  type SessionGit,
  type SessionRepoInfo,
  type SessionRootPinner,
  type SpawnBudget,
  type WorkBudget,
  withinFolder,
} from '../../../../../daemon/lib/session/filesystem/index.ts';

/**
 * Programmable stand-ins for the two capabilities the working-tree viewer needs.
 *
 * These exist to test the DOMAIN's gate orchestration — which paths are gated, in what order, and what a
 * refusal from either side of the walk does — with a tree that can be swapped mid-request on demand rather
 * than by winning a race. They deliberately do NOT re-implement the containment walk: whether an interior
 * symlink is actually refused is a question about the kernel, and it is answered by the integration tests
 * against the real procfs pinner. A green run here says nothing about containment, and is not meant to.
 */

export const FAKE_ROOT = '/pinned/root';
export const FAKE_POLICY_CWD = '/proc/self/fd/7';
export const FAKE_MTIME = '2026-08-01T00:00:00.000Z';

/** One node of the fake tree, addressed by its root-relative path (`''` is the root). */
export interface FakeNode {
  readonly type?: 'file' | 'dir' | 'other';
  readonly bytes?: Uint8Array;
  /** Overrides the size derived from `bytes`, which is how a `tooLarge` view is provoked. */
  readonly size?: number;
  readonly mtime?: string;
  readonly mode?: number;
  /** How many names the file has; absent is one. */
  readonly links?: number;
  /** The canonical path the walk reports, when it must differ from the requested one. */
  readonly canonical?: string;
  readonly identities?: readonly ComponentIdentity[];
  readonly entries?: readonly PinnedDirectoryEntry[];
  readonly truncated?: boolean;
  /** Raised when the directory is enumerated rather than when it is opened, so an open can succeed and a listing fail. */
  readonly listError?: Error;
  /** Raised instead of opening, so a test can stage any refusal the real walk can produce. */
  readonly error?: Error;
}

export type FakeTree = Map<string, FakeNode>;

/** Every component of `rel` gets a distinct identity, with the root first. */
function identitiesFor(rel: string): readonly ComponentIdentity[] {
  const depth = rel === '' ? 0 : rel.split('/').length;
  return Array.from({ length: depth + 1 }, (_unused, index) => ({
    dev: 1n,
    ino: BigInt(100 + index),
    ctimeNs: 1_000_000_000n,
    mode: 0o40755,
  }));
}

class FakePinnedTarget implements PinnedTarget {
  closed = false;
  readonly readCalls: number[] = [];
  /** Every read this target served: how many bytes it handed back and whether it was asked for a span. */
  readonly reads: { readonly bytes: number; readonly window: ByteWindow | undefined }[] = [];

  constructor(
    readonly metadata: PinnedTarget['metadata'],
    readonly canonical: string,
    readonly identities: readonly ComponentIdentity[],
    private readonly bytes: Uint8Array,
    private readonly listing: PinnedListing,
    private readonly listError?: Error,
  ) {}

  async read(maxBytes: number, window?: ByteWindow): Promise<Uint8Array | undefined> {
    this.readCalls.push(maxBytes);
    if (this.metadata.size > maxBytes) return undefined;
    const served = window === undefined ? this.bytes : this.bytes.subarray(window.start, window.start + window.length);
    this.reads.push({ bytes: served.byteLength, window });
    return served;
  }

  async restat(): Promise<ReadTarget> {
    const identity = this.identities.at(-1) as ComponentIdentity;
    return { identity, size: this.metadata.size, mtime: this.metadata.mtime };
  }

  /**
   * The real enumeration stops where a spent budget finds it and says `truncated`; so does this one.
   *
   * Checked per entry rather than once, because the property under test is that a directory of many
   * children is abandoned from the INSIDE rather than after every one of them has been classified.
   */
  async list(maxEntries: number, budget?: WorkBudget): Promise<PinnedListing> {
    if (this.listError) throw this.listError;
    const entries: PinnedDirectoryEntry[] = [];
    for (const entry of this.listing.entries.slice(0, maxEntries)) {
      if (budget?.expired() === true) return { entries, truncated: true };
      entries.push(entry);
    }
    return { entries, truncated: this.listing.truncated };
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

export interface FakeRootOptions {
  readonly rootReal?: string;
  readonly tree?: FakeTree;
  /** Raised by `pin`. Typed as `Error` so a test can also stage a NON-domain failure and prove a route
   *  reports it as a server fault rather than as the client's mistake. */
  readonly pinError?: Error;
  /**
   * Called before each `open` resolves, with the path and how many times it has now been opened.
   *
   * This is the deterministic swap: a test mutates the tree from here, so the SECOND walk — the one the
   * domain performs to bind Git's verdict to the descriptor — sees a different object.
   */
  readonly onOpen?: (rel: string, attempt: number, tree: FakeTree) => void;
  /** Raised by every probe `classify`, so a test can stage a probe that cannot answer at all. */
  readonly probeError?: Error;
  /**
   * The state home this fake world keeps, standing in for the kernel's fence (`HeldRoot.fenced` and the agent pin's
   * refusals): absolute home names, and the identities of the home and its pinned key paths. Unset, nothing is fenced.
   */
  readonly fence?: FakeFence;
}

export interface FakeFence {
  readonly homes: readonly string[];
  readonly identities: readonly { readonly dev: bigint; readonly ino: bigint }[];
}

const NO_FENCE: FakeFence = { homes: [], identities: [] };

/** The parent of a root-relative name; `''` is the root. */
const parentOf = (rel: string): string => {
  const parent = posix.dirname(rel);
  return parent === '.' ? '' : parent;
};

class FakePinnedRoot implements PinnedRoot {
  readonly opens: string[] = [];
  readonly targets: FakePinnedTarget[] = [];
  closed = false;
  private readonly attempts = new Map<string, number>();

  constructor(
    readonly rootReal: string,
    private readonly tree: FakeTree,
    private readonly onOpen: FakeRootOptions['onOpen'],
    private readonly probeError?: Error,
    private readonly fence: FakeFence = NO_FENCE,
    /** An agent's pin (the kernel's default): every walk and probe beneath the root is fenced, as the kernel's is. */
    private readonly walkFenced = false,
  ) {}

  private byName(rel: string): boolean {
    const named = rel === '' ? this.rootReal : posix.join(this.rootReal, rel);
    return this.fence.homes.some(home => withinFolder(home, named));
  }

  private byIdentity(identities: readonly ComponentIdentity[] | undefined): boolean {
    return (identities ?? []).some(entry =>
      this.fence.identities.some(held => held.dev === entry.dev && held.ino === entry.ino),
    );
  }

  /** The nearest folder at or above `folder` that the tree holds, by identity — the kernel's folder walk. */
  private folderFenced(folder: string): boolean {
    const node = this.tree.get(folder);
    if (node === undefined) return folder === '' ? false : this.folderFenced(parentOf(folder));
    return this.byIdentity(node.identities ?? identitiesFor(folder));
  }

  /** The kernel's `HeldRoot.fenced`, over the fake tree. */
  async fenced(rels: readonly string[]): Promise<readonly boolean[]> {
    this.verdicts.push([...rels]);
    return rels.map(
      rel =>
        this.byName(rel) ||
        this.folderFenced(parentOf(rel)) ||
        (this.tree.get(rel)?.identities !== undefined && this.byIdentity(this.tree.get(rel)?.identities)),
    );
  }

  /** Every batch the verdict was asked, in order. */
  readonly verdicts: string[][] = [];

  get policyCwd(): string {
    return FAKE_POLICY_CWD;
  }

  async open(rel: string, _options: PinnedOpenOptions = {}): Promise<PinnedTarget> {
    const attempt = (this.attempts.get(rel) ?? 0) + 1;
    this.attempts.set(rel, attempt);
    this.opens.push(rel);
    this.onOpen?.(rel, attempt, this.tree);

    if (this.walkFenced && this.byName(rel)) throw new FsError('denied', 'that path is inside the state home');
    const node = this.tree.get(rel);
    if (node === undefined) throw new FsError('not_found', `no such path: ${rel}`);
    if (node.error) throw node.error;
    if (this.walkFenced && this.byIdentity(node.identities ?? identitiesFor(rel)))
      throw new FsError('denied', 'that path is inside the state home');
    if (this.walkFenced && (node.type ?? 'file') === 'file' && (node.links ?? 1) > 1)
      throw new FsError('denied', 'that file has more than one name');

    const bytes = node.bytes ?? new Uint8Array();
    const target = new FakePinnedTarget(
      {
        type: node.type ?? 'file',
        size: node.size ?? bytes.byteLength,
        mtime: node.mtime ?? FAKE_MTIME,
        mode: node.mode ?? 0o100644,
        ...(node.links === undefined ? {} : { links: node.links }),
      },
      node.canonical ?? rel,
      node.identities ?? identitiesFor(rel),
      bytes,
      { entries: node.entries ?? [], truncated: node.truncated ?? false },
      node.listError,
    );
    this.targets.push(target);
    return target;
  }

  /**
   * A probe answered through this root's own `open`, so every existing observation — `opens`, `onOpen`,
   * every target closed — still describes what an index asked. The budget is asked once per name, before
   * it, exactly as the port promises.
   */
  probe(): PinnedFileProbe {
    const probe = {
      classify: async (rels: readonly string[], budget?: WorkBudget): Promise<readonly PinnedFileKind[]> => {
        this.probeBatches.push([...rels]);
        if (this.probeError) throw this.probeError;
        const kinds: PinnedFileKind[] = [];
        for (const rel of rels) {
          if (budget?.expired() === true) break;
          // The kernel's agent probe: a name in the home, by name or by its folder's identity, is not walked.
          if (this.walkFenced && (this.byName(rel) || this.folderFenced(parentOf(rel)))) {
            kinds.push('unsupported');
            continue;
          }
          let target: PinnedTarget;
          try {
            target = await this.open(rel);
          } catch (error) {
            kinds.push(
              error instanceof FsError &&
                ['not_found', 'not_a_directory', 'not_a_file', 'escapes_root'].includes(error.code)
                ? 'unsupported'
                : 'unreadable',
            );
            continue;
          }
          kinds.push(target.metadata.type === 'file' && target.canonical === rel ? 'file' : 'unsupported');
          await target.close();
        }
        return kinds;
      },
      close: async (): Promise<void> => {
        this.probesClosed += 1;
      },
    };
    this.probesOpened += 1;
    return probe;
  }

  readonly probeBatches: string[][] = [];
  probesOpened = 0;
  probesClosed = 0;

  async close(): Promise<void> {
    this.closed = true;
  }
}

export class FakeRootPinner implements SessionRootPinner {
  readonly pinnedCwds: string[] = [];
  /** The options each pin was taken with, in order. */
  readonly pinOptions: (PinOptions | undefined)[] = [];
  readonly roots: FakePinnedRoot[] = [];

  constructor(private readonly options: FakeRootOptions = {}) {}

  async pin(cwd: string, options?: PinOptions): Promise<PinnedRoot> {
    this.pinnedCwds.push(cwd);
    this.pinOptions.push(options);
    if (this.options.pinError) throw this.options.pinError;
    const root = new FakePinnedRoot(
      this.options.rootReal ?? FAKE_ROOT,
      this.options.tree ?? new Map(),
      this.options.onOpen,
      this.options.probeError,
      this.options.fence,
      this.options.fence !== undefined && options?.fence !== 'none',
    );
    this.roots.push(root);
    return root;
  }

  /** The most recent pin, for asserting that a request closed what it opened. */
  get lastRoot(): FakePinnedRoot {
    const root = this.roots.at(-1);
    if (root === undefined) throw new Error('nothing has been pinned yet');
    return root;
  }
}

export interface SessionGitScript {
  readonly repoInfo?: (cwd: string) => SessionRepoInfo;
  /** May throw, which is how a repository Git cannot answer for is staged. */
  readonly listFiles?: (cwd: string, maxBytes: number) => SessionFileList;
  /** `call` counts from one, so a test can make a path become ignored between two verdicts; `below` is the folder whose repository is asked. */
  readonly ignoredPaths?: (
    cwd: string,
    rels: readonly string[],
    call: number,
    noIndex: boolean,
    below?: string,
  ) => ReadonlySet<string>;
  readonly isTracked?: (cwd: string, rel: string) => boolean | Promise<boolean>;
  readonly changes?: (cwd: string) => SessionChangesView;
  readonly ignoreRule?: (cwd: string, rels: readonly string[]) => string | undefined;
  readonly headEntry?: (cwd: string, rel: string, maxBytes: number) => HeadEntry | undefined;
  readonly readHeadBlob?: (cwd: string, rel: string, maxBytes: number) => HeadBlob | undefined;
  readonly diffSnapshots?: (rel: string, oldSide: DiffSide | undefined, newSide: DiffSide | undefined) => RenderedDiff;
}

const IN_REPO: SessionRepoInfo = { repo: true, root: FAKE_ROOT, prefix: '', hasHead: true };

export class FakeSessionGit implements SessionGit {
  readonly ignoreCalls: Array<{
    readonly cwd: string;
    readonly rels: readonly string[];
    readonly noIndex?: boolean;
    readonly below?: string;
  }> = [];
  readonly diffCalls: Array<{
    readonly rel: string;
    readonly oldSide: DiffSide | undefined;
    readonly newSide: DiffSide | undefined;
  }> = [];
  readonly listCalls: Array<{ readonly cwd: string; readonly maxBytes: number; readonly remainingMs?: number }> = [];
  readonly repoInfoCalls: Array<{ readonly cwd: string; readonly remainingMs?: number }> = [];
  readonly cwds: string[] = [];

  constructor(private readonly script: SessionGitScript = {}) {}

  async repoInfo(cwd: string, budget?: SpawnBudget): Promise<SessionRepoInfo> {
    this.cwds.push(cwd);
    const info = this.script.repoInfo?.(cwd) ?? IN_REPO;
    // Read AFTER the script, mirroring the real adapter: what is left is consulted when it is about to
    // start its SECOND command, by which time a caller may already have hung up.
    this.repoInfoCalls.push({ cwd, ...(budget === undefined ? {} : { remainingMs: budget.remainingMs() }) });
    return info;
  }

  async listFiles(cwd: string, maxBytes: number, budget?: SpawnBudget): Promise<SessionFileList> {
    this.listCalls.push({ cwd, maxBytes, ...(budget === undefined ? {} : { remainingMs: budget.remainingMs() }) });
    return this.script.listFiles?.(cwd, maxBytes) ?? { paths: [], truncated: false };
  }

  async ignoredPaths(
    cwd: string,
    rels: readonly string[],
    options?: { readonly noIndex?: true; readonly below?: string },
  ): Promise<ReadonlySet<string>> {
    const noIndex = options?.noIndex === true;
    this.ignoreCalls.push({ cwd, rels, noIndex, ...(options?.below === undefined ? {} : { below: options.below }) });
    return this.script.ignoredPaths?.(cwd, rels, this.ignoreCalls.length, noIndex, options?.below) ?? new Set();
  }

  async ignoreRule(cwd: string, rels: readonly string[]): Promise<string | undefined> {
    return this.script.ignoreRule?.(cwd, rels);
  }

  async isTracked(cwd: string, rel: string): Promise<boolean> {
    return (await this.script.isTracked?.(cwd, rel)) ?? false;
  }

  async changes(cwd: string): Promise<SessionChangesView> {
    this.cwds.push(cwd);
    return this.script.changes?.(cwd) ?? { repo: true, changes: [] };
  }

  async headEntry(cwd: string, rel: string, maxBytes: number): Promise<HeadEntry | undefined> {
    return this.script.headEntry?.(cwd, rel, maxBytes);
  }

  async readHeadBlob(cwd: string, rel: string, maxBytes: number): Promise<HeadBlob | undefined> {
    return this.script.readHeadBlob?.(cwd, rel, maxBytes);
  }

  async diffSnapshots(
    rel: string,
    oldSide: DiffSide | undefined,
    newSide: DiffSide | undefined,
  ): Promise<RenderedDiff> {
    this.diffCalls.push({ rel, oldSide, newSide });
    return this.script.diffSnapshots?.(rel, oldSide, newSide) ?? { diff: '', truncated: false };
  }
}

/** A directory node holding the given children. */
export function directory(entries: readonly PinnedDirectoryEntry[], truncated = false): FakeNode {
  return { type: 'dir', entries, truncated };
}

/** A regular file node holding the given text. */
export function textFile(content: string, overrides: Partial<FakeNode> = {}): FakeNode {
  return { type: 'file', bytes: new TextEncoder().encode(content), ...overrides };
}

/** A tree built from `[path, node]` pairs, always including the root directory. */
export function treeOf(...nodes: readonly (readonly [string, FakeNode])[]): FakeTree {
  const tree: FakeTree = new Map([['', directory([])]]);
  for (const [rel, node] of nodes) tree.set(rel, node);
  return tree;
}
