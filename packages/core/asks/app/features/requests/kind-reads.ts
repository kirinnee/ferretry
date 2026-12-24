/**
 * ONE READ OF A REQUEST KIND, SHARED. The Requests modal and the first page's "Needs you" both list every kind on opening, and each
 * kind's list is a request to the machine (`input-requests`, `sign-in-grants`, …), so two readers made two. They read through here:
 * a read that is out is joined, and an answer less than {@link REUSE_MS} old is reused, for a reader that only wants "what is
 * there now" (opening). A reader that was TOLD something changed asks `fresh`, and always gets a read that began after the change.
 * A failed read is not kept: the next ask tries again.
 */
import type { RequestCard, RequestKind } from '@ferretry/app';

/** How long an answer may be reused by a reader that does not ask `fresh`. */
export const REUSE_MS = 1_500;

interface Held {
  readonly promise: Promise<readonly RequestCard[]>;
  /** When the read was sent (epoch ms). */
  readonly leftAt: number;
  /** When the read answered (epoch ms); `undefined` while it is out. */
  settledAt: number | undefined;
}

const held = new WeakMap<RequestKind, Held>();

export function listKind(
  kind: RequestKind,
  options: { readonly fresh?: boolean; readonly now?: () => number } = {},
): Promise<readonly RequestCard[]> {
  const now = options.now ?? Date.now;
  const known = held.get(kind);
  if (known !== undefined) {
    if (options.fresh !== true && (known.settledAt === undefined || now() - known.settledAt < REUSE_MS))
      return known.promise;
    // A change was heard while a read is out: that read may have begun before it, so one more begins when it is over.
    if (known.settledAt === undefined)
      return known.promise.then(
        () => listKind(kind, options),
        () => listKind(kind, options),
      );
  }
  const entry: Held = {
    promise: kind.list().then(
      cards => {
        entry.settledAt = now();
        return cards;
      },
      (reason: unknown) => {
        if (held.get(kind) === entry) held.delete(kind);
        throw reason;
      },
    ),
    leftAt: now(),
    settledAt: undefined,
  };
  held.set(kind, entry);
  return entry.promise;
}

/** When the read of `kind` that {@link listKind} holds (out, or just answered) was sent. */
export const kindLeftAt = (kind: RequestKind): number | undefined => held.get(kind)?.leftAt;
