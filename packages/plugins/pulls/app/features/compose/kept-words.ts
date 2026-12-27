/**
 * Words a person wrote and did not send, kept OUTSIDE the component that shows them: a PR comment half written and the line
 * comments waiting for a review. The side panel can take its page away at any moment (Escape, Back, another PR, another
 * ferret); what is typed and not sent is never lost. Kept in memory per computer, PR address and surface (the whole page and the
 * panel are two memories: they never write over each other); taken up again when the PR is opened again; gone when GitHub
 * answers that it was posted, when the person discards it, or when the computer is unpaired.
 *
 * A SEND OUTLIVES ITS PAGE. The answer of GitHub settles the store by its key itself, whether the dock still stands or not: a
 * person who sends and then leaves does not find the same words ready to be sent a second time. While a send is on its way the
 * store says so (an opened page shows "Sending…" and offers no second Send); a send that failed leaves the words and the reason.
 */
import type { PullAddress } from '../../lib/client.ts';
import type { DiffRange } from './quote.ts';
import type { PendingEntry } from './pending.ts';

export type Draft =
  | { readonly kind: 'comment'; readonly text: string }
  /** `commitId` is the head the lines were selected on: the comment is made against THAT commit, never a later one. */
  | { readonly kind: 'line'; readonly range: DiffRange; readonly commitId: string; readonly text: string };

/** What can be on its way: the comment (or line comment) being written, or the whole review. */
export type Part = 'comment' | 'review';

export interface Kept {
  readonly draft: Draft | undefined;
  readonly pending: readonly PendingEntry[];
  /** The parts whose send is on its way now. */
  readonly sending: readonly Part[];
  /** Why the last send of a part did not go. */
  readonly failure?: { readonly part: Part; readonly message: string };
}

const kept = new Map<string, Kept>();
const listeners = new Set<() => void>();
const changed = (): void => {
  for (const listener of [...listeners]) listener();
};

/** The key of one PR on one computer, on one surface. */
export const keptKey = (daemon: string, address: PullAddress, surface: 'page' | 'side'): string =>
  JSON.stringify([daemon, address.project, address.owner, address.name, address.number, surface]);

export const keptWordsOf = (key: string): Kept | undefined => kept.get(key);

export const subscribeKept = (notify: () => void): (() => void) => {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
};

const empty = (words: Kept): boolean =>
  (words.draft === undefined || words.draft.text.trim() === '') &&
  words.pending.length === 0 &&
  words.sending.length === 0;

const put = (key: string, words: Kept): void => {
  if (empty(words)) kept.delete(key);
  else kept.set(key, words);
  changed();
};

/** What the dock holds now; the send marks and the failure that are in the store stay as they are. */
export function keepWords(
  key: string,
  held: { readonly draft: Draft | undefined; readonly pending: readonly PendingEntry[] },
): void {
  const before = kept.get(key);
  if (before !== undefined && before.draft === held.draft && before.pending === held.pending) return;
  put(key, {
    ...held,
    sending: before?.sending ?? [],
    ...(before?.failure === undefined ? {} : { failure: before.failure }),
  });
}

/** A send of this part starts: no second Send until it is answered. */
export function markSending(key: string, part: Part): void {
  const before = kept.get(key) ?? { draft: undefined, pending: [], sending: [] };
  put(key, {
    draft: before.draft,
    pending: before.pending,
    sending: [...before.sending.filter(p => p !== part), part],
  });
}

/** GitHub said yes: the words of this part are spent, whether the page that sent them stands or not. */
export function clearSent(key: string, part: Part): void {
  const before = kept.get(key);
  if (before === undefined) return;
  put(key, {
    draft: part === 'comment' ? undefined : before.draft,
    pending: part === 'review' ? [] : before.pending,
    sending: before.sending.filter(p => p !== part),
  });
}

/** The send did not go: the words stay, with the reason. */
export function markFailed(key: string, part: Part, message: string): void {
  const before = kept.get(key);
  if (before === undefined) return;
  put(key, { ...before, sending: before.sending.filter(p => p !== part), failure: { part, message } });
}

/** Drops every kept word of one computer (it was unpaired). */
export function forgetKeptWords(daemon: string): void {
  for (const key of [...kept.keys()]) if ((JSON.parse(key) as unknown[])[0] === daemon) kept.delete(key);
  changed();
}
