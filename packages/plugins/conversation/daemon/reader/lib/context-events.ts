/**
 * THE CONTEXT READ (`ConversationApi.events`): a transcript's events reduced to numbers and short names for Usage's
 * context analysis (see `contract/wire-context-events.ts` for what leaves and why).
 *
 * Two things are decided here and nowhere else:
 *  - the constrained label a tool call may carry: a tool identifier, file basename or first command word, and
 *  - that WHOLE source strings are masked before selecting or cutting a label, in one redaction read per page.
 * Message text, reasoning and result content are measured (bytes) and dropped; nothing else of them is carried.
 */
import {
  CONTEXT_TARGET_MAX_CHARS,
  type ContextEvent,
  type ContextEventPage,
  type ContextEventsOptions,
} from '../../../contract/index.ts';
import { commandKindOf } from './command-kind.ts';
import { isReadOnlyCommand, isStableAbsolute, namesPlaceOutright } from './read-only-command.ts';
import {
  endedBy,
  endReport,
  leftRunning,
  messageFrom,
  namesExecCommand,
  polledHandles,
  startsNoCommand,
  shellCommandOf,
  scriptOutcome,
} from './time-facts.ts';
import { isLargeStringReferenceNote } from './transcript/large-strings.ts';
import type { TranscriptEvent, TranscriptJsonValue } from './transcript/types.ts';
import type { TranscriptReadRedactor, TranscriptReadScrub } from './reads.ts';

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
      readonly incompleteUsage?: boolean;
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
    query: {
      readonly from: number;
      readonly file?: string;
      readonly checkpoint?: string;
      readonly maxBytes: number;
      readonly validateOnly?: boolean;
    },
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
const PLACE_KEYS = ['file_path', 'path', 'notebook_path', 'filePath'] as const;

const firstLine = (value: string): string => value.trimStart().split('\n', 1)[0] ?? '';

/** The command a shell call runs: Claude's `command` string, Codex's `cmd` string or `command` argv. */
const commandOf = (input: { readonly [key: string]: TranscriptJsonValue }): string | undefined => {
  const named = text(input.command) ?? text(input.cmd);
  if (named !== undefined) return named;
  const argv = input.command;
  return Array.isArray(argv) && argv.every(part => typeof part === 'string') ? argv.join(' ') : undefined;
};

/**
 * A label from ALREADY REDACTED source text. URLs, queries and arbitrary arguments carry no safe short label.
 * Redaction must see the whole value first: cutting a known secret can turn it into an unrecognizable prefix.
 */
export function targetOf(input: TranscriptJsonValue): string | undefined {
  const fields = object(input);
  if (fields === undefined) return undefined;
  for (const key of PLACE_KEYS) {
    const place = text(fields[key]);
    if (place !== undefined) {
      const name = firstLine(place).split(/[\\/]/u).at(-1) ?? '';
      return /^[A-Za-z0-9_. -]+$/u.test(name) ? name.slice(0, CONTEXT_TARGET_MAX_CHARS) : undefined;
    }
  }
  const command = commandOf(fields);
  const word = command?.trimStart().split(/\s/u, 1)[0];
  if (word === undefined || !/^[A-Za-z0-9_./-]+$/u.test(word)) return undefined;
  return word.split('/').at(-1)?.slice(0, CONTEXT_TARGET_MAX_CHARS) || undefined;
}

interface ToolLabel {
  readonly name: string;
  readonly target?: string;
  /** The call's whole masked input (path and range, URL, command line): kept inside the reader, only ever hashed into `key`. */
  readonly identity?: string;
  /** The same without the range, set only when the call named one: hashed into `file`. */
  readonly place?: string;
  /** A repeated call of this kind is a repeated read: a URL fetch, or a command that provably only reads. */
  readonly access?: 'url' | 'command';
}

/** The fields whose values, whole, say what a call acted on (a path, a URL, a command line). */
const IDENTITY_KEYS = [...PLACE_KEYS, 'url', 'uri', 'command', 'cmd'] as const;
/** The fields that say WHICH PART of a place a call read: two reads of one file with different ranges are different reads. */
const RANGE_KEYS = [
  'offset',
  'limit',
  'start_line',
  'end_line',
  'startLine',
  'endLine',
  'line_start',
  'line_end',
  'line',
  'lines',
  'view_range',
  'range',
  'pages',
] as const;
/** The tools that fetch a URL, and the tools that run a shell command. */
const URL_TOOLS = new Set(['webfetch', 'web_fetch', 'fetch', 'fetch_url']);
/** The fields a shell call names the folder it runs in, in the order they are tried (Codex: `workdir`). */
const FOLDER_KEYS = ['workdir', 'cwd'] as const;
const SHELL_TOOLS = new Set(['bash', 'shell', 'exec_command', 'local_shell', 'run_shell_command', 'execute_bash']);
/** The tool that loads a skill by name, and the characters a skill's name may hold. */
const SKILL_TOOL = 'skill';
const SKILL_NAME = /^[A-Za-z0-9_.:-]{1,80}$/u;

/** The absolute folder a shell call names it runs in, masked; none when it names none or a relative one. */
async function folderOf(
  source: { readonly [key: string]: TranscriptJsonValue },
  scrub: TranscriptReadScrub,
): Promise<string | undefined> {
  for (const key of FOLDER_KEYS) {
    const value = source[key];
    if (typeof value !== 'string') continue;
    // Exactly as recorded: a trailing space names another folder.
    const masked = await scrub.text(value);
    // Only a stable absolute path says which folder it is: `/proc/self/cwd` and `..` walk back to wherever the call ran.
    if (isStableAbsolute(masked)) return masked;
  }
  return undefined;
}

async function labelOf(
  call: Extract<TranscriptEvent, { kind: 'tool-call' }>['call'],
  scrub: TranscriptReadScrub,
): Promise<ToolLabel> {
  const masked = await scrub.text(call.name);
  const name = /^[A-Za-z_][A-Za-z0-9_.:-]{0,95}$/u.test(masked) ? masked : 'tool';
  const source = object(call.input);
  if (source === undefined) return { name };
  const safe: Record<string, TranscriptJsonValue> = {};
  /** What identifies the call: an argv list keeps its argument boundaries (each part masked alone, kept as a JSON array). */
  const exact: Record<string, string> = {};
  let argv = false;
  for (const key of IDENTITY_KEYS) {
    const value = source[key];
    if (typeof value === 'string') safe[key] = exact[key] = await scrub.text(value);
    else if (Array.isArray(value) && value.every(part => typeof part === 'string')) {
      safe[key] = await scrub.text(value.join(' '));
      const parts: string[] = [];
      for (const part of value) parts.push(await scrub.text(part));
      exact[key] = JSON.stringify(parts);
      argv = true;
    }
  }
  const skill =
    name.toLowerCase() === SKILL_TOOL && typeof source.skill === 'string' ? await scrub.text(source.skill) : undefined;
  const target = skill !== undefined && SKILL_NAME.test(skill) ? skill : targetOf(safe);
  const place = IDENTITY_KEYS.flatMap(key => exact[key] ?? []).join('\u0000');
  const range: string[] = [];
  for (const key of RANGE_KEYS) {
    const value = source[key];
    if (typeof value === 'number') range.push(`${key}=${String(value)}`);
    else if (typeof value === 'string') range.push(`${key}=${await scrub.text(value)}`);
    else if (Array.isArray(value) && value.every(part => typeof part === 'number' || typeof part === 'string'))
      range.push(`${key}=${await scrub.text(value.join(','))}`);
  }
  const lower = name.toLowerCase();
  const command = typeof safe.command === 'string' ? safe.command : typeof safe.cmd === 'string' ? safe.cmd : undefined;
  // A command reads what is in the folder it runs in: the same text run in two folders is two reads, so the folder is
  // part of its identity. Only an absolute folder says which one it is (a relative one is relative to a folder we do not know).
  // An argv call is never classified: joining its parts would erase which words were one argument.
  const shell = SHELL_TOOLS.has(lower) && command !== undefined && !argv;
  const folder = shell ? await folderOf(source, scrub) : undefined;
  const readsOnly = shell && isReadOnlyCommand(command, folder);
  // With no folder named the command is only the same read when every place it reads is named outright.
  const placed = readsOnly && (folder !== undefined || namesPlaceOutright(command));
  const access =
    URL_TOOLS.has(lower) && (typeof safe.url === 'string' || typeof safe.uri === 'string')
      ? ('url' as const)
      : placed
        ? ('command' as const)
        : undefined;
  const where = shell && folder !== undefined && place !== '' ? `${place}\u0000folder=${folder}` : place;
  return {
    name,
    ...(target === undefined ? {} : { target }),
    ...(where === '' ? {} : { identity: range.length === 0 ? where : `${where}\u0001${range.join('\u0000')}` }),
    ...(place === '' || range.length === 0 ? {} : { place }),
    ...(access === undefined || place === '' ? {} : { access }),
  };
}

const bytesOf = (value: string): number => new TextEncoder().encode(value).byteLength;

/** The size a JSON value takes as the harness wrote it (never its content). */
const jsonBytes = (value: TranscriptJsonValue): number => bytesOf(JSON.stringify(value));

const placeOf = (event: TranscriptEvent): { offset: number; length: number; at?: string } => ({
  offset: event.byteOffset ?? 0,
  length: event.byteLength ?? 0,
  ...(event.timestamp === undefined || !Number.isFinite(Date.parse(event.timestamp))
    ? {}
    : { at: new Date(event.timestamp).toISOString() }),
});

/** The context event for one transcript event, or none for a kind the analysis does not read. The target is masked by the caller. */
function projected(
  event: TranscriptEvent,
  label?: ToolLabel,
): { readonly event: ContextEvent; readonly target?: string } | undefined {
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
      const target = label?.target;
      return {
        event: {
          kind: 'tool-call',
          ...place,
          callId: event.call.id,
          tool: label?.name ?? 'tool',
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
          ...(event.turnedAway === true ? { turnedAway: true as const } : {}),
        },
      };
    case 'reasoning':
    case 'error':
      return { event: { kind: 'other', ...place } };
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
        },
      };
    default:
      return undefined;
  }
}

/** The reader's context events, read a bounded page at a time and masked. */
export class ContextEventReads {
  /** Numeric handles scoped to this read service; original ids never cross the port or become fold keys. */
  #opaque(file: string, kind: string, id: string): string {
    return this.correlate(JSON.stringify([file, kind, id]));
  }
  constructor(
    private readonly stream: ContextEventStream,
    private readonly redactor: TranscriptReadRedactor,
    private readonly correlate: (source: string) => string,
    private readonly yieldToLoop: () => Promise<void> = async () => undefined,
  ) {}

  async page(ferret: string, options: ContextEventsOptions = {}): Promise<ContextEventPage> {
    const from = options.from ?? 0;
    const maxBytes = Math.min(Math.max(options.maxBytes ?? CONTEXT_PAGE_BYTES, 1), CONTEXT_PAGE_BYTES);
    const read = await this.stream.events(ferret, {
      from,
      maxBytes,
      ...(options.validateOnly ? { validateOnly: true } : {}),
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
    // Parallel small transcripts must yield between parsing, projection and the consumer fold too.
    await this.yieldToLoop();
    const events = await this.redactor.batch(async scrub => {
      const out: ContextEvent[] = [];
      const display = async (value: string | undefined): Promise<string | undefined> =>
        value === undefined ? undefined : (await scrub.text(value)).slice(0, CONTEXT_TARGET_MAX_CHARS);
      for (const [index, raw] of read.events.entries()) {
        if (index > 0 && index % 64 === 0) await this.yieldToLoop();
        let item = raw;
        const namespace = JSON.stringify([ferret, read.file]);
        if (raw.kind === 'usage')
          item = {
            ...raw,
            ...(raw.messageId === undefined ? {} : { messageId: this.#opaque(namespace, 'request', raw.messageId) }),
            usage: { ...raw.usage, model: await display(raw.usage.model) },
          };
        else if (raw.kind === 'settings')
          item = {
            ...raw,
            settings: {
              model: await display(raw.settings.model),
              reasoningEffort: await display(raw.settings.reasoningEffort),
              serviceTier: await display(raw.settings.serviceTier),
            },
          };
        else if (raw.kind === 'tool-call')
          item = { ...raw, call: { ...raw.call, id: this.#opaque(namespace, 'tool', raw.call.id) } };
        else if (raw.kind === 'tool-result')
          item = { ...raw, result: { ...raw.result, callId: this.#opaque(namespace, 'tool', raw.result.callId) } };
        if (item.timestamp !== undefined) item = { ...item, timestamp: await scrub.text(item.timestamp) };
        const label = item.kind === 'tool-call' ? await labelOf(item.call, scrub) : undefined;
        let kept = projected(item, label);
        if (kept === undefined) continue;
        // What the call acted on, whole, as a keyed hash: equal inputs share it across every ferret of this daemon.
        if (kept.event.kind === 'tool-call' && label?.identity !== undefined) {
          const hashed = (text: string): string => this.correlate(JSON.stringify(['input', text])).slice(-20);
          kept = {
            ...kept,
            event: {
              ...kept.event,
              key: hashed(label.identity),
              ...(label.place === undefined ? {} : { file: hashed(label.place) }),
              ...(label.access === undefined ? {} : { access: label.access }),
            },
          };
        }
        // What the timeline needs: what a shell call is for, the command it polls, how a command was left running or ended,
        // and who wrote a user message. Each is a fixed word or an opaque handle; none carries text.
        // The fixed KIND word (session, cell, task) stays in front of the opaque part: the fold needs to tell a session, which
        // goes on after a restart of nothing, from a cell number, which starts again. The number itself never leaves.
        const handle = (raw: string): string =>
          `${raw.slice(0, raw.indexOf(':'))}:${this.#opaque(namespace, 'task', raw)}`;
        if (kept.event.kind === 'tool-call' && item.kind === 'tool-call') {
          const raw = shellCommandOf(item.call.name, item.call.input);
          const command = raw === undefined ? undefined : commandKindOf(await scrub.text(raw.slice(0, 20_000)));
          const [polled, ...alsoPolled] = polledHandles(item.call.name, item.call.input);
          kept = {
            ...kept,
            event: {
              ...kept.event,
              ...(command === undefined ? {} : { command }),
              ...(polled === undefined ? {} : { polls: handle(polled) }),
              ...(alsoPolled.length === 0 ? {} : { alsoPolls: alsoPolled.map(handle) }),
              // A script that polls one command may start others in the same breath.
              ...(polled !== undefined && (raw !== undefined || namesExecCommand(item.call.input))
                ? { starts: true as const }
                : {}),
              ...(startsNoCommand(item.call.name, item.call.input) ? { noCommand: true as const } : {}),
            },
          };
        } else if (kept.event.kind === 'tool-result' && item.kind === 'tool-result') {
          const body = item.result.text ?? '';
          // A Codex script's result carries its commands' own JSON: which sessions still run and which ended. Where that says
          // nothing (plain text, an older shape) the headline words decide, as before.
          const outcome = scriptOutcome(item.result.content, item.result.text);
          const left = outcome === undefined ? leftRunning(body) : undefined;
          const ended = outcome === undefined ? endedBy(body) : outcome.ended;
          kept = {
            ...kept,
            event: {
              ...kept.event,
              ...(left?.kind === 'background' ? { background: handle(left.handle) } : {}),
              ...(left?.kind === 'running' ? { running: handle(left.handle) } : {}),
              ...(outcome === undefined || outcome.running.length === 0
                ? {}
                : { running: handle(outcome.running[0] as string) }),
              ...(outcome === undefined || outcome.running.length < 2
                ? {}
                : { alsoRunning: outcome.running.slice(1).map(handle) }),
              ...(outcome?.exitFailed === true ? { exitFailed: true as const } : {}),
              ...(outcome?.cut === true ? { endUnrecorded: true as const } : {}),
              ...(ended === undefined ? {} : { ended }),
            },
          };
        } else if (kept.event.kind === 'message' && item.kind === 'message') {
          const report = item.role === 'user' ? endReport(item.text) : undefined;
          kept = {
            ...kept,
            event: {
              ...kept.event,
              ...(item.role === 'user'
                ? {
                    from:
                      report === undefined ? messageFrom({ text: item.text, harness: kept.event.harness }) : 'harness',
                  }
                : {}),
              ...(report === undefined
                ? {}
                : {
                    ended: {
                      task: handle(report.handle),
                      failed: report.failed,
                      ...(item.inputSource === 'native-queue' ? { queued: true as const } : {}),
                    },
                  }),
            },
          };
        }
        if (kept.target === undefined || kept.event.kind !== 'tool-call') {
          out.push(
            raw.kind === 'usage' &&
              raw.messageId !== undefined &&
              isLargeStringReferenceNote(raw.messageId) &&
              kept.event.kind === 'usage'
              ? { ...kept.event, requestIdentityUnavailable: true }
              : kept.event,
          );
          continue;
        }
        out.push({ ...kept.event, target: kept.target });
      }
      // The scans above ran over UNMASKED text: reset the engine's `RegExp` statics so none keeps a piece of it.
      /(?:)/u.exec('');
      return out;
    });
    await this.yieldToLoop();
    return {
      v: 1,
      file: read.file,
      from: read.from,
      end: read.end,
      size: read.size,
      events,
      ...(read.incompleteUsage ? { incompleteUsage: true } : {}),
      ...(read.spendFromOffset === undefined ? {} : { spendFromOffset: read.spendFromOffset }),
      ...(read.ownerCreatedAt === undefined ? {} : { ownerCreatedAt: read.ownerCreatedAt }),
      ...(read.checkpoint === undefined ? {} : { checkpoint: read.checkpoint }),
    };
  }
}
