/**
 * The words a person wrote and did not send, and the state of their send: a PR comment (or comment on lines) being written,
 * the line comments waiting for a review, and the review's own summary and verdict. THE STORE IS THE ONE OWNER: the dock reads
 * and writes them here and keeps no copy of its own, so a page that goes away (Escape, Back, another PR, another ferret) and
 * comes back finds exactly what the store holds, and a send that was answered while the page was away has already been settled.
 * Memory only, per computer and PR address; gone when posted, when discarded, or when the computer is unpaired.
 *
 * A SEND OUTLIVES ITS PAGE. At the press the store notes what was sent. GitHub's answer takes away WHAT WAS SENT and nothing
 * typed or added meanwhile, whether the dock stands or not. While a send is on its way the store says so (an opened page shows
 * "Sending…" and offers no second Send). A send that was refused leaves the words and the reason. A send whose answer is not
 * known (the carrier went, the daemon cannot say) is no longer "sending": the store keeps "not sure it was posted", which lets
 * the person look and post again.
 */
import type { ReviewEvent } from '../../../contract/index.ts';
import type { PullAddress } from '../../lib/client.ts';
import type { PendingEntry } from './pending.ts';
import type { DiffRange } from './quote.ts';

export type Draft =
  | { readonly kind: 'comment'; readonly text: string }
  /** `commitId` is the head the lines were selected on: the comment is made against THAT commit, never a later one. */
  | { readonly kind: 'line'; readonly range: DiffRange; readonly commitId: string; readonly text: string };

export type Part = 'comment' | 'review';

export interface ReviewWords {
  readonly body: string;
  readonly event: ReviewEvent;
}

/** What was handed over at the press: the part of the words that GitHub's yes spends. */
interface Sent {
  readonly text: string;
  readonly keys: readonly string[];
}

export interface Kept {
  readonly draft: Draft | undefined;
  readonly pending: readonly PendingEntry[];
  readonly review: ReviewWords;
  readonly sending: readonly Part[];
  /** Parts whose answer is not known: it may be on GitHub. */
  readonly unknown: readonly Part[];
  readonly sent: Readonly<Partial<Record<Part, Sent>>>;
  /** Why the last send of a part did not go. */
  readonly failure?: { readonly part: Part; readonly message: string };
}

const NO_REVIEW: ReviewWords = { body: '', event: 'COMMENT' };
const NOTHING: Kept = { draft: undefined, pending: [], review: NO_REVIEW, sending: [], unknown: [], sent: {} };

const kept = new Map<string, Kept>();
const listeners = new Set<() => void>();
const changed = (): void => {
  for (const listener of [...listeners]) listener();
};

/** The key of one PR on one computer. */
export const keptKey = (daemon: string, address: PullAddress): string =>
  JSON.stringify([daemon, address.project, address.owner, address.name, address.number]);

export const keptWordsOf = (key: string): Kept | undefined => kept.get(key);

export const subscribeKept = (notify: () => void): (() => void) => {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
};

const isEmpty = (words: Kept): boolean =>
  words.draft === undefined &&
  words.pending.length === 0 &&
  words.review.body === '' &&
  words.review.event === 'COMMENT' &&
  words.sending.length === 0 &&
  words.unknown.length === 0 &&
  words.failure === undefined;

/** Words a part still holds: the comment's text, or the review's summary, a waiting line comment, or a verdict other than Comment. */
const hasWords = (words: Kept, part: Part): boolean =>
  part === 'comment'
    ? words.draft !== undefined && words.draft.text.trim() !== ''
    : words.review.body.trim() !== '' || words.pending.length > 0 || words.review.event !== 'COMMENT';

/** A part with no words left that is not on its way has nothing to doubt, to blame or to remember: its doubt goes with its words. */
const settled = (words: Kept): Kept => {
  let next = words;
  for (const part of ['comment', 'review'] as const) {
    if (hasWords(next, part) || next.sending.includes(part)) continue;
    const { [part]: _gone, ...sent } = next.sent;
    const failure = next.failure?.part === part ? undefined : next.failure;
    if (next.unknown.includes(part) || _gone !== undefined || failure !== next.failure)
      next = { ...next, unknown: next.unknown.filter(p => p !== part), sent, failure };
  }
  return next;
};

const put = (key: string, given: Kept): void => {
  const words = settled(given);
  if (isEmpty(words)) kept.delete(key);
  else kept.set(key, words);
  changed();
};
const update = (key: string, change: (words: Kept) => Kept): void => {
  const before = kept.get(key) ?? NOTHING;
  const after = change(before);
  if (after !== before) put(key, after);
};

export const setDraftWords = (key: string, next: (draft: Draft | undefined) => Draft | undefined): void =>
  update(key, words => {
    const draft = next(words.draft);
    return draft === words.draft
      ? words
      : { ...words, draft, ...(words.failure?.part === 'comment' ? { failure: undefined } : {}) };
  });

export const setPendingWords = (
  key: string,
  next: (pending: readonly PendingEntry[]) => readonly PendingEntry[],
): void =>
  update(key, words => {
    const pending = next(words.pending);
    return pending === words.pending
      ? words
      : { ...words, pending, ...(words.failure?.part === 'review' ? { failure: undefined } : {}) };
  });

export const setReviewWords = (key: string, next: (review: ReviewWords) => ReviewWords): void =>
  update(key, words => {
    const review = next(words.review);
    return review === words.review
      ? words
      : { ...words, review, ...(words.failure?.part === 'review' ? { failure: undefined } : {}) };
  });

/** A send of this part starts: what is held now is what it carries; no second Send until it is answered. */
export function markSending(key: string, part: Part): void {
  update(key, words => {
    const sent: Sent =
      part === 'comment'
        ? { text: words.draft?.text ?? '', keys: [] }
        : { text: words.review.body, keys: words.pending.map(entry => entry.key) };
    const { failure, ...rest } = words;
    return {
      ...rest,
      ...(failure !== undefined && failure.part !== part ? { failure } : {}),
      sending: [...words.sending.filter(p => p !== part), part],
      unknown: words.unknown.filter(p => p !== part),
      sent: { ...words.sent, [part]: sent },
    };
  });
}

/** What is left of `now` once `sent` (its start) is spent: typed-on words stay, and nothing else is guessed. */
const rest = (now: string, sent: string): string => (now.startsWith(sent) ? now.slice(sent.length).trim() : now);

/**
 * GitHub said yes: what was sent is spent, whether the page that sent it stands or not. `keepShell` leaves an emptied comment box
 * open (the page that sent it is still there and shows "Posted").
 */
export function clearSent(key: string, part: Part, keepShell = false): void {
  update(key, words => {
    const sent = words.sent[part] ?? { text: '', keys: [] };
    const others = { ...words.sent };
    delete others[part];
    const base = {
      ...words,
      sending: words.sending.filter(p => p !== part),
      unknown: words.unknown.filter(p => p !== part),
      sent: others,
    };
    if (part === 'comment') {
      const text = words.draft === undefined ? '' : rest(words.draft.text, sent.text);
      const draft = words.draft === undefined || (text === '' && !keepShell) ? undefined : { ...words.draft, text };
      return { ...base, draft };
    }
    const body = rest(words.review.body, sent.text);
    return {
      ...base,
      pending: words.pending.filter(entry => !sent.keys.includes(entry.key)),
      review: body === '' ? NO_REVIEW : { ...words.review, body },
    };
  });
}

/** The send did not go: the words stay, with the reason. */
export function markFailed(key: string, part: Part, message: string): void {
  update(key, words => ({
    ...words,
    sending: words.sending.filter(p => p !== part),
    failure: { part, message },
  }));
}

/** The answer is not known: no longer "sending", and the store keeps that it is not sure. */
export function markUnknown(key: string, part: Part): void {
  update(key, words => ({
    ...words,
    sending: words.sending.filter(p => p !== part),
    unknown: [...words.unknown.filter(p => p !== part), part],
  }));
}

/** The person looked and it is not there: the doubt and the old reason of this part are put away, the words stay. */
export function clearDoubt(key: string, part: Part): void {
  update(key, words => ({
    ...words,
    unknown: words.unknown.filter(p => p !== part),
    failure: words.failure?.part === part ? undefined : words.failure,
  }));
}

/** Takes one key's words away (a page that kept none of its own, or a PR that is closed for good). */
export function dropKept(key: string): void {
  if (kept.delete(key)) changed();
}

/** Drops every kept word of one computer (it was unpaired). */
export function forgetKeptWords(daemon: string): void {
  for (const key of [...kept.keys()]) {
    try {
      if ((JSON.parse(key) as unknown[])[0] === daemon) kept.delete(key);
    } catch {
      // A key a dock made for itself (no computer): it is not any computer's.
    }
  }
  changed();
}
