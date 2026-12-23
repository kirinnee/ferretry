// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/agent.py (save_transcript, load_transcript_if_edited, estimate_tokens, text_size) — MIT, Copyright (c) Microsoft Corporation. Changes: TypeScript, immutable state in and out, the file I/O lives in adapters/transcript-store.ts.
import { createHash } from 'node:crypto';
import type { ModelMessage } from '../../../../contract/index.ts';
import { withoutPictures } from '../../../core/handoff.ts';
import { asMessage } from './messages.ts';

/** What the mode knows about `transcript.json` between two looks at it. */
export interface TranscriptState {
  /** What the next model call sends. */
  readonly items: readonly ModelMessage[];
  /** How many items the file held when this mode last wrote it. */
  readonly savedLen: number;
  /** sha-256 of the bytes this mode last wrote (or last decided to ignore). */
  readonly sha: string;
  /** True from the moment an edit is adopted until the provider accepts a call that carries it. */
  readonly editedPending: boolean;
  /** Notes for the model, appended to the history by the caller before the next call. */
  readonly notes: readonly string[];
  readonly edits: number;
}

export const sha256Hex = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** The bytes of `transcript.json`: `{"messages": [...]}`, one-space indent, trailing newline (as upstream writes it). */
export function serializeTranscript(messages: readonly ModelMessage[]): string {
  return `${JSON.stringify({ messages }, null, 1)}\n`;
}

export function freshTranscript(items: readonly ModelMessage[]): TranscriptState {
  return {
    items,
    savedLen: items.length,
    sha: sha256Hex(serializeTranscript(items)),
    editedPending: false,
    notes: [],
    edits: 0,
  };
}

/** The state after the file was written from `state.items`. An edited history becomes "last good" only after the provider accepted it. */
export function afterSave(state: TranscriptState, raw: string): TranscriptState {
  return { ...state, savedLen: state.items.length, sha: sha256Hex(raw) };
}

/** The note for a `transcript.json` too big to load (the limit is `TRANSCRIPT_LIMIT_BYTES`, 16 MiB). */
export const oversizeNote = (bytes: number): string =>
  `[harness] transcript.json is ${(bytes / (1024 * 1024)).toFixed(1)} MB, over the 16 MB limit; not loaded, previous transcript used`;

export function withNote(state: TranscriptState, text: string): TranscriptState {
  return { ...state, notes: [...state.notes, text] };
}

export type ParsedTranscript =
  | { readonly ok: true; readonly items: readonly ModelMessage[] }
  | { readonly ok: false; readonly reason: string };

/** `{"messages": [ {...}, ... ]}` (or `items`, or a bare list): what the model may have written, each one a message of the contract. */
export function parseTranscript(raw: string): ParsedTranscript {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
  const record =
    typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  const list = record ? (record.messages ?? record.items) : data;
  if (!Array.isArray(list)) return { ok: false, reason: 'expected {"messages": [ {...}, ... ]}' };
  const items: ModelMessage[] = [];
  for (const [i, entry] of list.entries()) {
    const message = asMessage(entry);
    if (!message) return { ok: false, reason: `messages[${i}] is not a message (role user, assistant or tool)` };
    items.push(message);
  }
  return { ok: true, items };
}

export interface Adoption {
  readonly state: TranscriptState;
  /** Present only when an edit was taken up: what the journal records about it. */
  readonly edit?: {
    readonly before: number;
    readonly after: number;
    readonly tail: number;
    readonly bytesAfter: number;
  };
}

/**
 * Take up an edited `transcript.json`. Items appended since the file was written (this turn's output and tool results, when
 * the edit happened mid-turn through bash) are kept after the edited items. A file that is unchanged is left alone; one that
 * cannot be read keeps the history in memory and says so.
 */
export function adoptEdit(state: TranscriptState, raw: string): Adoption {
  const digest = sha256Hex(raw);
  if (digest === state.sha) return { state };
  const tail = state.items.slice(state.savedLen);
  const parsed = parseTranscript(raw);
  if (!parsed.ok) {
    return {
      state: withNote(
        { ...state, sha: digest },
        `[harness] transcript.json was edited but could not be loaded (${parsed.reason}); the previous transcript is used.`,
      ),
    };
  }
  const before = state.savedLen;
  const kept = tail.length > 0 ? `; the ${tail.length} items of the current turn were appended after them` : '';
  return {
    state: {
      ...state,
      items: [...parsed.items, ...tail],
      sha: digest,
      editedPending: true,
      edits: state.edits + 1,
      notes: [
        ...state.notes,
        `[harness] loaded your edited transcript.json (${before} -> ${parsed.items.length} items${kept}).`,
      ],
    },
    edit: { before, after: parsed.items.length, tail: tail.length, bytesAfter: Buffer.byteLength(raw) },
  };
}

/** Put the last accepted history back after the provider refused the edited one, with a note that carries the provider's words. */
export function restoreLastGood(
  state: TranscriptState,
  lastGood: readonly ModelMessage[],
  reason: string,
  body: string,
): TranscriptState {
  return {
    ...state,
    items: lastGood,
    editedPending: false,
    notes: [
      ...state.notes,
      `[harness] the API rejected your edited transcript (${reason}); the last accepted transcript was restored. Error: ${body.slice(0, 1500)}`,
    ],
  };
}

const IMAGE_TOKENS_EST = 1500;

/** (JSON characters without image data, number of images): an image is hundreds of KB of base64 but a thousand tokens or two. */
export function textSize(value: unknown): { readonly chars: number; readonly images: number } {
  // The length of the JSON text, counted with an explicit stack: an edited tool input can nest as deep as the model likes.
  const imageChars = JSON.stringify({ type: 'image' }).length;
  let chars = 0;
  let images = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const v = stack.pop();
    if (Array.isArray(v)) {
      chars += 2 + Math.max(0, v.length - 1);
      for (const item of v) stack.push(item === undefined ? null : item);
    } else if (typeof v === 'object' && v !== null) {
      const record = v as Record<string, unknown>;
      if (record.type === 'image') {
        images += 1;
        chars += imageChars;
        continue;
      }
      const entries = Object.entries(record).filter(([, x]) => x !== undefined);
      chars += 2 + Math.max(0, entries.length - 1);
      for (const [key, x] of entries) {
        chars += JSON.stringify(key).length + 1;
        stack.push(x);
      }
    } else {
      chars += JSON.stringify(v)?.length ?? 0;
    }
  }
  return { chars, images };
}

/** The context after an edit, scaled from the context before it (`t0` tokens); null when there is nothing to scale from. */
export function estimateTokens(
  t0: number,
  before: readonly ModelMessage[],
  after: readonly ModelMessage[],
): number | null {
  const b = textSize(before);
  const a = textSize(after);
  if (!t0 || !b.chars) return null;
  const text = Math.max(t0 - b.images * IMAGE_TOKENS_EST, 0);
  return Math.round((text * a.chars) / b.chars + a.images * IMAGE_TOKENS_EST);
}

/**
 * A message's fingerprint: what a resumed session uses to find where the loop's history had got to. Its pictures count as taken
 * out, because the loop may take them out after this mode wrote the anchor (a provider that refuses pictures).
 */
export const messageDigest = (m: ModelMessage): string => sha256Hex(JSON.stringify(withoutPictures([m])?.[0] ?? m));

/**
 * After a restart the loop rebuilds its history from the journal (what happened), while `transcript.json` holds what the model
 * sees (what it kept and the notes this mode added). The file already holds everything up to the last message the loop had when
 * the file was written (the anchor); the messages after it in the rebuilt history are the ones to add. When the anchor is not in the
 * history (none was kept, or a kill came between the file and the journal) the person's last message is the only one that can be told
 * to be new: a resume always begins with one.
 */
export function resumeTail(loop: readonly ModelMessage[], anchor: string | null): readonly ModelMessage[] {
  const at = anchor === null ? -1 : loop.findLastIndex(m => messageDigest(m) === anchor);
  if (at >= 0) return loop.slice(at + 1);
  const last = loop.at(-1);
  return last?.role === 'user' ? [last] : [];
}

/** A rough size for a history no provider has measured (characters over four, an image at its usual cost): only for a compaction's before and after. */
export function roughTokens(messages: readonly ModelMessage[]): number {
  const size = textSize(messages);
  return Math.ceil(size.chars / 4) + size.images * IMAGE_TOKENS_EST;
}
