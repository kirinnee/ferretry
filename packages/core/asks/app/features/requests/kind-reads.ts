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
const listeners = new WeakMap<RequestKind, Set<() => void>>();

/** Hears each good answer of `kind`, whoever asked: a reader whose own read failed takes it with a read that is not `fresh`. */
export function whenKindAnswers(kind: RequestKind, listener: () => void): () => void {
  const heard = listeners.get(kind) ?? new Set();
  listeners.set(kind, heard.add(listener));
  return () => heard.delete(listener);
}

/** Gate's codes for "this device may not see that", for good (`grantRefusalCode`). */
const NOT_FOR_THIS_DEVICE: ReadonlySet<unknown> = new Set(['grant_not_granted', 'grant_device_not_granted']);

const refusalOf = (reason: unknown): { readonly status?: unknown; readonly code?: unknown } =>
  typeof reason === 'object' && reason !== null ? reason : {};

/**
 * The machine never shows these cards to this device (one that only reads and chats): for it there are none, and trying again could never
 * help. ONLY that clear answer counts. A device that must unlock first, a machine that cannot say, or no answer stays "could not be read":
 * something may be waiting.
 */
export const notForThisDevice = (reason: unknown): boolean =>
  refusalOf(reason).status === 403 && NOT_FOR_THIS_DEVICE.has(refusalOf(reason).code);

/** The machine wants this device's unlock, and the person closed the prompt for it: read again once it is unlocked. */
export const wantsUnlock = (reason: unknown): boolean =>
  refusalOf(reason).status === 401 && refusalOf(reason).code === 'unlock_required';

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
        for (const listener of [...(listeners.get(kind) ?? [])]) listener();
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
