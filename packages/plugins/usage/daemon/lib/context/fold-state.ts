import type { AddedItem, CacheMissReason } from '../../../contract/index.ts';

/**
 * What the context fold keeps of ONE ferret, in memory: everything it needs to read on from the byte it stopped at,
 * and nothing of the transcript's text. The bounded LRU discards it on eviction or daemon restart.
 *
 * BOUNDED BY CONSTRUCTION. A transcript can be hundreds of MB, so the state is not: turns keep the newest
 * {@link KEPT_TURNS} rows (older ones live on in the totals), growth is thinned to {@link KEPT_POINTS}, and tools, pending
 * calls and compactions are capped, with what overflows folded into a count and never lost from a total.
 */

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
  readonly history: boolean;
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
  readonly costMicros: number | undefined;
  readonly costWhy: string | undefined;
}

export interface TurnDraft {
  n: number;
  startAt: number;
  endAt: number;
  calls: number;
  inCache: number;
  inNew: number;
  out: number;
  costMicros: number;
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
  out: number;
  costMicros: number;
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
  sawOwnedUsage: boolean;
  carriedCalls: number;
  hasUnnamedUsage: boolean;
  requests: Record<string, CallContribution>;
  canonicalBytes: number;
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
export type FoldSnapshot = Pick<
  FerretFold,
  | 'offset'
  | 'size'
  | 'incompleteUsage'
  | 'totals'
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
    totals: fold.totals,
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
  });

export const emptyFold = (): FerretFold => ({
  offset: 0,
  file: '',
  size: 0,
  spendFromOffset: 0,
  ownerCreatedAt: undefined,
  accountingDoubt: undefined,
  incompleteUsage: false,
  sawOwnedUsage: false,
  carriedCalls: 0,
  hasUnnamedUsage: false,
  requests: {},
  canonicalBytes: 2,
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
    out: 0,
    costMicros: 0,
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
  buckets: { fileReads: 0, toolResults: 0, messages: 0 },
  sources: { fixed: 0, fileReads: 0, toolResults: 0, messages: 0 },
  growth: [],
  misses: [],
  compactions: [],
});
