import type { HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import { HarnessTranscriptReplaced } from '@ferretry/core-ferrets/contract';
import { type HandoffPointer, parseHandoffPointer } from '@ferretry/core-mailbox/contract';
import { isOwnerMessage } from '../../reader/lib/transcript/owner.ts';
import type { TranscriptEvent, TranscriptHarness } from '../../reader/lib/transcript/types.ts';
import { type IndexParser, type ScrubBatch, completeRecordsEnd } from './conversation-index.ts';
import { transcriptNames } from './conversation-name.ts';
import {
  firstSpokenBrief,
  type HandoffDocuments,
  isWrapperTitle,
  SOURCE_TEXT_MAX,
  spokenText,
  wrapperOnlyWords,
} from './conversation-text.ts';
import { fileTitle } from './conversation-title.ts';

/**
 * THE TITLE FOLLOWER (B214 PR 1): what a running ferret's CLI has written about its own conversation since the last look, read
 * from the ferret's OWN transcript and nothing else. The sweep used to list the whole harness tree (tens of thousands of folders
 * and files on the main thread, every 5 s) to look at a few files; a ferret's transcript is already a proved byte handle
 * (`Harness.transcriptBytes`), so the follower opens that, reads forward from where it stopped and never walks anything.
 *
 * Per watched ferret it remembers the file's token, the byte offset just past the last complete record it read, the latest
 * names it saw (the owner's `/rename`, the CLI's generated one) and the first thing the owner said. A tick with nothing new is
 * one stat; new bytes are read at most {@link TICK_READ_MAX_BYTES} at a time and cut to whole records. A new token (the file
 * was replaced) starts again from the beginning. The title is made by the index's own rule (`fileTitle`), scrubbed in one
 * read of the vault's values, and offered to the ferret once per change (`adoptTitle` keeps an owner's).
 *
 * A ferret's own messages reach its CLI as a pointer ("Read the file …/turns/turn-001.md now…"), so the first message the
 * owner typed is the document the pointer names: the follower reads that document through `handoffDocument` (Ferrets' own
 * turn store, bound to the ferret) and names the ferret from it, never from the CLI's title of the wrapper.
 *
 * GAP (declared): a Codex `session_index.jsonl` name is not read here (the rollout's own `thread_name_updated` is; the
 * listing still reads the index file). A first message that sits beyond {@link HEAD_MAX_BYTES} gives no fallback title.
 */

/** The most one tick reads of one ferret's transcript: whole records only, the rest waits for the next tick. */
export const TICK_READ_MAX_BYTES = 4 * 1024 * 1024;
/** How far into a transcript the first message is looked for (the index's own head read). */
const HEAD_MAX_BYTES = 256 * 1024;
/** The most hand-off documents asked for in one look: the first message is one of the first few. */
const HANDOFF_LOOKUPS_MAX = 3;

/** Where a ferret's transcript was read to: the file's token and the offset just past its last complete record. */
interface TitleCursor {
  readonly token: string;
  readonly offset: number;
}

/** What one read of a ferret's transcript found: bytes from `from` on of the file named by `token`, whose format is `format`. */
interface TitleRead {
  readonly format: TranscriptHarness;
  readonly token: string;
  readonly from: number;
  readonly bytes: Uint8Array;
}

/**
 * THE input: the raw bytes of a ferret's own transcript after `cursor`, or `undefined` when there is nothing to read (no proved
 * transcript yet, a harness that offers none, nothing new). A cursor for another file (a new token) or beyond the end reads
 * from the start. The ferret-tail's `records-appended` feed replaces this one function (W1-5).
 */
export type ReadFrom = (ferret: string, cursor: TitleCursor | undefined) => Promise<TitleRead | undefined>;

/** {@link ReadFrom} over the proved transcript handle Conversation's reader already holds (`Harness.transcriptBytes`). */
export function readFromHandle(
  open: (ferret: string) => Promise<HarnessTranscriptBytes | undefined | 'unsupported'>,
): ReadFrom {
  return async (ferret, cursor) => {
    const handle = await open(ferret);
    if (handle === undefined || handle === 'unsupported') return undefined;
    try {
      const same = cursor !== undefined && cursor.token === handle.file && cursor.offset <= handle.size;
      const from = same ? cursor.offset : 0;
      if (from >= handle.size) return undefined;
      const bytes = await handle.read(from, Math.min(handle.size - from, TICK_READ_MAX_BYTES));
      return { format: handle.format, token: handle.file, from, bytes };
    } catch (error) {
      // A transcript replaced under the handle is read again, from its start, by the next tick.
      if (error instanceof HarnessTranscriptReplaced) return undefined;
      throw error;
    } finally {
      await handle.close().catch(() => undefined);
    }
  };
}

interface Memo {
  token: string;
  offset: number;
  /** The text read so far from the start, kept only until the first message is found (or the head is past). */
  head: string | undefined;
  brief: string | undefined;
  /** The hand-off documents the head's pointers named, by pointer path (read once, kept until the head is released). */
  documents: Map<string, string>;
  wrapperWords: ReadonlySet<string>;
  /** The opening reached the CLI as a hand-off pointer: the document's words are then the ONLY source of the generated name. */
  fileBacked: boolean;
  chosen: string | undefined;
  generated: string | undefined;
  /** The title last offered to the ferret: an unchanged title is not offered again. */
  offered: string | undefined;
}

export interface TitleFollowerNeeds {
  readonly readFrom: ReadFrom;
  readonly parsers: Readonly<Record<string, IndexParser>>;
  /** Scrubs a title with the vault's values (one read per batch). */
  readonly scrubbing: ScrubBatch;
  readonly adoptTitle: (ferret: string, title: string) => Promise<'adopted' | 'kept'>;
  /** The document a hand-off pointer names, from the ferret's own turn store; `undefined` when it cannot be read. */
  readonly handoffDocument?: (ferret: string, pointer: HandoffPointer) => Promise<string | undefined>;
}

/** Whether the first message that says anything (or, unread, the first pointer) reached the CLI as a hand-off pointer. */
function openedByPointer(events: readonly TranscriptEvent[], documents: HandoffDocuments): boolean {
  for (const event of events) {
    if (!isOwnerMessage(event)) continue;
    if (parseHandoffPointer(event.text) !== null) return true;
    if (spokenText(event.text, documents) !== undefined) return false;
  }
  return false;
}

const decode = (bytes: Uint8Array): string => new TextDecoder('utf-8').decode(bytes);

export class TitleFollower {
  readonly #memos = new Map<string, Memo>();

  constructor(private readonly needs: TitleFollowerNeeds) {}

  /**
   * One tick for the ferrets the sweep still has a reason to watch (ferret id -> its harness conversation id): reads what each
   * wrote since the last tick and offers the title it now has. A ferret no longer watched is forgotten. A ferret whose read
   * fails does not stop the others; the first failure is thrown after them.
   */
  async follow(watching: ReadonlySet<string>): Promise<void> {
    for (const known of this.#memos.keys()) if (!watching.has(known)) this.#memos.delete(known);
    let failure: unknown;
    for (const ferret of watching) {
      try {
        await this.#follow(ferret);
      } catch (error) {
        // What was read is not trusted to have been acted on: the ferret is read again from its start by the next tick.
        this.#memos.delete(ferret);
        failure ??= error;
      }
    }
    if (failure !== undefined) throw failure;
  }

  async #follow(ferret: string): Promise<void> {
    const memo = this.#memos.get(ferret);
    const read = await this.needs.readFrom(
      ferret,
      memo === undefined ? undefined : { token: memo.token, offset: memo.offset },
    );
    if (read === undefined) return;
    // Another file than the one followed: everything remembered about the old one is void (what was offered stays).
    const held: Memo =
      memo !== undefined && memo.token === read.token && read.from > 0
        ? memo
        : {
            token: read.token,
            offset: 0,
            head: '',
            brief: undefined,
            documents: new Map(),
            wrapperWords: new Set(),
            fileBacked: false,
            chosen: undefined,
            generated: undefined,
            offered: memo?.offered,
          };
    this.#memos.set(ferret, held);
    // Whole records only; a record that has not been fully written yet waits. A window with no record end at all is one record
    // larger than a tick reads: it cannot be a name or a first message worth waiting for, so the cursor moves past it.
    const end = completeRecordsEnd(read.bytes);
    held.offset = read.from + (end === 0 && read.bytes.length >= TICK_READ_MAX_BYTES ? read.bytes.length : end);
    if (end === 0) return;
    const text = decode(read.bytes.subarray(0, end));

    const names = transcriptNames(read.format, text);
    held.chosen = names.chosen ?? held.chosen;
    held.generated = names.generated ?? held.generated;
    if (held.head !== undefined) await this.#lookForFirstMessage(ferret, held, read.format, text);

    const title = await this.needs.scrubbing(scrub => {
      // A file-backed opening is named from the owner's recovered message alone: the CLI's title of it (a paraphrase of the
      // wrapper, or a later one) never counts, so it can neither win over the message nor undo a name already offered.
      const generated =
        held.fileBacked || held.generated === undefined || isWrapperTitle(held.generated, held.wrapperWords)
          ? undefined
          : held.generated;
      const name = held.chosen ?? generated;
      return fileTitle(
        {
          ...(name === undefined
            ? {}
            : { name, nameBy: held.chosen === undefined ? ('generated' as const) : ('owner' as const) }),
          ...(held.brief === undefined ? {} : { firstMessage: held.brief }),
        },
        scrub,
      );
    });
    if (title === null || title === held.offered) return;
    held.offered = title;
    await this.needs.adoptTitle(ferret, title);
  }

  /** Adds `text` to the head (whole lines, up to {@link HEAD_MAX_BYTES}) and looks for the first thing the owner said. */
  async #lookForFirstMessage(ferret: string, held: Memo, format: TranscriptHarness, text: string): Promise<void> {
    const room = HEAD_MAX_BYTES - (held.head?.length ?? 0);
    const piece = text.length <= room ? text : text.slice(0, text.lastIndexOf('\n', room) + 1);
    held.head = `${held.head ?? ''}${piece}`;
    const parser = this.needs.parsers[format];
    if (parser !== undefined) {
      const { events } = await parser.parse({ text: held.head, source: 'title-follower', endOfInput: true });
      await this.#readHandoffs(ferret, held, events);
      const documents: HandoffDocuments = held.documents;
      held.brief = firstSpokenBrief(events, SOURCE_TEXT_MAX, documents);
      // Read before any real message too: a CLI title made from a voice marker alone (`Voice Mode on Speak First`) describes the wrapper.
      held.wrapperWords = wrapperOnlyWords(events, documents);
      held.fileBacked = openedByPointer(events, documents);
    }
    if (held.brief !== undefined || piece.length < text.length) held.head = undefined;
  }

  /** Reads the documents the head's hand-off pointers name (the first few not yet read); one that cannot be read says nothing. */
  async #readHandoffs(ferret: string, held: Memo, events: readonly TranscriptEvent[]): Promise<void> {
    const read = this.needs.handoffDocument;
    if (read === undefined) return;
    let asked = 0;
    for (const event of events) {
      if (event.kind !== 'message' || event.role !== 'user') continue;
      const pointer = parseHandoffPointer(event.text);
      if (pointer === null || held.documents.has(pointer.path)) continue;
      if (asked++ >= HANDOFF_LOOKUPS_MAX) return;
      const document = await read(ferret, pointer);
      if (document !== undefined) held.documents.set(pointer.path, document);
    }
  }
}
