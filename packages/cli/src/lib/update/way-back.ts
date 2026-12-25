/**
 * The way back for DATA, as `fy update` sees it: the port it reads the home's copies and leaves its request through,
 * and the words it says. The copy is made by the NEW daemon at its start and put back by the OLD daemon at its start
 * (`@ferretry/kernel/contract/copies` names the files); this side never moves a file of the home. It leaves ONE request
 * naming the copy and reads the answer.
 */
import type { CopyList, CopySize, LastPutBack, PutBackRequest } from '@ferretry/kernel/contract/copies';

/** A whole copy as `backups/` shows it. */
export interface WayBackCopy {
  readonly name: string;
  readonly list: CopyList;
}

export interface IWayBackPort {
  /**
   * What a copy of this home would take, as far as `fy` can tell (the daemon's own count at its start decides), and the
   * room free where it would lie. `undefined`: this home has no data yet, so nothing would be copied.
   */
  measure(home: string): Promise<{ readonly size: CopySize; readonly free: number | undefined } | undefined>;
  /** Every whole copy in `backups/`, oldest first. */
  copies(home: string): Promise<readonly WayBackCopy[]>;
  /**
   * A number that changes while the home is being worked on by a start: the bytes of an unfinished copy, or how far a
   * put-back has got. `undefined` when neither is going on.
   */
  workInProgress(home: string): Promise<number | undefined>;
  /** Leaves the request the OLD daemon reads at its start. */
  request(home: string, request: PutBackRequest): Promise<void>;
  /** Takes the request away; whether it was still there (an old daemon that never read it leaves it). */
  withdraw(home: string): Promise<boolean>;
  /** What the last put-back did, or `undefined` when none ever ran. */
  lastPutBack(home: string): Promise<LastPutBack | undefined>;
}

/**
 * The copy THIS update's new daemon made: whole, not there before the update, made from the version that was running
 * and for the version that was installed. The newest if there are several.
 */
export function copyOfThisUpdate(
  before: ReadonlySet<string>,
  now: readonly WayBackCopy[],
  from: string,
  to: string,
): WayBackCopy | undefined {
  return [...now]
    .reverse()
    .find(copy => !before.has(copy.name) && copy.list.from?.version === from && copy.list.to.version === to);
}
