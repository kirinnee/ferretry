import { createHash } from 'node:crypto';
import type { JsonValue } from '@ferretry/std';
import type { FerretId, TranscriptEntry, TranscriptReader } from '@ferretry/core-ferrets/contract';
import type {
  MessageRowReadResult,
  MessageRowSource,
  SessionTranscriptPages,
  SessionTranscriptSearch,
  SessionTranscriptTail,
  TranscriptPageResult,
  TranscriptSearchReadResult,
  TranscriptTailResult,
} from '../lib/reads.ts';
import { portableConversationRows } from '../lib/session/digest.ts';
import { isFerretryHarness } from '../lib/transcript/app-marker.ts';
import { isInputProofEntry } from './input-proof.ts';
import type { TranscriptProvenance } from '../lib/session/protocol.ts';
import type {
  TranscriptBatch,
  TranscriptEvent,
  TranscriptHarness,
  TranscriptRawRecord,
  TranscriptRole,
} from '../lib/transcript/types.ts';

/** The ferret's transcript as its harness plugin's `TranscriptReader` reads it; absent when the ferret is not known. */
interface HarnessTranscript {
  readonly harness: TranscriptHarness;
  readonly reader: TranscriptReader;
}

export type HarnessTranscripts = (ferret: FerretId) => Promise<HarnessTranscript | undefined>;

/** The most entries one read pulls from a harness reader: the reader pages, this walks until the end. */
const ENTRY_PAGE = 1_000;
/** A conversation longer than this is refused as unreadable, never served as a shorter one (lost history is not a prefix). */
const MAX_ENTRIES = 200_000;

const ROLES: Readonly<Record<TranscriptEntry['role'], TranscriptRole>> = {
  user: 'user',
  assistant: 'assistant',
  tool: 'tool',
  system: 'system',
};

/** One entry as the bytes its row is committed over: the facts of the entry, in a fixed order, one line. */
const recordBytes = (entry: TranscriptEntry): Uint8Array =>
  new TextEncoder().encode(
    `${JSON.stringify({ id: entry.id, at: entry.at, role: entry.role, text: entry.text ?? null, data: entry.data ?? null })}\n`,
  );

const dataOf = (entry: TranscriptEntry): Record<string, unknown> =>
  typeof entry.data === 'object' && entry.data !== null && !Array.isArray(entry.data)
    ? (entry.data as Record<string, unknown>)
    : {};

/** One line of words that cannot be read as a call's brackets or break the log's line framing. */
const oneLine = (text: string): string => text.replaceAll(/[()\r\n\s]+/gu, ' ').trim();

/**
 * What a call row is named: the title the harness printed (`chart: show`), else its own `tool` word. The `data.tool` word of a
 * Ferretry harness entry is the ACP KIND (`other`, `execute`), which names nothing a person knows the call by.
 */
const toolName = (entry: TranscriptEntry): string => {
  const title = oneLine(entry.text ?? '');
  if (title !== '') return title;
  const tool = dataOf(entry).tool;
  return typeof tool === 'string' && oneLine(tool) !== '' ? oneLine(tool) : 'tool';
};

/** The input a call entry carries: the harness records it as the JSON text the agent sent, which is read back as the value it was; `{}` when it recorded none. */
const toolInput = (entry: TranscriptEntry): JsonValue => {
  const input = dataOf(entry).input ?? {};
  if (typeof input !== 'string') return input as JsonValue;
  try {
    return JSON.parse(input) as JsonValue;
  } catch {
    return input;
  }
};

/**
 * Whose records name the tool call an entry belongs to by an explicit id (`tools.calls` / `tools.results`): Ferretry's own harnesses
 * (their ACP ids) and Kiro (its own `toolCallId`, written on both the call and its result). This is only about pairing a result
 * with its call: an MCP App marker still needs a Ferretry harness (`isFerretryHarness`, app-marker.ts), and no other harness
 * reaches either.
 */
const namesCalls = (harness: string): boolean => isFerretryHarness(harness) || harness === 'kiro';

/** The entry as one event, carrying the byte coordinate of its record in the reader's own stream. */
const eventOf = (
  harness: TranscriptHarness,
  entry: TranscriptEntry,
  byteOffset: number,
  byteLength: number,
): TranscriptEvent => {
  const base = {
    harness,
    role: ROLES[entry.role],
    timestamp: entry.at,
    recordId: entry.id,
    byteOffset,
    byteLength,
    blockIndex: 0,
  } as const;
  // A Ferretry harness (or Kiro) names each tool call by its id (`tools.calls`), and an MCP App pairs with its call by that id, so its
  // call is a call event (the log says which call it is) rather than one more result.
  const call = entry.tools?.calls?.[0];
  if (entry.role === 'tool' && call !== undefined && namesCalls(harness))
    return {
      ...base,
      kind: 'tool-call',
      call: { id: call, name: toolName(entry), input: toolInput(entry) },
    } as TranscriptEvent;
  // A Ferretry harness's result names the ACP call it answers (`tools.results`), and the chat pairs it with that call by the id,
  // so its `callId` IS that id. Every other harness's result keeps the entry's own id.
  const answers = entry.tools?.results?.[0];
  if (entry.role === 'tool')
    return {
      ...base,
      kind: 'tool-result',
      result: {
        callId: answers !== undefined && namesCalls(harness) ? answers : entry.id,
        content: entry.data ?? entry.text ?? null,
        isError: false,
        text: entry.text ?? '',
      },
    } as TranscriptEvent;
  return { ...base, kind: 'message', text: entry.text ?? '' } as TranscriptEvent;
};

/**
 * One whole read of a ferret's conversation: every entry, as events and as the records their rows are committed over.
 * The stream is the harness reader's, so a byte offset here names a place in THAT stream: stable while the reader's
 * entries are, and different once an earlier entry changed (which is what a stale cursor is).
 */
interface Whole {
  readonly harness: TranscriptHarness;
  readonly events: readonly TranscriptEvent[];
  readonly records: readonly TranscriptRawRecord[];
  readonly entries: readonly TranscriptEntry[];
  /** An opaque token naming this conversation, never a path: the first entry's identity. */
  readonly file: string;
}

async function readWhole(ferret: FerretId, transcript: HarnessTranscript): Promise<Whole | 'unreadable'> {
  const entries: TranscriptEntry[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await transcript.reader.read(ferret, after, ENTRY_PAGE);
    // A harness's queue record is input evidence for the send tracker (`input-proof.ts`), not a message of the conversation.
    entries.push(...page.filter(entry => !isInputProofEntry(entry)));
    if (page.length < ENTRY_PAGE) break;
    if (entries.length > MAX_ENTRIES) return 'unreadable';
    after = page[page.length - 1]?.id;
  }
  let offset = 0;
  const events: TranscriptEvent[] = [];
  const records: TranscriptRawRecord[] = [];
  for (const entry of entries) {
    const bytes = recordBytes(entry);
    records.push({ byteOffset: offset, bytes });
    events.push(eventOf(transcript.harness, entry, offset, bytes.byteLength));
    offset += bytes.byteLength;
  }
  const first = entries[0];
  const file = createHash('sha256')
    .update(`${ferret}\u0000${first?.id ?? ''}`)
    .digest('base64url')
    .slice(0, 22);
  return { harness: transcript.harness, events, records, entries, file };
}

/** The reads over the harness plugin's `TranscriptReader`: today's `TranscriptSource` files, as entries. */
export class EntriesTranscriptSource
  implements SessionTranscriptTail, SessionTranscriptPages, SessionTranscriptSearch, MessageRowSource
{
  constructor(private readonly transcripts: HarnessTranscripts) {}

  async #whole(ferret: string): Promise<Whole | 'unresolved' | 'unreadable'> {
    const transcript = await this.transcripts(ferret as FerretId);
    if (transcript === undefined) return 'unresolved';
    return await readWhole(ferret as FerretId, transcript).catch((): 'unreadable' => 'unreadable');
  }

  async tail(sessionId: string, limit: number): Promise<TranscriptTailResult> {
    const whole = await this.#whole(sessionId);
    if (typeof whole === 'string') return { kind: whole };
    return { kind: 'read', events: whole.events.slice(-limit) };
  }

  async page(
    sessionId: string,
    query: { readonly before?: number; readonly from?: number; readonly limit: number },
  ): Promise<TranscriptPageResult> {
    const whole = await this.#whole(sessionId);
    if (typeof whole === 'string') return { kind: whole };
    const size = whole.records.reduce((sum, record) => sum + record.bytes.byteLength, 0);
    const forward = query.before === undefined && query.from !== undefined;
    if (forward && (query.from as number) > size) return { kind: 'stale' };
    const eligible = whole.events.filter(
      event =>
        (query.before === undefined || (event.byteOffset ?? 0) < query.before) &&
        (query.from === undefined || (event.byteOffset ?? 0) >= query.from),
    );
    const events = eligible.slice(-query.limit);
    const trimmed = events.length < eligible.length;
    const start = forward && !trimmed ? (query.from as number) : (events[0]?.byteOffset ?? query.before ?? 0);
    // Every entry is a whole record, so a page ends where its last record does (a forward read, at the end of all).
    const last = events[events.length - 1];
    const end =
      forward || query.before === undefined
        ? size
        : Math.min(query.before, (last?.byteOffset ?? start) + (last?.byteLength ?? 0));
    return { kind: 'read', events, start, end, file: whole.file };
  }

  // read-scoped: none — returns raw events to the reads service, which masks every snippet through the read-scoped redactor
  async search(
    sessionId: string,
    query: {
      readonly needle: string | undefined;
      readonly accept: (event: TranscriptEvent) => Promise<boolean>;
      readonly limit: number;
    },
  ): Promise<TranscriptSearchReadResult> {
    const whole = await this.#whole(sessionId);
    if (typeof whole === 'string') return { kind: whole };
    const found: TranscriptEvent[] = [];
    let truncated = false;
    for (let index = whole.events.length - 1; index >= 0; index -= 1) {
      const event = whole.events[index] as TranscriptEvent;
      // The raw needle is the cheap prefilter; `accept` (which may scrub) only runs on what it let through.
      if (query.needle !== undefined && !JSON.stringify(event).toLowerCase().includes(query.needle)) continue;
      if (!(await query.accept(event))) continue;
      if (found.length >= query.limit) {
        truncated = true;
        break;
      }
      found.push(event);
    }
    return { kind: 'read', events: found.reverse(), truncated, file: whole.file };
  }

  async read(sessionId: string): Promise<MessageRowReadResult> {
    const whole = await this.#whole(sessionId);
    if (typeof whole === 'string') return whole === 'unresolved' ? { kind: 'unresolved' } : { kind: 'unreadable' };
    const batch: TranscriptBatch = {
      harness: whole.harness,
      file: whole.file,
      reset: false,
      cursor: { byteOffset: whole.records.reduce((sum, record) => sum + record.bytes.byteLength, 0), pendingBytes: 0 },
      events: whole.events,
      observedInputs: [],
      issues: [],
      rawRecords: whole.records,
    };
    const rows = portableConversationRows(sessionId, batch);
    const provenance: TranscriptProvenance = {
      v: 1,
      home: whole.harness,
      identity: 'minted',
      harnessSessionId: sessionId,
      file: whole.file,
      ...(whole.entries[0] === undefined ? {} : { resolvedAt: whole.entries[0].at }),
    };
    return { kind: 'read', context: { sessionId, incarnation: whole.file, provenance }, rows };
  }
}
