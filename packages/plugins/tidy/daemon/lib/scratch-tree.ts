import type { FencedPath } from '@ferretry/kernel/contract';
import type { ScratchFolders, ScratchLstat } from './scratch-folders.ts';
import type { ScratchEntry } from '../../contract/index.ts';

export interface ScratchTree {
  readonly bytes: number;
  readonly newestMtimeMs: number | undefined;
  readonly newestFileMtimeMs: number | undefined;
  readonly kind: ScratchEntry['kind'];
  readonly gitWorktree: boolean;
}
const unknown = (kind: ScratchTree['kind']): ScratchTree => ({
  bytes: 0,
  newestMtimeMs: undefined,
  newestFileMtimeMs: undefined,
  kind,
  gitWorktree: true,
});

/** Whole entry names: a nested trash belongs to its existing owner just like a checkout or quarantine. */
export const protectedScratchName = (name: string): boolean =>
  ['.git', '.fy-trash'].includes(name.toLowerCase()) || name.toLowerCase().startsWith('.fy-remove-');

/** Never follows links. Unknown descendants protect the whole entry, as do Core's checkout/quarantine markers. */
export async function inspectScratchTree(folders: ScratchFolders, at: FencedPath): Promise<ScratchTree> {
  let info: ScratchLstat | undefined;
  try {
    info = await folders.lstat(at);
  } catch {
    return unknown('file');
  }
  if (info === undefined || info.kind === 'other') return unknown('file');
  const modified = Date.parse(info.modified);
  if (!Number.isFinite(modified)) return unknown(info.kind);
  if (info.kind !== 'directory')
    return {
      bytes: info.kind === 'symlink' ? 0 : info.size,
      newestMtimeMs: modified,
      newestFileMtimeMs: modified,
      kind: info.kind,
      gitWorktree: false,
    };
  let names: readonly string[];
  try {
    names = await folders.list(at);
  } catch {
    return unknown('directory');
  }
  let bytes = info.size,
    newest = modified,
    newestFile: number | undefined;
  let gitWorktree = names.some(protectedScratchName);
  for (const name of names) {
    const child = folders.resolve(`${at}/${name}`);
    if (!child.ok) return unknown('directory');
    const inner = await inspectScratchTree(folders, child.value);
    bytes += inner.bytes;
    newest = Math.max(newest, inner.newestMtimeMs ?? 0);
    if (inner.newestFileMtimeMs !== undefined) newestFile = Math.max(newestFile ?? 0, inner.newestFileMtimeMs);
    gitWorktree ||= inner.gitWorktree;
  }
  return { bytes, newestMtimeMs: newest, newestFileMtimeMs: newestFile, kind: 'directory', gitWorktree };
}
