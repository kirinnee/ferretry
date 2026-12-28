import { basename, dirname } from 'node:path';
import type { StateFileDef } from '../../contract/index.ts';
import { isScratchOf } from './atomic-file.ts';
import type { HostDirEntry, HostFileInfo, HostFs } from './host-fs.ts';

/**
 * How much older than this start a scratch file must be. A write takes well under a second, but the client writes state from its
 * own process too, also while a daemon starts: its scratch file is renamed a moment later and is nobody's leftover.
 */
const LEFT_FOR_MS = 10 * 60_000;

/** The one-file stores that are replaced through a scratch file. SQLite writes its own files, and a tree is not ours to read. */
const REPLACED_WHOLE: ReadonlySet<StateFileDef['store']> = new Set(['json', 'jsonl', 'secret']);

export interface LeftoverScratchOptions {
  /** The plugin's own state folder. */
  readonly root: string;
  readonly files: readonly StateFileDef[];
  readonly fs: Pick<HostFs, 'list' | 'info' | 'removeFile'>;
  readonly startedAtMs: number;
}

/**
 * Removes what a hard stop between the scratch file and the rename left beside a state file, and answers the removed names. It can
 * touch ONLY a file for which all of this holds:
 *
 *  - it stands in the folder of a single state file this plugin declares (never in a collection, a tree or a config folder);
 *  - it is named exactly as our own writer names the scratch file of THAT file: `.<file>.<16 hex digits>.tmp`;
 *  - it is an ordinary file, not a link and not a folder;
 *  - it was last written AND last changed ten minutes or more before this start, so no running write owns it;
 *  - the state file itself is there. Without it the scratch file may be all there is, and it stays.
 *
 * Nothing is read from it: a scratch file was never acknowledged to anybody, and the state file is whole without it.
 */
export async function removeLeftoverScratch(options: LeftoverScratchOptions): Promise<readonly string[]> {
  const { root, files, fs } = options;
  const before = options.startedAtMs - LEFT_FOR_MS;
  const listed = new Map<string, readonly HostDirEntry[]>();
  const removed: string[] = [];
  for (const def of files) {
    if (def.path.includes('*') || !REPLACED_WHOLE.has(def.store)) continue;
    const path = `${root}/${def.path}`;
    const folder = dirname(path);
    const entries = listed.get(folder) ?? (await fs.list(folder));
    listed.set(folder, entries);
    const ours = entries.filter(entry => entry.regularFile && isScratchOf(entry.name, basename(path)));
    if (ours.length === 0 || (await fs.info(path))?.regularFile !== true) continue;
    for (const { name } of ours) {
      const found = await fs.info(`${folder}/${name}`);
      if (found === undefined || !untouchedSince(found, before)) continue;
      await fs.removeFile(`${folder}/${name}`);
      removed.push(name);
    }
  }
  return removed;
}

/** Whether this is an ordinary file nobody wrote, renamed or copied since. The change time cannot be set back by hand. */
function untouchedSince(info: HostFileInfo, before: number): boolean {
  if (!info.regularFile || info.symlink === true) return false;
  const changed = info.changedAtNs === undefined ? info.modifiedAtMs : Number(info.changedAtNs) / 1_000_000;
  return info.modifiedAtMs <= before && changed <= before;
}
