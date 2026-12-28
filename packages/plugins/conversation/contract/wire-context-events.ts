/**
 * THE CONTEXT READ OF A TRANSCRIPT (`ConversationApi.events`): what Usage needs to say where a ferret's tokens went,
 * and nothing else. It is a read PORT between two plugins of one daemon, never a route and never a wire schema, so it is
 * plain types.
 *
 * WHAT LEAVES IS NUMBERS AND SHORT NAMES. A message is its role and size, a tool result is its size, a usage record is
 * its token counts. The only strings are a tool's name and the SHORT NAME of what it acted on (a path, a command's
 * first word), masked in full before shaping and cut to {@link CONTEXT_TARGET_MAX_CHARS} by the same redaction every other
 * transcript read goes through. No message text, reasoning or result content is ever carried.
 *
 * It is read forward, a bounded number of bytes at a time, from the byte the caller names: the page says where it
 * ended (`end`) and which file it came from (`file`), so a caller that kept the last `end` reads only what was appended.
 */

/** The longest short name an event carries, in characters (after masking). */
export const CONTEXT_TARGET_MAX_CHARS = 80;

/** The fixed words a shell command can be for, decided by the reader from the masked command; only this word leaves it. */
export const CONTEXT_COMMAND_KINDS = [
  'test',
  'typecheck',
  'lint',
  'build',
  'install',
  'git',
  'ci',
  'sleep',
  'ferret',
  'search',
  'read',
] as const;
export type ContextCommandKind = (typeof CONTEXT_COMMAND_KINDS)[number];

/** Who wrote a user message: a person, another ferret (Ferretry's banner), or the harness / Ferretry itself. */
export type ContextMessageFrom = 'person' | 'ferret' | 'harness';

/** Where an event sits in the transcript file: the byte its record starts at and the record's length. */
interface ContextEventPlace {
  readonly offset: number;
  readonly length: number;
  /** The harness's own timestamp (ISO), when the record has one. */
  readonly at?: string;
}

/** One model request's usage. `input` is the UNCACHED input: cache reads and writes are counted apart, never inside it. */
interface ContextUsageEvent extends ContextEventPlace {
  readonly kind: 'usage';
  /** Parser family: cache semantics belong to the harness, never to the presence of a zero-valued field. */
  readonly harness?: string;
  readonly cachePolicy?: 'read-only' | 'write-ttl';
  /** An opaque numeric correlation handle, scoped to this reader; equal handles are one request. */
  readonly messageId?: string;
  /** The parser elided the exact request id; callers must refuse financial figures for this transcript. */
  readonly requestIdentityUnavailable?: boolean;
  readonly model?: string;
  readonly input?: number;
  readonly output?: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
  /** The write total split by retention, when the harness states it (Claude does, Codex does not). */
  readonly cacheWrite5m?: number;
  readonly cacheWrite1h?: number;
  readonly reasoning?: number;
  /** The context size the harness states for this request, and its window. */
  readonly contextTokens?: number;
  readonly contextWindow?: number;
  /** The harness's running session total, when it states one (Codex): a record whose total did not move is no request. */
  readonly sessionTotal?: number;
}

interface ContextToolCallEvent extends ContextEventPlace {
  readonly kind: 'tool-call';
  readonly callId: string;
  readonly tool: string;
  /** The short name of what the call acted on, masked and cut; absent when the call names nothing short. */
  readonly target?: string;
  /** Bytes of the call's input as the harness wrote it. */
  readonly inputBytes: number;
  /**
   * A keyed hash of what the call acted on, whole (a file path, a URL or a command line, masked first): two calls with
   * the same key acted on the same thing, within one ferret or across a pack. Opaque: it names no text and cannot be
   * reversed. For a read it includes the RANGE asked for (two sections of one file are two keys). Absent when the call names nothing.
   */
  readonly key?: string;
  /** The same hash of the place alone, set only when the call named a range: every read of the same file shares it. */
  readonly file?: string;
  /** Set when running this call again is a repeated READ: a URL fetch, or a shell command that provably only reads. */
  readonly access?: 'url' | 'command';
  /** What a shell call is for, worked out from its masked command; absent for any other call and for an unknown command. */
  readonly command?: ContextCommandKind;
  /** Codex: a script that starts no shell command and polls none (a patch, another tool called from code): not a command at all. */
  readonly noCommand?: true;
  /** Codex: a call that polls a command also starts new ones (its script runs `exec_command` too): it is a run as well. */
  readonly starts?: true;
  /** The opaque handle of the background command this call polls (Codex `wait` / `write_stdin`, Claude `TaskOutput`). */
  readonly polls?: string;
  /** The other commands the same call polls, in the order it names them (a script can poll several); `polls` is the first. */
  readonly alsoPolls?: readonly string[];
}

interface ContextToolResultEvent extends ContextEventPlace {
  readonly kind: 'tool-result';
  readonly callId: string;
  /** Bytes of the result's content as the harness wrote it. */
  readonly bytes: number;
  readonly isError: boolean;
  /** Claude: the call returned at once and its command was left running in the background; the handle is in its end report. */
  readonly background?: string;
  /** Codex: the command is still running and a later poll of the same handle will say how it ended. */
  readonly running?: string;
  /**
   * Codex: the OTHER commands of the same result that are still running (`running` is the first): one script can start several.
   * Absent for a result with one or none.
   */
  readonly alsoRunning?: readonly string[];
  /** Codex: a command of this result ended with a non-zero exit code (`ended` says it only once none is left running). */
  readonly exitFailed?: true;
  /** Codex: the output of this result's script was cut short, so whether its commands ended is not recorded (never guessed). */
  readonly endUnrecorded?: true;
  /** This result is a poll's answer: the command it polled has ended, and did or did not fail. */
  readonly ended?: { readonly failed: boolean };
}

interface ContextMessageEvent extends ContextEventPlace {
  readonly kind: 'message';
  readonly role: 'user' | 'assistant' | 'developer' | 'system' | 'tool';
  /** Bytes of the message text. */
  readonly bytes: number;
  /** Text the harness wrote into the user channel itself, never something a person said. */
  readonly harness: boolean;
  /** On an answer the harness wrote itself: the request was turned away before any model ran, so it cost nothing. */
  readonly turnedAway?: true;
  /**
   * On a USER message: who wrote it. `ferret` when Ferretry's banner opens the text; that is the harness's own record where it
   * has one (Claude's channel origin writes the same banner), and otherwise a GUESS, since a person can type a banner.
   */
  readonly from?: ContextMessageFrom;
  /**
   * A message that reports a background command ended: its opaque handle and whether it failed. `queued` means Claude Code wrote the
   * report as a queued attachment while it was busy (it is no chat message and is no part of Context's numbers): it can only say
   * when the command ended, never that the ferret stopped to hear of it.
   */
  readonly ended?: { readonly task: string; readonly failed: boolean; readonly queued?: true };
}

interface ContextCompactionEvent extends ContextEventPlace {
  readonly kind: 'compaction';
  readonly trigger?: 'manual' | 'auto';
  readonly tokensBefore?: number;
  readonly tokensAfter?: number;
}

interface ContextSettingsEvent extends ContextEventPlace {
  readonly kind: 'settings';
  readonly harness?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly tier?: string;
}

interface ContextTurnEvent extends ContextEventPlace {
  readonly kind: 'turn';
  readonly state: 'started' | 'completed' | 'aborted';
}

/**
 * A model or a try left something the other kinds do not carry: thinking, or a try that failed (Claude Code writes those apart from
 * its last failed answer). It has no figures: it says only that not everything asked was turned away at the door.
 */
interface ContextOtherEvent extends ContextEventPlace {
  readonly kind: 'other';
}

export type ContextEvent =
  | ContextUsageEvent
  | ContextToolCallEvent
  | ContextToolResultEvent
  | ContextMessageEvent
  | ContextCompactionEvent
  | ContextSettingsEvent
  | ContextTurnEvent
  | ContextOtherEvent;

export interface ContextEventsOptions {
  /** The byte to read from: `0` (or absent) for the whole file, a page's `end` to read on. It starts on the next whole record. */
  readonly from?: number;
  /** The `file` an earlier page carried: a different file is refused, since its offsets name another conversation. */
  readonly file?: string;
  /** Checkpoint of the folded prefix returned by the previous page; a mismatch refuses stale financial figures. */
  readonly checkpoint?: string;
  /** The most bytes one page reads; the daemon's own bound when absent, and never more than it. */
  readonly maxBytes?: number;
  /** Validate the saved revision without parsing another record (warm backoff/budget checks). */
  readonly validateOnly?: boolean;
}

/** One page of context events, oldest first. */
export interface ContextEventPage {
  readonly v: 1;
  /** End of the inherited transcript prefix, from Ferrets' trusted fork receipt, repeated on every page. */
  readonly spendFromOffset?: number;
  /** Original birth of the ferret, from its trusted record; absent birth leaves legacy ownership unknown. */
  readonly ownerCreatedAt?: string;
  /** An opaque token naming the transcript file (never its path). */
  readonly file: string;
  /** Opaque hash of the bounded prefix suffix plus its reader generation, validated before resuming. */
  readonly checkpoint?: string;
  /** The byte this page began reading at. */
  readonly from: number;
  /** The byte after the last WHOLE record this page went through: where the next page starts. */
  readonly end: number;
  /** The file's size when the page was read: `end < size` means more is owed. */
  readonly size: number;
  /** A complete malformed accounting record was skipped; figures are a floor. */
  readonly incompleteUsage?: boolean;
  readonly events: readonly ContextEvent[];
}
