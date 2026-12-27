/**
 * Words a person wrote and did not send, kept OUTSIDE the component that shows them: a PR comment half written and the line
 * comments waiting for a review. The side panel can take its page away at any moment (Escape, Back, another PR, another
 * ferret); what is typed and not sent is never lost. Kept in memory per computer and PR address; taken up again when the PR is
 * opened again; gone when it is posted, when the person discards it, or when the computer is unpaired.
 */
import type { PullAddress } from '../../lib/client.ts';
import type { DiffRange } from './quote.ts';
import type { PendingEntry } from './pending.ts';

export type Draft =
  | { readonly kind: 'comment'; readonly text: string }
  /** `commitId` is the head the lines were selected on: the comment is made against THAT commit, never a later one. */
  | { readonly kind: 'line'; readonly range: DiffRange; readonly commitId: string; readonly text: string };

export interface Kept {
  readonly draft: Draft | undefined;
  readonly pending: readonly PendingEntry[];
}

const kept = new Map<string, Kept>();

/** The key of one PR on one computer. */
export const keptKey = (daemon: string, address: PullAddress): string =>
  JSON.stringify([daemon, address.project, address.owner, address.name, address.number]);

export const keptWordsOf = (key: string): Kept | undefined => kept.get(key);

/** Keeps what there is to keep; nothing to keep (no text, nothing waiting) removes the entry. */
export function keepWords(key: string, words: Kept): void {
  if ((words.draft === undefined || words.draft.text.trim() === '') && words.pending.length === 0) kept.delete(key);
  else kept.set(key, words);
}

/** Drops every kept word of one computer (it was unpaired). */
export function forgetKeptWords(daemon: string): void {
  for (const key of [...kept.keys()]) if ((JSON.parse(key) as unknown[])[0] === daemon) kept.delete(key);
}
