import type { FsEntryType, HeldRoot, PinnedFileKind, PinnedFileProbe, WorkBudget } from '@ferretry/kernel/contract';
import type { FolderPins } from './pins.ts';

/** How many folders are looked at together: each look is a few short disk calls, so several fill the wait of one another. */
const LOOKS_AT_ONCE = 16;

/** How many folders one probe looks at together: four probes of a large repository then keep {@link LOOKS_AT_ONCE} going. */
const LOOKS_OF_ONE_PROBE = 4;

export const below = (real: string, rel: string): string => `${real === '/' ? '' : real}/${rel}`;
export const parentOf = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');

/**
 * Why a folder below the project was not entered: the policy said private, it is on another disk, nothing was proved, or
 * its sign-in look saw only part of its names (`partial`: not proved safe, so skipped and the answer is not whole).
 */
export type Verdict = 'ok' | 'private' | 'device' | 'unreadable' | 'partial' | 'spent';

/** The entries (name to kind) of each folder of one repository whose look saw ALL of them, by its path below the repository. */
type KeptEntries = Map<string, ReadonlyMap<string, FsEntryType>>;

/**
 * The ONE judgment of an ordinary folder below the project folder, shared by the walk and by the folders a Git list names:
 * the shared folder policy (`pins.descendant`: a key store by name or by where it REALLY is, a folder holding a sign-in
 * file) AND the same disk as the project folder (`find -xdev`), read from the held descriptor. Every folder from the held
 * root down is judged, ancestors first, so a private folder closes everything beneath it; each verdict is remembered, so a
 * folder is asked once however many files it holds.
 */
export class Judge {
  /** Kept as promises: folders are looked at several at once, and two that share an ancestor share its one look. */
  private readonly memo = new Map<string, Promise<Verdict>>();
  constructor(
    private readonly pins: FolderPins,
    private readonly device: string,
    private readonly deadline: Pick<WorkBudget, 'expired'>,
  ) {}

  /** `kept` takes what the looks this starts see of their folders' entries (see {@link folderProbe}). */
  async dir(root: HeldRoot, rel: string, kept?: KeptEntries): Promise<Verdict> {
    if (rel === '') return 'ok';
    const real = below(root.rootReal, rel);
    const known = this.memo.get(real);
    if (known !== undefined) return await known;
    const verdict = this.whole(root, rel, kept);
    this.memo.set(real, verdict);
    return await verdict;
  }

  /** The verdict of the folder with everything above it: what closes a folder above closes this one. */
  private async whole(root: HeldRoot, rel: string, kept?: KeptEntries): Promise<Verdict> {
    const above = await this.dir(root, parentOf(rel), kept);
    if (above !== 'ok') return above;
    return this.deadline.expired() ? 'spent' : await this.judge(root, rel, kept);
  }

  /** Judges every folder of `rels`, `atOnce` at a time, so that {@link dir} then answers each from memory. */
  async all(root: HeldRoot, rels: readonly string[], atOnce = LOOKS_AT_ONCE, kept?: KeptEntries): Promise<void> {
    let next = 0;
    const look = async (): Promise<void> => {
      while (next < rels.length && !this.deadline.expired()) await this.dir(root, rels[next++] ?? '', kept);
    };
    await Promise.all(Array.from({ length: Math.min(atOnce, rels.length) }, look));
  }

  private async judge(root: HeldRoot, rel: string, kept?: KeptEntries): Promise<Verdict> {
    const look = await this.pins.below(root, rel);
    if (look.refusal === undefined && look.entries !== undefined) kept?.set(rel, look.entries);
    return look.refusal ?? (look.device === this.device ? 'ok' : 'device');
  }
}

/**
 * `root` (one repository) with probes that ask the disk nothing the folder looks have not asked already. Whether Git's name is
 * a plain file there now is in the entries the sign-in look read from the held folder, so a file is not looked at a second
 * time. What the looks did not settle goes to the root's own probe: a folder that is gone or would not open, one whose look
 * saw only part of its names, and a name the folder does not list in Git's spelling. A name in a folder the policy refused is answered `file` and stays out all the same: the
 * build counts it by the folder's own reason. What the looks saw is dropped with the returned root.
 */
export function answeredByLooks(root: HeldRoot, judge: Judge): HeldRoot {
  const kept: KeptEntries = new Map();
  /** What a folder's look says of the names in it: a kind for each, one kind for all, or nothing settled. */
  const said = async (folder: string): Promise<(name: string) => PinnedFileKind | undefined> => {
    const verdict = await judge.dir(root, folder, kept);
    const entries = kept.get(folder);
    if (verdict === 'unreadable' || (verdict === 'ok' && entries === undefined)) return () => undefined;
    if (verdict !== 'ok') return () => 'file';
    return name => {
      const type = entries?.get(name);
      // Not in the list is not "not there": a disk can hold one name in another spelling than Git's (é as one sign or as two,
      // other capitals), so the disk is asked. Only a name that IS there as something else is settled.
      return type === undefined || type === 'file' ? type : 'unsupported';
    };
  };
  const probe = (): PinnedFileProbe => {
    const disk = root.probe();
    return {
      classify: async (rels, budget) => {
        const folders = [...new Set(rels.map(parentOf))];
        await judge.all(root, folders, LOOKS_OF_ONE_PROBE, kept);
        const sayings = new Map<string, Awaited<ReturnType<typeof said>>>();
        for (const folder of folders) sayings.set(folder, await said(folder));
        const kinds: (PinnedFileKind | undefined)[] = [];
        for (const rel of rels) {
          if (budget?.expired() === true) break;
          const folder = parentOf(rel);
          kinds.push(sayings.get(folder)?.(rel.slice(folder === '' ? 0 : folder.length + 1)));
        }
        const unsettled = rels.slice(0, kinds.length).filter((_rel, at) => kinds[at] === undefined);
        const asked = unsettled.length === 0 ? [] : await disk.classify(unsettled, budget);
        const out: PinnedFileKind[] = [];
        let next = 0;
        for (const kind of kinds) {
          const settled = kind ?? asked[next++];
          // The disk's answer is shorter when the time ran out: this one ends there too, as every probe's does.
          if (settled === undefined) break;
          out.push(settled);
        }
        return out;
      },
      close: () => disk.close(),
    };
  };
  return { ...root, probe };
}
