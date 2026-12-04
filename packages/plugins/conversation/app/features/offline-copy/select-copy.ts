/**
 * WHAT THE OFFLINE COPY KEEPS, as one pure function over the rows the chat already drew from the daemon's reading.
 *
 * A WHITELIST, not a filter: only an ordinary `user` or `assistant` row survives, and only its words. Everything the
 * chat can draw that is not plain conversation text never gets here:
 *   - tool calls and their output, harness events, commands, notices, peer and hand-off rows, and a message a ferret
 *     sent (`kind` / `tools` / `event` / `command` / `peer` / `handoff` / `sent`): not copied;
 *   - `ledger` rows (this device's own unsent words, typed BEFORE any daemon masked them): not copied, and the caller
 *     hands in the daemon's rows, never the placed ones;
 *   - images and attachments (`images`), `fy-render` blocks (stripped from the words), terminal previews: not copied;
 *   - a ferret's question, a permission request, a harness dialog, a vault input request: they are separate reads
 *     (`readQuestion`, the observer's prompt) that never pass through a transcript row, so nothing here can carry them.
 * What is left is the daemon's own masked text (`guard: 'secrets'`: a value Vault masks is masked in it). A person can
 * still type or paste anything into their own message; that is the accepted risk docs/security.md names.
 */

import type { TranscriptEntry } from '../../chat/transcript-entries.ts';

/** How many ferrets (most recently seen first) one machine's copy keeps. */
export const COPY_FERRETS = 10;
/** How many of a ferret's newest messages its copy keeps. */
export const COPY_MESSAGES = 50;

/** One kept message: the words and who said them. */
export interface CopiedMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  /** Epoch milliseconds, when the transcript said. */
  readonly at?: number;
}

const FY_RENDER_FENCE = /^(`{3,}|~{3,})[ \t]*fy-render\b[^\n]*\n[\s\S]*?\n\1[ \t]*$/gmu;
/** An unclosed fence runs to the end of the message. */
const FY_RENDER_OPEN = /^(`{3,}|~{3,})[ \t]*fy-render\b[^\n]*(?:\n[\s\S]*)?$/mu;

/** The words with every `fy-render` block taken out. */
export const withoutRenderBlocks = (text: string): string =>
  text.replace(FY_RENDER_FENCE, '').replace(FY_RENDER_OPEN, '').trim();

const isPlain = (entry: TranscriptEntry): entry is TranscriptEntry & { readonly kind: 'user' | 'assistant' } =>
  (entry.kind === 'user' || entry.kind === 'assistant') &&
  entry.tools === undefined &&
  entry.event === undefined &&
  entry.command === undefined &&
  entry.peer === undefined &&
  entry.handoff === undefined &&
  entry.sent === undefined &&
  entry.ledger === undefined &&
  entry.alert !== true;

/** The newest {@link COPY_MESSAGES} plain messages of `entries`, oldest first, as text only. */
export const selectCopy = (entries: readonly TranscriptEntry[]): readonly CopiedMessage[] => {
  const kept: CopiedMessage[] = [];
  for (const entry of entries) {
    if (!isPlain(entry)) continue;
    const text = withoutRenderBlocks(entry.text);
    if (text === '') continue;
    kept.push({ id: entry.id, role: entry.kind, text, ...(entry.at === undefined ? {} : { at: entry.at }) });
  }
  return kept.slice(-COPY_MESSAGES);
};

/** A kept message as the row the chat draws. */
export const entryOfCopy = (message: CopiedMessage): TranscriptEntry => ({
  id: message.id,
  kind: message.role,
  text: message.text,
  ...(message.at === undefined ? {} : { at: message.at }),
});
