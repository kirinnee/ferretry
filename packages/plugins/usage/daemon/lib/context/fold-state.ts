import type { AddedItem, CacheMissReason } from '../../../contract/index.ts';
import { type CommandState, type CommandSummary, emptyCommands, summarizeCommands } from './command-cost.ts';

/**
 * What the context fold keeps of ONE ferret, in memory: everything it needs to read on from the byte it stopped at,
 * and nothing of the transcript's text. The bounded LRU discards it on eviction or daemon restart.
 *
 * BOUNDED BY CONSTRUCTION. A transcript can be hundreds of MB, so the state is not: turns keep the newest
 * {@link KEPT_TURNS} rows (older ones live on in the totals), growth is thinned to {@link KEPT_POINTS}, and tools, pending
 * calls and compactions are capped, with what overflows folded into a count and never lost from a total.
 */

/** What a fold says when some request had incomplete usage: Context's own sentence, said by every figure built on it. */
export const INCOMPLETE_USAGE_NOTE =
  'Some requests have incomplete usage records. Figures are a floor for complete requests.';

export const KEPT_TURNS = 300;
/** The costliest turns that have fallen out of {@link KEPT_TURNS}: a pack of 12 000 turns still names its most expensive ones. */
export const KEPT_COSTLY = 20;
export const KEPT_POINTS = 600;
export const KEPT_MISSES = 200;
export const KEPT_COMPACTIONS = 50;
export const KEPT_TOOLS = 80;
export const KEPT_PENDING_CALLS = 256;
/** MCP servers and skills whose calls are counted, and the call ids remembered so a repeated record counts once. */
export const KEPT_USES = 80;
export const KEPT_SEEN_CALLS = 512;
/** File reads tracked for repeats, the large results tracked for "not touched again", and the turns one read names as evidence. */
export const KEPT_READS = 200;
export const KEPT_BIG_RESULTS = 40;
export const KEPT_READ_TURNS = 8;
/** A file read this large (estimated tokens) is worth asking whether anything touched the file again. */
export const BIG_RESULT_TOKENS = 1_500;
/** A cost window's bucket: calls are summed per 15 minutes, so a window's edge is only known to that much. */
export const WINDOW_BUCKET_MS = 15 * 60_000;
/** How far back a fold remembers what it spent (the longest rolling window). */
export const WINDOW_SPAN_MS = 7 * 24 * 60 * 60_000;
/**
 * THE ONE EDGE of a rolling window: the start of the first bucket that holds any part of "the last `spanMs` before `nowMs`".
 * The fold prunes with it and the reader sums with it, so what the reader counts is never something the fold dropped.
 */
export const windowFloor = (nowMs: number, spanMs: number): number =>
  Math.floor((nowMs - spanMs) / WINDOW_BUCKET_MS) * WINDOW_BUCKET_MS;
/** Cells (bucket x login x model) kept; past it the OLDEST go and `windowsEvictedThrough` says how far back they reached. */
export const KEPT_WINDOW_KEYS = 1_024;
/** Candidate items one turn keeps while it is open; the row shows the largest few. */
export const KEPT_ITEMS = 8;
/** The tool name the overflow of a full tool table is counted under. */
export const OTHER_TOOLS = '(other tools)';

/** The newest model request of a ferret: what the miss rules compare the next one to, and what a repeated record replaces. */
export interface LastCall {
  readonly harness: string | undefined;
  readonly cachePolicy: 'read-only' | 'write-ttl' | undefined;
  readonly messageId: string | undefined;
  readonly at: number;
  readonly model: string | undefined;
  readonly billed: number;
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cacheWrite5m: number | undefined;
  readonly cacheWrite1h: number | undefined;
  readonly reasoning: number | undefined;
  readonly output: number;
  readonly writeKnown: boolean;
  /** What this call added to its turn and to the totals, so a repeated record of the same reply replaces it exactly. */
  readonly costMicros: number | undefined;
  readonly costWhy: string | undefined;
}

/** The financial contribution of a named request. Its latest record replaces it even after its turn row was evicted. */
export interface CallContribution {
  readonly uncertain?: boolean;
  readonly at: number;
  readonly offset: number;
  readonly context: number;
  readonly window: number | undefined;
  readonly model: string | undefined;
  readonly sources: { fixed: number; fileReads: number; toolResults: number; messages: number };
  readonly cachePolicy: 'read-only' | 'write-ttl' | undefined;
  readonly cacheWrite1h: number;
  readonly between: { compaction: boolean; settingsChanged: boolean };
  readonly writeKnown: boolean;
  readonly turn: number;
  /** The login it ran on, fixed when it was first read: a repeated record of the request is booked where the first was. */
  readonly login: string;
  readonly history: boolean;
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
  readonly costMicros: number | undefined;
  readonly costWhy: string | undefined;
  /** The price split by what it was spent on, and whether its cache write is the cost of a wait that outlived the cache. */
  readonly parts?: {
    readonly cached: number;
    readonly written: number;
    readonly fresh: number;
    readonly output: number;
  };
  readonly rebuilt?: boolean;
}

/**
 * WHICH SIGN-IN A CALL RAN ON, as the session's move history says: who it ran on before its first move (or all along when it
 * never moved) and each move, oldest first — from `at` on it runs on `to`. A same-harness move resumes the SAME conversation
 * under another login, so a call is booked to the login in force at its own time, never to the one the session is on now.
 */
export interface LoginTimeline {
  readonly first: string | undefined;
  readonly moves: readonly { readonly at: number; readonly to: string }[];
  /** How many conversations the ferret's launches name (absent: one); more than one means the current transcript is not all of it. */
  readonly transcripts?: number;
  /** How many launches have succeeded (every one): part of the generation a cached cost was read under, never of what a fold was booked with. */
  readonly launches?: number;
}

/** The login a call is booked to when none is known (the history could not be read): its own bucket, never a guess. */
export const UNKNOWN_LOGIN = '';

/** The login in force at an instant; `UNKNOWN_LOGIN` without a timeline. A call AT a move's time ran on the login it went to. */
export function loginAt(timeline: LoginTimeline | undefined, at: number): string {
  if (timeline === undefined) return UNKNOWN_LOGIN;
  let login = timeline.first ?? UNKNOWN_LOGIN;
  for (const move of timeline.moves) {
    if (move.at > at) break;
    login = move.to;
  }
  // The key of a window cell joins its parts with a bar, so a bar in a name can never split one.
  return login.replaceAll('|', '/');
}

/** What the calls of one model in one bucket cost: priced micros, and the calls that had no price (never a 0). */
interface WindowCell {
  calls: number;
  micros: number;
  unpricedCalls: number;
}

/** What a stretch of requests cost, in USD micros, by what it was spent on (they add up to its `costMicros`). */
export interface CostParts {
  cached: number;
  /** Cache writes of a request that missed because the wait outlived the cache (`ttl-gap`): the cost of waiting. */
  rebuilt: number;
  fresh: number;
  output: number;
}

export const noParts = (): CostParts => ({ cached: 0, rebuilt: 0, fresh: 0, output: 0 });

export interface TurnDraft {
  n: number;
  startAt: number;
  endAt: number;
  calls: number;
  inCache: number;
  inNew: number;
  out: number;
  costMicros: number;
  parts: CostParts;
  unpricedCalls: number;
  costWhy: string | undefined;
  priceReasons: Record<string, number>;
  /** Distinct models of its calls (at most 4 kept) and the one of its last call. */
  models: string[];
  lastModel: string | undefined;
  /** The context before its first call (the previous turn's last) and after its last, as the harness stated them. */
  ctxBefore: number | null;
  ctxAfter: number | null;
  window: number | null;
  items: AddedItem[];
  /** Bytes of messages and tool-call inputs it added: one "Messages" item. */
  messageBytes: number;
  miss: { reason: CacheMissReason; detail: string; calls: number; size: number } | null;
  compacted: boolean;
  toolCalls: number;
}

interface Totals {
  calls: number;
  turns: number;
  inCache: number;
  inNew: number;
  /**
   * The cache writes inside `inNew` (the rest of it is uncached input). ABSENT on a fold kept before the field: the split is then
   * not known, and stays so, rather than counting only the calls read since.
   */
  inWrite?: number;
  out: number;
  costMicros: number;
  parts: CostParts;
  unpricedCalls: number;
  costWhy: string | undefined;
  priceReasons: Record<string, number>;
}

export interface ToolTotals {
  calls: number;
  errors: number;
  bytes: number;
}

/** The sources of the context at its next call, in bytes' worth of estimated tokens; the rest of the context is the fixed load. */
interface Buckets {
  fileReads: number;
  toolResults: number;
  messages: number;
}

/** What a tool call said about itself, kept until its result arrives. */
export interface PendingCall {
  readonly tool: string;
  readonly label: string;
  /** The keyed hash of what it acted on, and the turn it was made in. */
  readonly key?: string;
  /** The same place without the range, when the call named one (a later call on the file touches it whatever range it read). */
  readonly file?: string;
  /** Set when running it again is a repeated read: a URL fetch or a command that only reads. */
  readonly access?: 'url' | 'command';
  readonly turn: number;
  /** What command cost needs of a call the ferret made itself: its group (an index), when it started, and the command it polls. */
  readonly group?: number;
  readonly at?: number | null;
  readonly polls?: string;
  readonly alsoPolls?: readonly string[];
}

/** One read repeated within one stretch of context (between compactions): how often, and the size of what each returned. */
export interface ReadRow {
  readonly key: string;
  readonly label: string;
  readonly kind: 'file' | 'url' | 'command';
  readonly epoch: number;
  count: number;
  tokens: number;
  /** The first {@link KEPT_READ_TURNS} successful reads: the turn each was made in and what it returned (estimated). */
  reads: { turn: number; tokens: number }[];
}

/** The calls to one MCP server or skill: how many, and the first and last time (ms); a call with no time makes it `untimed`. */
export interface UseRow {
  calls: number;
  firstAt: number | null;
  lastAt: number | null;
  untimed: boolean;
}

/** A large file read and whether any later call acted on the same file. */
interface BigResult {
  readonly key: string;
  /** The place without its range: any later call on the file touches it. */
  readonly file: string;
  readonly label: string;
  readonly tokens: number;
  readonly turn: number;
  touched: boolean;
}

/**
 * Whether everything a ferret asked was turned away before a model ran (`turnedAway` on the answer): only then did a conversation
 * with no usage in it cost nothing. `some`: at least one answer was; `asking`: a question has no answer yet, by a person or by
 * the harness; `unsure`: something else happened, so nothing is said.
 */
export interface TurnedAway {
  some: boolean;
  asking: 'person' | 'harness' | null;
  unsure: boolean;
}

export const allTurnedAway = (seen: TurnedAway): boolean => seen.some && seen.asking === null && !seen.unsure;

export interface FerretFold {
  /** Where the next read starts, which file those offsets name, and its size when last read. */
  offset: number;
  checkpoint?: string;
  file: string;
  size: number;
  spendFromOffset: number | undefined;
  ownerCreatedAt: string | undefined;
  accountingDoubt: string | undefined;
  incompleteUsage: boolean;
  /**
   * Why the launch records do not make this fold whole: the ferret opened another conversation (they name more than one), or
   * they could not be read, or they changed during the read. Its figures are then a floor. Set on every read from the launch
   * records, never kept.
   */
  launchesWhy: string | undefined;
  sawOwnedUsage: boolean;
  turnedAway: TurnedAway;
  carriedCalls: number;
  hasUnnamedUsage: boolean;
  requests: Record<string, CallContribution>;
  /** What was spent, by `<bucket start ms>|<login>|<model identity>`: the rolling sums read these. Bounded by KEPT_WINDOW_KEYS. */
  windows: Record<string, WindowCell>;
  /**
   * The start of the newest bucket whose cells were dropped to stay within KEPT_WINDOW_KEYS (`undefined`: none were). A window
   * whose edge is at or before it has lost calls: its figure is a floor, and only that window's.
   */
  windowsEvictedThrough: number | undefined;
  /** The login history this fold's calls were booked with, whole: ANY difference from the history now means it is read again. */
  attributedWith: string | undefined;
  /** The price list (its fingerprint) every page of this fold was priced with; `several` when it changed while the fold grew. */
  pricedWith?: string;
  canonicalBytes: number;
  /**
   * How many request records were forgotten to stay under the cap (oldest first; their money stays counted). While it is above 0
   * the context curve is no longer rebuilt from the records, since that would cut the old part away.
   */
  forgottenRequests: number;
  accountingOverflow: boolean;
  sawStarted: boolean;
  open: boolean;
  /** The harness's last running session total (Codex): a record whose total did not move is no new request. */
  sessionTotal: number | undefined;
  last: LastCall | undefined;
  lastSettings: string | undefined;
  /** Latest partial settings, carried across pages (Codex usage records do not carry their model). */
  settings: { model?: string; harness?: string; effort?: string; tier?: string };
  settingsChanged: boolean;
  compactionBetween: boolean;
  /** The context the last request stated, and the largest window stated. */
  ctx: number | null;
  window: number | null;
  firstAt: number | undefined;
  lastAt: number | undefined;
  totals: Totals;
  turns: TurnDraft[];
  /** The costliest turns evicted from `turns`, costliest first. */
  costly: TurnDraft[];
  /** The context the first request of the ferret's own work stated: what it carried before it did anything (measured). */
  firstContext: number | null;
  /** Calls made to each MCP server (its name as `serverKey` spells it) and each skill the ferret loaded, by name. */
  servers: Record<string, UseRow>;
  skills: Record<string, UseRow>;
  /** Whether every server or skill name found a row: a full table says "not tracked", never "never called". */
  usesFull: boolean;
  /** Compactions seen (a read after one starts over: the earlier result is gone from the context). */
  epoch: number;
  /** File reads by `epoch|key`, bounded: the smallest repeats are dropped first, and `readsDropped` counts them. */
  reads: Record<string, ReadRow>;
  readsDropped: number;
  big: BigResult[];
  /** The size of the first message a person (or a parent) wrote to it: the brief it was handed. */
  firstUserBytes: number | null;
  /** The newest call ids seen, so a record written twice counts once. */
  seenCalls: string[];
  peak: { tokens: number; window: number | null; turn: number } | null;
  tools: Record<string, ToolTotals>;
  pending: Record<string, PendingCall>;
  /** What each kind of command ran, took and cost: see command-cost.ts. */
  commands: CommandState;
  buckets: Buckets;
  /** The estimated billed-input attribution summed over every call: fixed load, file reads, other tool results, messages. */
  sources: { fixed: number; fileReads: number; toolResults: number; messages: number };
  growth: [number, number][];
  misses: { t: number; tokens: number }[];
  compactions: {
    at: number;
    turn: number;
    trigger: 'auto' | 'manual' | null;
    before: number | null;
    after: number | null;
  }[];
}

/** A bounded answer owns its figures, never the mutable continuation or request index. */
export type FoldSnapshot = {
  readonly commands: CommandSummary;
} & Pick<
  FerretFold,
  | 'offset'
  | 'size'
  | 'incompleteUsage'
  | 'launchesWhy'
  | 'turnedAway'
  | 'totals'
  | 'windows'
  | 'windowsEvictedThrough'
  | 'attributedWith'
  | 'turns'
  | 'firstAt'
  | 'lastAt'
  | 'peak'
  | 'window'
  | 'tools'
  | 'sources'
  | 'growth'
  | 'misses'
  | 'compactions'
  | 'costly'
  | 'reads'
  | 'readsDropped'
  | 'big'
  | 'firstUserBytes'
  | 'firstContext'
  | 'servers'
  | 'skills'
  | 'usesFull'
>;

export const hasIncompleteUsage = (fold: FerretFold): boolean =>
  fold.incompleteUsage || Object.values(fold.requests).some(call => call.uncertain);

export const snapshotFold = (fold: FerretFold): FoldSnapshot =>
  structuredClone({
    offset: fold.offset,
    size: fold.size,
    incompleteUsage: hasIncompleteUsage(fold),
    launchesWhy: fold.launchesWhy,
    turnedAway: fold.turnedAway,
    totals: fold.totals,
    windows: fold.windows,
    windowsEvictedThrough: fold.windowsEvictedThrough,
    attributedWith: fold.attributedWith,
    turns: fold.turns,
    firstAt: fold.firstAt,
    lastAt: fold.lastAt,
    peak: fold.peak,
    window: fold.window,
    tools: fold.tools,
    sources: fold.sources,
    growth: fold.growth,
    misses: fold.misses,
    compactions: fold.compactions,
    costly: fold.costly,
    reads: fold.reads,
    readsDropped: fold.readsDropped,
    big: fold.big,
    firstUserBytes: fold.firstUserBytes,
    firstContext: fold.firstContext,
    servers: fold.servers,
    skills: fold.skills,
    usesFull: fold.usesFull,
    commands: summarizeCommands(fold.commands),
  });

export const emptyFold = (): FerretFold => ({
  offset: 0,
  file: '',
  size: 0,
  spendFromOffset: 0,
  ownerCreatedAt: undefined,
  accountingDoubt: undefined,
  incompleteUsage: false,
  launchesWhy: undefined,
  sawOwnedUsage: false,
  turnedAway: { some: false, asking: null, unsure: false },
  carriedCalls: 0,
  hasUnnamedUsage: false,
  requests: {},
  windows: {},
  windowsEvictedThrough: undefined,
  attributedWith: undefined,
  canonicalBytes: 2,
  forgottenRequests: 0,
  accountingOverflow: false,
  sawStarted: false,
  open: false,
  sessionTotal: undefined,
  last: undefined,
  lastSettings: undefined,
  settings: {},
  settingsChanged: false,
  compactionBetween: false,
  ctx: null,
  window: null,
  firstAt: undefined,
  lastAt: undefined,
  totals: {
    calls: 0,
    turns: 0,
    inCache: 0,
    inNew: 0,
    inWrite: 0,
    out: 0,
    costMicros: 0,
    parts: noParts(),
    unpricedCalls: 0,
    costWhy: undefined,
    priceReasons: {},
  },
  turns: [],
  costly: [],
  firstContext: null,
  servers: {},
  skills: {},
  usesFull: false,
  epoch: 0,
  reads: {},
  readsDropped: 0,
  big: [],
  firstUserBytes: null,
  seenCalls: [],
  peak: null,
  tools: {},
  pending: {},
  commands: emptyCommands(),
  buckets: { fileReads: 0, toolResults: 0, messages: 0 },
  sources: { fixed: 0, fileReads: 0, toolResults: 0, messages: 0 },
  growth: [],
  misses: [],
  compactions: [],
});
