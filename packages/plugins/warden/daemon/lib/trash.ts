/**
 * The disk guard's one acting piece: clear the leftovers of stopped ferrets into a 7-day trash, purge what stayed its
 * 7 days, and say whether new starts should wait for the disk.
 *
 * WHAT IT NEVER DOES. It never deletes work: a folder goes to the trash only when `leftovers.ts` says every fact is
 * known and safe (clean, every commit on a remote or merged, no live ferret, shell or half-done git operation), and a
 * move is a rename that `restore` undoes for 7 days. The folder is read AGAIN right before it moves, and a folder that
 * is no longer the one judged (a different commit, a new change, a new owner) stays. Every failure of a read, a move
 * or a purge leaves the folder where it is and is reported, never thrown: one bad folder must not stop the rest, and
 * must not stop a sweep that would have held starts.
 *
 * Pure of IO: the disk, the folders, the trash and the clock are all injected.
 */

import {
  diskPressure,
  trashExpired,
  tempFolderVerdict,
  workFolderVerdict,
  type DiskPressure,
  type FolderRefusal,
  type FolderVerdict,
} from './leftovers.ts';
import type { WardenFolderPort, WardenTrashEntry, WardenTrashPort } from './ports.ts';

/** The most folders one sweep moves. A machine with thousands of leftovers is cleared over several sweeps, not in one burst. */
const MOVES_PER_SWEEP = 25;

export type DiskGuardResult =
  | { readonly outcome: 'trashed'; readonly entry: WardenTrashEntry }
  | { readonly outcome: 'kept'; readonly refusal: FolderRefusal | 'changed-since-looked' | 'gone' }
  /** A read or a move threw. The folder is where it was. */
  | { readonly outcome: 'failed'; readonly error: string }
  | { readonly outcome: 'purged'; readonly entry: WardenTrashEntry }
  | { readonly outcome: 'purge-failed'; readonly entry: WardenTrashEntry; readonly error: string };

export interface DiskGuardRecord {
  readonly path: string;
  readonly kind: 'work' | 'temp' | 'trash';
  readonly result: DiskGuardResult;
}

export interface DiskGuardSweep {
  readonly pressure: DiskPressure;
  /** Whether new starts should wait: the disk is nearly full. */
  readonly startsHeld: boolean;
  /** Folders moved, kept for a stated reason, failed, and trash purged. Folders that were fine and listed nowhere are not here. */
  readonly records: readonly DiskGuardRecord[];
  /** Folders left because the cap of one sweep was reached; the next sweep takes them. */
  readonly deferred: number;
  /** The folders counted and left alone on the first look, by the reason each stays: "counted first". */
  readonly leftAlone: Partial<Record<FolderRefusal, number>>;
}

const sentence = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export interface WardenDiskGuardDeps {
  readonly folders: WardenFolderPort;
  readonly trash: WardenTrashPort;
  readonly nowMs: () => number;
  readonly instant: (ms: number) => string;
}

export class WardenDiskGuard {
  constructor(private readonly deps: WardenDiskGuardDeps) {}

  /** Whether new starts should wait for the disk, without clearing anything. A reading that fails is "no". */
  async startsHeld(): Promise<boolean> {
    return (await this.readPressure()) === 'hold';
  }

  /** Puts a trashed folder back. */
  restore(id: string): Promise<'restored' | 'path-taken' | 'missing'> {
    return this.deps.trash.restore(id);
  }

  async sweep(): Promise<DiskGuardSweep> {
    const records: DiskGuardRecord[] = [];
    const nowMs = this.deps.nowMs();
    const pressure = await this.readPressure();
    await this.purgeExpired(nowMs, records);
    let moves = 0;
    let deferred = 0;
    const leftAlone: Partial<Record<FolderRefusal, number>> = {};
    const count = (verdict: FolderVerdict): boolean => {
      if (!verdict.trash) leftAlone[verdict.refusal] = (leftAlone[verdict.refusal] ?? 0) + 1;
      return verdict.trash;
    };
    const room = (): boolean => moves < MOVES_PER_SWEEP;

    for (const listed of await this.listOr(() => this.deps.folders.workFolders(), records, 'work')) {
      // Only a folder that could already go is worth a second read; the rest are counted, not recorded one by one.
      if (!count(workFolderVerdict(listed, pressure, nowMs))) continue;
      if (!room()) {
        deferred += 1;
        continue;
      }
      moves += 1;
      const result = await this.moveWorkFolder(listed.path, listed.head, pressure);
      records.push({ path: listed.path, kind: 'work', result });
    }

    if (pressure !== 'ok') {
      for (const listed of await this.listOr(() => this.deps.folders.tempFolders(), records, 'temp')) {
        if (!count(tempFolderVerdict(listed, pressure, nowMs))) continue;
        if (!room()) {
          deferred += 1;
          continue;
        }
        moves += 1;
        records.push({ path: listed.path, kind: 'temp', result: await this.moveTempFolder(listed.path, pressure) });
      }
    }
    return { pressure, startsHeld: pressure === 'hold', records, deferred, leftAlone };
  }

  private async readPressure(): Promise<DiskPressure> {
    try {
      return diskPressure(await this.deps.folders.freeFraction());
    } catch {
      return 'ok';
    }
  }

  /** A listing that fails is one failed record and an empty list: nothing is cleared on a read that did not work. */
  private async listOr<T>(
    list: () => Promise<readonly T[]>,
    records: DiskGuardRecord[],
    kind: 'work' | 'temp',
  ): Promise<readonly T[]> {
    try {
      return await list();
    } catch (error) {
      records.push({ path: `(${kind} folders)`, kind, result: { outcome: 'failed', error: sentence(error) } });
      return [];
    }
  }

  private async purgeExpired(nowMs: number, records: DiskGuardRecord[]): Promise<void> {
    let entries: readonly WardenTrashEntry[];
    try {
      entries = await this.deps.trash.list();
    } catch (error) {
      records.push({ path: '(trash)', kind: 'trash', result: { outcome: 'failed', error: sentence(error) } });
      return;
    }
    for (const entry of entries) {
      if (!trashExpired(entry.trashedAt, nowMs)) continue;
      try {
        await this.deps.trash.purge(entry.id);
        records.push({ path: entry.originalPath, kind: 'trash', result: { outcome: 'purged', entry } });
      } catch (error) {
        records.push({
          path: entry.originalPath,
          kind: 'trash',
          result: { outcome: 'purge-failed', entry, error: sentence(error) },
        });
      }
    }
  }

  private async moveWorkFolder(
    path: string,
    judgedHead: string | undefined,
    pressure: DiskPressure,
  ): Promise<DiskGuardResult> {
    try {
      const again = await this.deps.folders.inspectWorkFolder(path);
      if (again === undefined) return { outcome: 'kept', refusal: 'gone' };
      const verdict = workFolderVerdict(again, pressure, this.deps.nowMs());
      // No head on either read means the commit cannot be proved the same one: it stays.
      if (!verdict.trash || again.head === undefined || again.head !== judgedHead || again.path !== path) {
        return { outcome: 'kept', refusal: verdict.trash ? 'changed-since-looked' : verdict.refusal };
      }
      return await this.move(path, 'work', verdict);
    } catch (error) {
      return { outcome: 'failed', error: sentence(error) };
    }
  }

  private async moveTempFolder(path: string, pressure: DiskPressure): Promise<DiskGuardResult> {
    try {
      const again = await this.deps.folders.inspectTempFolder(path);
      if (again === undefined) return { outcome: 'kept', refusal: 'gone' };
      const verdict = tempFolderVerdict(again, pressure, this.deps.nowMs());
      if (!verdict.trash || again.path !== path) {
        return { outcome: 'kept', refusal: verdict.trash ? 'changed-since-looked' : verdict.refusal };
      }
      return await this.move(path, 'temp', verdict);
    } catch (error) {
      return { outcome: 'failed', error: sentence(error) };
    }
  }

  private async move(path: string, kind: 'work' | 'temp', verdict: FolderVerdict): Promise<DiskGuardResult> {
    const because = verdict.trash ? BECAUSE[verdict.because] : '';
    const entry = await this.deps.trash.move(path, {
      originalPath: path,
      kind,
      trashedAt: this.deps.instant(this.deps.nowMs()),
      because,
    });
    return { outcome: 'trashed', entry };
  }
}

const BECAUSE = {
  merged: 'clean, every commit already merged, and its ferret ended',
  'pushed-and-old':
    'clean, every commit on a remote branch, and its ferret ended over 7 days ago while the disk was short',
  'unused-temp': 'a Ferretry temp folder nobody was using, cleared while the disk was short',
} as const;
