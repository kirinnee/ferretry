import type { ScratchDocument } from '../../../contract/state.ts';

/** What the registry knows about one ferret, as the ownership proof reads it: nothing else is consulted. */
export interface OwnerFact {
  readonly id: string;
  readonly folder: string | undefined;
  readonly state: string;
  readonly endedAtMs: number | undefined;
  readonly mode: string | undefined;
  readonly birth: string | undefined;
  readonly machine: string | undefined;
  readonly conversation: string | undefined;
  /** The conversation existed before the ferret did: its folder is not the ferret's. */
  readonly adopted: boolean;
  /** In the lineage index's archive: not pinned, on no task and no open agenda item. */
  readonly archived: boolean;
}
/** `complete: false` means some ferret could not be read; nothing is then proved. */
export interface ScratchRoster {
  readonly complete: boolean;
  readonly facts: readonly OwnerFact[];
}
export interface ScratchLook {
  readonly kind: 'directory' | 'other' | 'missing';
  /** `device:inode` of a directory. */
  readonly identity?: string;
}
export type ScratchScan =
  | { readonly ok: true; readonly newestMs: number }
  | { readonly ok: false; readonly reason: string };

/** The disk, through the kernel's narrow `scratch` root and nothing else. */
export interface ScratchDisk {
  look(path: string): Promise<ScratchLook>;
  /** Looks through the whole unit without following a link: refuses a `.git` anywhere, a unit too big to look through, or an unreadable folder. */
  scan(path: string): Promise<ScratchScan>;
  /** Exclusive, identity-bound rename; `veto` runs just before it and `permit` (synchronous) is the last thing before the system call. */
  move(from: string, to: string, identity: string, veto: () => Promise<void>, permit: () => void): Promise<void>;
  /** Puts a held unit back under its own name, exclusively. */
  put(from: string, to: string, identity: string): Promise<void>;
  remove(
    path: string,
    identity: string,
    hooks: {
      readonly beforeDelete: () => Promise<void>;
      readonly afterDelete: (relative: string) => Promise<void>;
      readonly permit: () => void;
      readonly resumed: boolean;
    },
  ): Promise<'deleted' | 'already_missing'>;
}
export interface ScratchRegistry {
  read(): Promise<ScratchDocument>;
  write(mutate: (current: ScratchDocument) => ScratchDocument): Promise<void>;
}
