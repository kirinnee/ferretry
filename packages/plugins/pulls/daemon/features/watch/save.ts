import type { ConfigWriteOutcome } from '@ferretry/kernel/contract';
import {
  nextSetting,
  type ProjectWatchSetting,
  PullsConfigDef,
  type PullsConfig,
  type WatchPatch,
} from '../../../contract/index.ts';
import type { ConfigDoor } from './config-door.ts';

export const PULLS_FILE = 'config/pulls.yaml';
/** How many times a save is tried again over an edit that landed between its read and its write. */
const WRITE_TRIES = 3;

export type Saved =
  | { readonly kind: 'damaged' }
  | { readonly kind: 'busy' }
  | {
      readonly kind: 'done';
      readonly next: ProjectWatchSetting;
      readonly written: Exclude<ConfigWriteOutcome, { kind: 'conflict' }>;
    };

/**
 * Puts one project's change into the file, on top of the file's CURRENT version and pinned to it (`ifMatch`), so two
 * saves of different projects never undo each other: a write that finds the file moved reads again and tries again (at
 * most {@link WRITE_TRIES}). A file that does not check is never written over.
 */
export async function saveProjectSetting(
  door: ConfigDoor,
  config: () => PullsConfig | undefined,
  project: string,
  patch: WatchPatch,
): Promise<Saved> {
  for (let attempt = 0; attempt < WRITE_TRIES; attempt++) {
    // The etag is read FIRST (it reloads a disk that moved), so what is read after it is never older than it.
    const etag = await door.etag(PullsConfigDef);
    if (door.state(PullsConfigDef).state === 'invalid') return { kind: 'damaged' };
    const current = config();
    // Only what the patch names changes: a notify-only patch keeps the stored watch (absent stays the default).
    const next = nextSetting(current?.projects[project], patch);
    const written = await door.write(
      PullsConfigDef,
      undefined,
      { patch: { projects: { ...(current?.projects ?? {}), [project]: next } } },
      { ifMatch: etag },
    );
    if (written.kind !== 'conflict') return { kind: 'done', next, written };
  }
  return { kind: 'busy' };
}
