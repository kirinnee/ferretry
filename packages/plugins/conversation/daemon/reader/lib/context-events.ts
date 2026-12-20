/**
 * THE CONTEXT READ (`ConversationApi.events`): a transcript's events reduced to numbers and short names for Usage's
 * context analysis (see `contract/wire-context-events.ts` for what leaves and why).
 *
 * Two things are decided here and nowhere else:
 *  - what a tool call "acted on" ({@link targetOf}): a path, a URL, a pattern or the FIRST LINE of a command, and
 *  - that every such name is masked before it leaves, in ONE redaction read per page, exactly as the text reads are.
 * Message text, reasoning and result content are measured (bytes) and dropped; nothing else of them is carried.
 */
import {
  CONTEXT_TARGET_MAX_CHARS,
  type ContextEvent,
  type ContextEventPage,
  type ContextEventsOptions,
} from '../../../contract/index.ts';
import { isLargeStringReferenceNote } from './transcript/large-strings.ts';
import type { TranscriptEvent, TranscriptJsonValue } from './transcript/types.ts';
import type { TranscriptReadRedactor } from './reads.ts';

/** The most bytes one page reads when the caller names none, and the most it ever reads. */
export const CONTEXT_PAGE_BYTES = 4 * 1024 * 1024;

/** What the stream beneath reports (`FileTranscriptReads.events`); refusals are reported apart from content. */
export type ContextStreamResult =
  | { readonly kind: 'unresolved' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'stale' }
  | {
      readonly kind: 'read';
      readonly events: readonly TranscriptEvent[];
      readonly from: number;
      readonly end: number;
      readonly size: number;
      readonly file: string;
      readonly checkpoint?: string;
      readonly spendFromOffset?: number;
      readonly ownerCreatedAt?: string;
    };

export interface ContextEventStream {
  events(
    ferret: string,
    query: { readonly from: number; readonly file?: string; readonly checkpoint?: string; readonly maxBytes: number },
  ): Promise<ContextStreamResult>;
}

/** Why a page could not be read, in the reader's own failure words. */
export class ContextEventsError extends Error {
  constructor(
    readonly failure: 'no_transcript' | 'transcript_unreadable' | 'unsupported' | 'log_cursor_stale',
    message: string,
  ) {
    super(message);
    this.name = 'ContextEventsError';
  }
}

const object = (value: TranscriptJsonValue): { readonly [key: string]: TranscriptJsonValue } | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as { readonly [key: string]: TranscriptJsonValue })
    : undefined;

const text = (value: TranscriptJsonValue | undefined): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined;

/** The fields a harness names a path or URL in, in the order they are tried. */
const PLACE_KEYS = ['file_path', 'path', 'notebook_path', 'filePath', 'url', 'pattern', 'query'] as const;

const firstLine = (value: string): string => value.trimStart().split('\n', 1)[0] ?? '';

/** The command a shell call runs: Claude's `command` string, Codex's `cmd` string or `command` argv. */
const commandOf = (input: { readonly [key: string]: TranscriptJsonValue }): string | undefined => {
  const named = text(input.command) ?? text(input.cmd);
  if (named !== undefined) return named;
  const argv = input.command;
  return Array.isArray(argv) && argv.every(part => typeof part === 'string') ? argv.join(' ') : undefined;
};

/**
 * The unmasked short name of what a call acted on: its place (a path, URL or pattern) first, else the first line of its
 * command; absent when its input names neither. The cut comes before masking so a very long command is never held
 * whole, and again after it, since masking may lengthen.
 */
export function targetOf(input: TranscriptJsonValue): string | undefined {
  const fields = object(input);
  if (fields === undefined) return undefined;
  for (const key of PLACE_KEYS) {
    const place = text(fields[key]);
    if (place !== undefined) return firstLine(place).slice(0, CONTEXT_TARGET_MAX_CHARS * 2);
  }
  const command = commandOf(fields);
  return command === undefined ? undefined : firstLine(command).slice(0, CONTEXT_TARGET_MAX_CHARS * 2);
}

const bytesOf = (value: string): number => new TextEncoder().encode(value).byteLength;

/** The size a JSON value takes as the harness wrote it (never its content). */
const jsonBytes = (value: TranscriptJsonValue): number => bytesOf(JSON.stringify(value));

const placeOf = (event: TranscriptEvent): { offset: number; length: number; at?: string } => ({
  offset: event.byteOffset ?? 0,
  length: event.byteLength ?? 0,
  ...(event.timestamp === undefined ? {} : { at: event.timestamp }),
});

/** The context event for one transcript event, or none for a kind the analysis does not read. The target is masked by the caller. */
function projected(event: TranscriptEvent): { readonly event: ContextEvent; readonly target?: string } | undefined {
  const place = placeOf(event);
  switch (event.kind) {
    case 'usage': {
      const { usage } = event;
      return {
        event: {
          kind: 'usage',
          harness: event.harness,
          ...(event.cachePolicy === undefined ? {} : { cachePolicy: event.cachePolicy }),
          ...place,
          ...(event.messageId === undefined ? {} : { messageId: event.messageId }),
          ...(event.messageId !== undefined && isLargeStringReferenceNote(event.messageId)
            ? { requestIdentityUnavailable: true }
            : {}),
          ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
          ...(usage.model === undefined ? {} : { model: usage.model }),
          ...(usage.inputTokens === undefined ? {} : { input: usage.inputTokens }),
          ...(usage.outputTokens === undefined ? {} : { output: usage.outputTokens }),
          ...(usage.cachedInputTokens === undefined ? {} : { cacheRead: usage.cachedInputTokens }),
          ...(usage.cacheCreationInputTokens === undefined ? {} : { cacheWrite: usage.cacheCreationInputTokens }),
          ...(usage.cacheWrite5mInputTokens === undefined ? {} : { cacheWrite5m: usage.cacheWrite5mInputTokens }),
          ...(usage.cacheWrite1hInputTokens === undefined ? {} : { cacheWrite1h: usage.cacheWrite1hInputTokens }),
          ...(usage.reasoningTokens === undefined ? {} : { reasoning: usage.reasoningTokens }),
          ...(usage.contextTokens === undefined ? {} : { contextTokens: usage.contextTokens }),
          ...(usage.contextWindow === undefined ? {} : { contextWindow: usage.contextWindow }),
          ...(usage.sessionTotalTokens === undefined ? {} : { sessionTotal: usage.sessionTotalTokens }),
        },
      };
    }
    case 'tool-call': {
      const target = targetOf(event.call.input);
      return {
        event: {
          kind: 'tool-call',
          ...place,
          callId: event.call.id,
          tool: event.call.name,
          inputBytes: jsonBytes(event.call.input),
        },
        ...(target === undefined ? {} : { target }),
      };
    }
    case 'tool-result':
      return {
        event: {
          kind: 'tool-result',
          ...place,
          callId: event.result.callId,
          bytes: event.result.text === undefined ? jsonBytes(event.result.content) : bytesOf(event.result.text),
          isError: event.result.isError,
        },
      };
    case 'message':
      return {
        event: {
          kind: 'message',
          ...place,
          role: event.role,
          // A compaction's summary is the harness tidying its own context, and its size is already the compaction's `tokensAfter`.
          bytes: event.compactSummary === true ? 0 : bytesOf(event.text),
          harness: event.inputSource === 'harness' || event.compactSummary === true,
        },
      };
    case 'compaction':
      return {
        event: {
          kind: 'compaction',
          ...place,
          ...(event.trigger === undefined ? {} : { trigger: event.trigger }),
          ...(event.tokensBefore === undefined ? {} : { tokensBefore: event.tokensBefore }),
          ...(event.tokensAfter === undefined ? {} : { tokensAfter: event.tokensAfter }),
        },
      };
    case 'settings':
      return {
        event: {
          kind: 'settings',
          harness: event.harness,
          ...place,
          ...(event.settings.model === undefined ? {} : { model: event.settings.model }),
          ...(event.settings.reasoningEffort === undefined ? {} : { effort: event.settings.reasoningEffort }),
          ...(event.settings.serviceTier === undefined ? {} : { tier: event.settings.serviceTier }),
        },
      };
    case 'turn':
      return {
        event: {
          kind: 'turn',
          ...place,
          state: event.state,
          ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
        },
      };
    default:
      return undefined;
  }
}

/** The reader's context events, read a bounded page at a time and masked. */
export class ContextEventReads {
  constructor(
    private readonly stream: ContextEventStream,
    private readonly redactor: TranscriptReadRedactor,
  ) {}

  async page(ferret: string, options: ContextEventsOptions = {}): Promise<ContextEventPage> {
    const from = options.from ?? 0;
    const maxBytes = Math.min(Math.max(options.maxBytes ?? CONTEXT_PAGE_BYTES, 1), CONTEXT_PAGE_BYTES);
    const read = await this.stream.events(ferret, {
      from,
      maxBytes,
      ...(options.file === undefined ? {} : { file: options.file }),
      ...(options.checkpoint === undefined ? {} : { checkpoint: options.checkpoint }),
    });
    if (read.kind === 'unresolved')
      throw new ContextEventsError(
        'no_transcript',
        `ferret ${ferret} has no transcript this daemon can prove is its own`,
      );
    if (read.kind === 'unsupported')
      throw new ContextEventsError(
        'unsupported',
        `ferret ${ferret}'s harness offers no transcript bytes to read per turn`,
      );
    if (read.kind === 'unreadable')
      throw new ContextEventsError(
        'transcript_unreadable',
        `ferret ${ferret} has a proved transcript, but it could not be read`,
      );
    if (read.kind === 'stale')
      throw new ContextEventsError(
        'log_cursor_stale',
        `ferret ${ferret}'s transcript is not the file those offsets came from`,
      );
    const events = await this.redactor.batch(async scrub => {
      const out: ContextEvent[] = [];
      for (const item of read.events) {
        const kept = projected(item);
        if (kept === undefined) continue;
        if (kept.target === undefined || kept.event.kind !== 'tool-call') {
          out.push(kept.event);
          continue;
        }
        const masked = (await scrub.text(kept.target)).slice(0, CONTEXT_TARGET_MAX_CHARS);
        out.push({ ...kept.event, target: masked });
      }
      return out;
    });
    return {
      v: 1,
      file: read.file,
      from: read.from,
      end: read.end,
      size: read.size,
      events,
      ...(read.checkpoint === undefined ? {} : { checkpoint: read.checkpoint }),
      ...(read.spendFromOffset === undefined ? {} : { spendFromOffset: read.spendFromOffset }),
      ...(read.ownerCreatedAt === undefined ? {} : { ownerCreatedAt: read.ownerCreatedAt }),
    };
  }
}
