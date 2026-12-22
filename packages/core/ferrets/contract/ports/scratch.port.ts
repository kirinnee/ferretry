import type { TrashAuthorization } from '../worktree-trash.ts';
import type { ScratchTrashCandidate, ScratchTrashRequest, TrashedScratch } from '../scratch-trash.ts';

/**
 * Claude Code's scratch folders of finished ferrets, through the worktree trash's act and authorization. Warden's alone
 * (see `scratchPortFor`); every member refuses when the machine has no scratch base (Linux only).
 */
export interface ScratchApi {
  /**
   * Remembers the scratch folder each live Claude ferret's transcript names (`s/<id>` can be proved only this way), while it
   * lives. Appends only; nothing is changed on disk. Bounded per call.
   */
  recordScratch?(authorization: TrashAuthorization): Promise<void>;
  /** Folders with ONE proven, ended (7 days), archived owner of this daemon; empty when anything is unproved. */
  scratchTrashCandidates?(): Promise<readonly ScratchTrashCandidate[]>;
  /** Moves one candidate to its held name after every proof is repeated; refuses, changing nothing, on any doubt. */
  trashScratch?(request: ScratchTrashRequest, authorization: TrashAuthorization): Promise<TrashedScratch>;
  listTrashedScratch?(): Promise<readonly TrashedScratch[]>;
  /** Puts a held unit back under its own name; refuses when the name is taken. */
  restoreScratch?(path: string): Promise<void>;
  /**
   * Removes units held longer than a day in one pass; `authorization` is asked before every delete, and the owner's whole proof
   * (and `blessed`, the owners kept right now, read strictly: a read that throws keeps everything) is repeated before the first
   * delete and every second after. An owner running again or blessed gets its folder put back; anything unknown keeps it.
   */
  purgeScratch?(authorization: TrashAuthorization, blessed?: () => Promise<ReadonlySet<string>>): Promise<void>;
}
