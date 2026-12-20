/** In-memory stand-ins for the sweep's world: a worktrees root with links, and a clock. */
import type { FencedPath, RootHandle, RootIdentity } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import { err, ok } from '@ferretry/std';
import type { ScratchFolders, ScratchLstat } from '../../daemon/lib/scratch-folders.ts';
import { ScratchTrash } from '../../daemon/lib/scratch-trash.ts';
import type { Housekeeping } from '../../contract/index.ts';

export const ROOT = '/wt';
export const HOUR = 3_600_000;
export const NOW = Date.parse('2026-11-07T12:00:00.000Z');
export const at = (ms: number): Instant => new Date(ms).toISOString() as Instant;

interface Node {
  identity?: RootIdentity;
  kind: ScratchLstat['kind'];
  size: number;
  mtimeMs: number;
}

/** A worktrees root as a path -> node map. `lstat` is the leaf not followed; `remove` unlinks a link, never its target. */
export class MemoryFolders implements ScratchFolders {
  readonly nodes = new Map<string, Node>();
  readonly removed: string[] = [];
  readonly moves: string[] = [];
  private sequence = 0;
  lstat: (path: FencedPath) => Promise<ScratchLstat | undefined>;

  constructor() {
    this.nodes.set(ROOT, { kind: 'directory', size: 0, mtimeMs: NOW });
    this.lstat = path => this.#lstat(path);
  }

  dir(path: string, mtimeMs = NOW - 100 * HOUR): this {
    this.nodes.set(path, { kind: 'directory', size: 0, mtimeMs });
    return this;
  }
  file(path: string, size: number, mtimeMs = NOW - 100 * HOUR): this {
    this.nodes.set(path, { kind: 'file', size, mtimeMs });
    return this;
  }
  link(path: string, mtimeMs = NOW - 100 * HOUR): this {
    this.nodes.set(path, { kind: 'symlink', size: 0, mtimeMs });
    return this;
  }

  resolve(relative: string) {
    if (relative.includes('..') || relative.includes('\0')) return err('outside' as const);
    const full = relative === '' ? ROOT : relative.startsWith('/') ? relative : `${ROOT}/${relative}`;
    return full === ROOT || full.startsWith(`${ROOT}/`) ? ok(full as FencedPath) : err('outside' as const);
  }
  async list(path: FencedPath): Promise<readonly string[]> {
    const prefix = `${path}/`;
    return [...this.nodes.keys()]
      .filter(key => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
      .map(key => key.slice(prefix.length))
      .sort();
  }
  async fileIdentity(path: FencedPath): Promise<RootIdentity | undefined> {
    const node = this.nodes.get(path);
    if (node === undefined) return undefined;
    node.identity ??= { device: 1n, inode: BigInt(++this.sequence) };
    return node.identity;
  }
  async makeDirectory(path: FencedPath): Promise<void> {
    if (!this.nodes.has(path)) this.dir(path);
    if (this.nodes.get(path)?.kind !== 'directory') throw new Error('not a directory');
  }
  async syncDirectory(): Promise<void> {}
  async trashRename(
    from: FencedPath,
    to: FencedPath,
    expected: RootIdentity,
    before?: () => Promise<void>,
  ): Promise<void> {
    await before?.();
    const id = await this.fileIdentity(from);
    if (id?.device !== expected.device || id.inode !== expected.inode || this.nodes.has(to)) throw new Error('changed');
    for (const key of [...this.nodes.keys()])
      if (key === from || key.startsWith(`${from}/`)) {
        this.nodes.set(`${to}${key.slice(from.length)}`, this.nodes.get(key)!);
        this.nodes.delete(key);
      }
    this.moves.push(from);
  }
  async remove(path: FencedPath, options?: Parameters<RootHandle['remove']>[1]): Promise<void> {
    const id = await this.fileIdentity(path);
    const expected = options?.expectedIdentity;
    if (expected !== undefined && (id?.device !== expected.device || id.inode !== expected.inode))
      throw new Error('changed');
    for (const key of [...this.nodes.keys()].sort((a, b) => b.length - a.length))
      if (key === path || key.startsWith(`${path}/`)) {
        await options?.beforeDelete?.();
        this.nodes.delete(key);
      }
    this.removed.push(path);
  }
  async #lstat(path: FencedPath): Promise<ScratchLstat | undefined> {
    const node = this.nodes.get(path);
    return node === undefined ? undefined : { kind: node.kind, size: node.size, modified: at(node.mtimeMs) };
  }
}

export function scratchTrash(folders: ScratchFolders, nowMs = () => NOW) {
  let value: Housekeeping = { format: 2, trash: [], reclaimedBytes: 0, reclaimedFerrets: 0 },
    sequence = 0;
  const state = {
    read: async () => structuredClone(value),
    update: async (edit: (current: Housekeeping) => Housekeeping) => {
      value = edit(value);
    },
  };
  const trash = new ScratchTrash({
    folders,
    state,
    nowMs,
    seed: () => String(++sequence),
    inUse: async () => false,
    withFolderLease: async (_folder, run) => await run(),
    cooperate: async () => {},
    monotonicMs: () => 0,
  });
  return { trash, state };
}
