/**
 * The fleet as a spawn's lineage walk may consult it, with the rows that could not be read kept as
 * what they are: unknown, and fatal ONLY to a walk that actually reaches them.
 *
 * A failed read is not an empty fleet — a damaged parent must never turn into the false fact that the
 * parent does not exist, because that would drop the warden shield of everything below it. So the
 * walk still fails closed. What it must not do is fail for a row it never visits: one session folder
 * with no config document (a ghost left by a stray journal write) is not an ancestor of anything, and
 * letting it refuse every start made one bad row a fleet-wide outage.
 *
 * `get` is the only read the resolver and the stamper make, so the failure is raised there, at the
 * moment an unreadable row is asked for, with the original cause.
 */

import type { SessionAncestor } from './types.ts';

/** One indexed session: readable, or the reason it was not. */
export type AncestryRow =
  | { readonly id: string; readonly ancestor: SessionAncestor }
  | { readonly id: string; readonly unreadable: unknown };

/** An unreadable row was needed as an ancestor, so the spawn cannot be proved and must not go ahead. */
export class UnreadableAncestorError extends Error {
  constructor(id: string, cause: unknown) {
    super(`ancestor session ${id} could not be read, so its spawn lineage cannot be proved`, { cause });
    this.name = 'UnreadableAncestorError';
  }
}

class GuardedAncestry extends Map<string, SessionAncestor> {
  constructor(
    readable: Iterable<readonly [string, SessionAncestor]>,
    private readonly unreadable: ReadonlyMap<string, unknown>,
  ) {
    super(readable);
  }

  override get(id: string): SessionAncestor | undefined {
    if (this.unreadable.has(id)) throw new UnreadableAncestorError(id, this.unreadable.get(id));
    return super.get(id);
  }

  override has(id: string): boolean {
    if (this.unreadable.has(id)) throw new UnreadableAncestorError(id, this.unreadable.get(id));
    return super.has(id);
  }
}

/** The ancestry snapshot for these rows; `onUnreadable` is told of each unreadable row so it can be logged. */
export function ancestryOf(
  rows: readonly AncestryRow[],
  onUnreadable: (id: string, cause: unknown) => void = () => undefined,
): ReadonlyMap<string, SessionAncestor> {
  const readable: Array<readonly [string, SessionAncestor]> = [];
  const unreadable = new Map<string, unknown>();
  for (const row of rows) {
    if ('ancestor' in row) readable.push([row.id, row.ancestor]);
    else {
      unreadable.set(row.id, row.unreadable);
      onUnreadable(row.id, row.unreadable);
    }
  }
  return new GuardedAncestry(readable, unreadable);
}
