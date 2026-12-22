import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import {
  type AddedItem,
  type CacheMissReason,
  type ContextAnalysis,
  ESTIMATE_BYTES_PER_TOKEN,
  normalizeAnalyticsModelIdentity,
} from '../../../contract/index.ts';
import { classifyMiss, type MissCall } from './miss.ts';
import type { CallPricer } from './price.ts';

/**
 * What the context fold keeps of ONE ferret, in memory, and nothing of the transcript's text. A transcript can be hundreds of MB,
 * so the state is bounded by construction: the newest turns are rows (older ones live on in the totals), growth is thinned, and
 * every table is capped, with what overflows folded into a count and never lost from a total.
 */
export const KEPT = {
  turns: 300,
  costly: 20,
  points: 600,
  misses: 200,
  compactions: 50,
  tools: 80,
  pending: 256,
  uses: 80,
  seen: 512,
  reads: 200,
  big: 40,
  readTurns: 8,
  items: 8,
  windowKeys: 1_024,
  /** Exact request identities may use this many bytes: past it money is refused, an id is never evicted. */
  requestBytes: 512 * 1024,
} as const;
/** A file read this large (estimated tokens) is worth asking whether anything touched the file again. */
export const BIG_RESULT_TOKENS = 1_500;
/** A cost window's bucket: calls are summed per 15 minutes, so a window's edge is only known to that much. */
const BUCKET_MS = 15 * 60_000;
/** How far back a fold remembers what it spent (the longest rolling window). */
const SPAN_MS = 7 * 24 * 60 * 60_000;
const LABEL_MAX = 96;
export const OTHER_TOOLS = '(other tools)';
/** The login a call is booked to when none is known: its own bucket, never a guess. */
export const UNKNOWN_LOGIN = '';
const UNNAMED_MODEL = '(no model named)';

/** THE ONE EDGE of a rolling window: the fold prunes with it and the reader sums with it, so neither disagrees on a cell. */
export const windowFloor = (nowMs: number, spanMs: number): number =>
  Math.floor((nowMs - spanMs) / BUCKET_MS) * BUCKET_MS;
export const estimatedTokens = (bytes: number): number => Math.ceil(bytes / ESTIMATE_BYTES_PER_TOKEN);

/** Who a session ran on before its first move and each move (from `at` on it runs on `to`): a call is booked to the login in force at its time. */
export interface LoginTimeline {
  readonly first: string | undefined;
  readonly moves: readonly { readonly at: number; readonly to: string }[];
  /** Conversations the ferret's launches name (absent: one); more than one means the transcript is not all of it. */
  readonly transcripts?: number;
  /** Launches that succeeded: part of the generation a cached cost was read under, never of how a fold was booked. */
  readonly launches?: number;
}

export function loginAt(timeline: LoginTimeline | undefined, at: number): string {
  let login = timeline?.first ?? UNKNOWN_LOGIN;
  for (const move of timeline?.moves ?? []) {
    if (move.at > at) break;
    login = move.to;
  }
  // A window cell's key joins its parts with a bar, so a bar in a name must never split one.
  return login.replaceAll('|', '/');
}

interface Sources {
  fixed: number;
  fileReads: number;
  toolResults: number;
  messages: number;
}

/** What calls added up to: for a whole ferret (with its turn count) and for each turn. */
export interface Tally {
  calls: number;
  inCache: number;
  inNew: number;
  out: number;
  costMicros: number;
  unpricedCalls: number;
  /** Unpriced calls by their reason, in the order the reasons first came. */
  reasons: Record<string, number>;
}
const tally = (): Tally => ({ calls: 0, inCache: 0, inNew: 0, out: 0, costMicros: 0, unpricedCalls: 0, reasons: {} });
/** What the folds spent, summed: a call with no price is counted in `unpricedCalls` with the first reason, never free. */
export function costOfFolds(folds: readonly { readonly totals: Tally }[]): ContextAnalysis['kpis']['cost'] {
  let usdMicros = 0;
  let unpricedCalls = 0;
  let why: string | undefined;
  for (const { totals } of folds) {
    usdMicros += totals.costMicros;
    unpricedCalls += totals.unpricedCalls;
    why ??= whyOf(totals);
  }
  return { usdMicros, unpricedCalls, ...(why === undefined ? {} : { why }) };
}
export const whyOf = (t: Tally): string | undefined => Object.keys(t.reasons)[0]?.slice('reason:'.length);

export interface TurnDraft extends Tally {
  n: number;
  startAt: number;
  endAt: number;
  /** Distinct models of its calls (at most 4) and the one of its last call. */
  models: string[];
  lastModel: string | undefined;
  ctxBefore: number | null;
  ctxAfter: number | null;
  window: number | null;
  items: AddedItem[];
  messageBytes: number;
  miss: { reason: CacheMissReason; detail: string; calls: number; size: number } | null;
  compacted: boolean;
  toolCalls: number;
}

/** The latest complete record of a named request: it replaces itself exactly, even after its turn row fell out of view. */
export interface Call {
  uncertain?: boolean;
  at: number;
  offset: number;
  context: number;
  window: number | undefined;
  model: string | undefined;
  sources: Sources;
  cachePolicy: 'read-only' | 'write-ttl' | undefined;
  cacheWrite1h: number;
  between: { compaction: boolean; settingsChanged: boolean };
  writeKnown: boolean;
  turn: number;
  /** The login it ran on, fixed when it was first read: a repeated record is booked where the first was. */
  login: string;
  history: boolean;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  costMicros: number | undefined;
  costWhy: string | undefined;
}

interface Cell {
  calls: number;
  micros: number;
  unpricedCalls: number;
}
interface PendingCall {
  readonly tool: string;
  readonly label: string;
  readonly key?: string;
  readonly file?: string;
  readonly access?: 'url' | 'command';
  readonly turn: number;
}
/** One read repeated within one stretch of context (between compactions). */
export interface ReadRow {
  readonly key: string;
  readonly label: string;
  readonly kind: 'file' | 'url' | 'command';
  readonly epoch: number;
  count: number;
  tokens: number;
  reads: { turn: number; tokens: number }[];
}
export interface UseRow {
  calls: number;
  firstAt: number | null;
  lastAt: number | null;
  untimed: boolean;
}
export interface BigResult {
  readonly key: string;
  readonly file: string;
  readonly label: string;
  readonly tokens: number;
  readonly turn: number;
  touched: boolean;
}
export interface ToolTotals {
  calls: number;
  errors: number;
  bytes: number;
}

export interface Fold {
  /** Where the next read starts, which file those offsets name, its checkpoint and its size when last read. */
  offset: number;
  checkpoint?: string;
  file: string;
  size: number;
  spendFromOffset: number | undefined;
  ownerCreatedAt: string | undefined;
  accountingDoubt: string | undefined;
  incompleteUsage: boolean;
  /** Why the launch records do not make this fold whole (another conversation, unreadable, changed): its figures are a floor. */
  launchesWhy: string | undefined;
  sawOwnedUsage: boolean;
  carriedCalls: number;
  hasUnnamedUsage: boolean;
  requests: Record<string, Call>;
  requestBytes: number;
  accountingOverflow: boolean;
  /** What was spent, by `<bucket start ms>|<login>|<model identity>`. */
  windows: Record<string, Cell>;
  /** The newest bucket dropped to stay within the cell cap: a window reaching back to it is a floor. */
  windowsEvictedThrough: number | undefined;
  /** The login history the calls were booked with, whole: any difference means the transcript is read again. */
  attributedWith: string | undefined;
  sawStarted: boolean;
  open: boolean;
  /** The harness's last running total (Codex): a record whose total did not move is no new request. */
  sessionTotal: number | undefined;
  last: (MissCall & { messageId: string | undefined }) | undefined;
  lastSettings: string | undefined;
  settings: { model?: string; effort?: string; tier?: string };
  settingsChanged: boolean;
  compactionBetween: boolean;
  ctx: number | null;
  window: number | null;
  firstAt: number | undefined;
  lastAt: number | undefined;
  totals: Tally & { turns: number };
  turns: TurnDraft[];
  /** The costliest turns evicted from `turns`, costliest first. */
  costly: TurnDraft[];
  firstContext: number | null;
  servers: Record<string, UseRow>;
  skills: Record<string, UseRow>;
  usesFull: boolean;
  /** Compactions seen: a read after one starts over, the earlier result is gone from the context. */
  epoch: number;
  reads: Record<string, ReadRow>;
  readsDropped: number;
  big: BigResult[];
  firstUserBytes: number | null;
  seenCalls: string[];
  peak: { tokens: number; window: number | null; turn: number } | null;
  tools: Record<string, ToolTotals>;
  pending: Record<string, PendingCall>;
  buckets: { fileReads: number; toolResults: number; messages: number };
  sources: Sources;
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

export const emptyFold = (): Fold => ({
  offset: 0,
  file: '',
  size: 0,
  spendFromOffset: 0,
  ownerCreatedAt: undefined,
  accountingDoubt: undefined,
  incompleteUsage: false,
  launchesWhy: undefined,
  sawOwnedUsage: false,
  carriedCalls: 0,
  hasUnnamedUsage: false,
  requests: {},
  requestBytes: 2,
  accountingOverflow: false,
  windows: {},
  windowsEvictedThrough: undefined,
  attributedWith: undefined,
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
  totals: { ...tally(), turns: 0 },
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

export const hasIncompleteUsage = (fold: Fold): boolean =>
  fold.incompleteUsage || Object.values(fold.requests).some(call => call.uncertain);

/** A bounded answer owns its figures, never the mutable continuation or the request index. */
export type Snapshot = Omit<Fold, 'requests' | 'pending' | 'seenCalls'>;
export function snapshot(fold: Fold): Snapshot {
  const { requests: _requests, pending: _pending, seenCalls: _seen, ...figures } = fold;
  return structuredClone({ ...figures, incompleteUsage: hasIncompleteUsage(fold) });
}

// ── tool-kind rules ────────────────────────────────────────────────────────────────────────────────────────────────────

const FILE_READ_TOOLS = new Set(['read', 'view', 'read_file', 'view_file', 'open_file', 'notebookread', 'cat']);
const isFileRead = (tool: string): boolean => FILE_READ_TOOLS.has(tool.toLowerCase());
/** The MCP server an `mcp__server__tool` name belongs to; `null` for a built-in tool. */
export const serverOf = (tool: string): string | null => /^mcp__(.+?)__(.+)$/u.exec(tool)?.[1] ?? null;
/** How a server's or skill's name is compared: a launch spells it one way and a harness's tool names another. */
export const serverKey = (name: string): string =>
  name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '_')
    .replaceAll(/^_+|_+$/gu, '');

// ── small helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────

const atMs = (at: string | undefined): number | undefined => {
  const parsed = at === undefined ? Number.NaN : Date.parse(at);
  return Number.isFinite(parsed) ? parsed : undefined;
};
/** A transcript names its tools and calls, so a name an object already has (`__proto__`…) is never a key. */
const reserved = (name: string): boolean => name in Object.prototype;
const own = <T>(table: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

/** Keeps the newest points by merging neighbours: the later time and the LARGER size, so no peak is lost. */
function thinned(points: [number, number][]): [number, number][] {
  if (points.length <= KEPT.points * 2) return points;
  const merged: [number, number][] = [];
  for (let at = 0; at < points.length; at += 2) {
    const first = points[at] as [number, number];
    const second = points[at + 1];
    merged.push(second === undefined ? first : [second[0], Math.max(first[1], second[1])]);
  }
  return merged;
}

function startTurn(fold: Fold, at: number): TurnDraft {
  fold.totals.turns += 1;
  fold.open = true;
  const turn: TurnDraft = {
    ...tally(),
    n: fold.totals.turns,
    startAt: at,
    endAt: at,
    models: [],
    lastModel: undefined,
    ctxBefore: fold.ctx,
    ctxAfter: null,
    window: fold.window,
    items: [],
    messageBytes: 0,
    miss: null,
    compacted: false,
    toolCalls: 0,
  };
  fold.turns.push(turn);
  if (fold.turns.length > KEPT.turns) {
    const gone = fold.turns.shift() as TurnDraft;
    if (gone.calls > 0) {
      // A turn leaving the rows stays in the costly list while it is among the dearest seen.
      fold.costly.push(gone);
      fold.costly.sort((a, b) => b.costMicros - a.costMicros || a.n - b.n);
      fold.costly.length = Math.min(fold.costly.length, KEPT.costly);
    }
  }
  return turn;
}

/** The turn events belong to: the open one, or a new implicit one when a request arrives with none open. */
const turnOf = (fold: Fold, at: number): TurnDraft => {
  const current = fold.turns.at(-1);
  return fold.open && current !== undefined ? current : startTurn(fold, at);
};
const openTurn = (fold: Fold): TurnDraft | undefined => (fold.open ? fold.turns.at(-1) : undefined);

function touch(fold: Fold, turn: TurnDraft | undefined, at: number): void {
  fold.firstAt = Math.min(fold.firstAt ?? at, at);
  fold.lastAt = Math.max(fold.lastAt ?? at, at);
  if (turn !== undefined) turn.endAt = Math.max(turn.endAt, at);
}

function addItem(turn: TurnDraft, item: AddedItem): void {
  turn.items.push(item);
  turn.items.sort((a, b) => b.tokens.tokens - a.tokens.tokens);
  turn.items.length = Math.min(turn.items.length, KEPT.items);
}

function addModel(turn: TurnDraft, model: string | undefined): void {
  if (model !== undefined && !turn.models.includes(model) && turn.models.length < 4) turn.models.push(model);
}

/** A turn keeps its largest miss. */
function recordMiss(turn: TurnDraft, miss: { reason: CacheMissReason; detail: string }, size: number): void {
  const calls = (turn.miss?.calls ?? 0) + 1;
  turn.miss = turn.miss === null || size > turn.miss.size ? { ...miss, calls, size } : { ...turn.miss, calls };
}

/** A miss counts on its turn (which keeps the largest) and on the chart of misses. */
function noteMiss(
  fold: Fold,
  turn: TurnDraft | undefined,
  miss: { reason: CacheMissReason; detail: string },
  current: MissCall,
  context: number,
): void {
  // The size is what was written to the cache again, or where writes are not stated, what was not read.
  if (turn !== undefined)
    recordMiss(turn, miss, current.cacheWrite > 0 ? current.cacheWrite : current.billed - current.cacheRead);
  fold.misses.push({ t: current.at, tokens: context });
  if (fold.misses.length > KEPT.misses) fold.misses.shift();
}

const missOf = (call: Call, at = call.at): MissCall => ({
  at,
  model: call.model,
  billed: call.input + call.cacheRead + call.cacheWrite,
  cacheRead: call.cacheRead,
  cacheWrite: call.cacheWrite,
  cacheWrite1h: call.cacheWrite1h,
  cachePolicy: call.cachePolicy,
  writeKnown: call.writeKnown,
});

// ── who owns a call ────────────────────────────────────────────────────────────────────────────────────────────────────

/** A copied file keeps its timestamps while only session ids change: an exact daemon byte receipt takes precedence. */
function inheritedEvent(fold: Fold, event: ContextEvent): boolean {
  if (fold.spendFromOffset !== undefined) return event.offset < fold.spendFromOffset;
  const birth = atMs(fold.ownerCreatedAt);
  const at = atMs(event.at);
  return birth === undefined || at === undefined || at < birth;
}

/** Usage ownership, or a per-ferret refusal (`accountingDoubt`) rather than plausible financial totals. */
function inheritedCall(fold: Fold, event: Extract<ContextEvent, { kind: 'usage' }>): boolean {
  if (fold.spendFromOffset !== undefined) return inheritedEvent(fold, event);
  const doubt = (why: string): false => {
    fold.accountingDoubt = `Usage is unknown: ${why}.`;
    return false;
  };
  if (atMs(event.at) === undefined) return doubt('a request has no readable timestamp');
  if (atMs(fold.ownerCreatedAt) === undefined) return doubt('the ferret has no readable original creation time');
  const history = inheritedEvent(fold, event);
  if (history && fold.sawOwnedUsage) return doubt('request timestamps cross backwards over the ferret’s creation time');
  if (!history) fold.sawOwnedUsage = true;
  return history;
}

// ── accounting: one call into totals, its turn, the cost windows and the sources ─────────────────────────────────────────

function applyTally(figures: Tally, call: Call, sign: 1 | -1): void {
  if (call.history || call.uncertain) return;
  figures.calls += sign;
  figures.inCache += sign * call.cacheRead;
  figures.inNew += sign * (call.input + call.cacheWrite);
  figures.out += sign * call.output;
  figures.costMicros += sign * (call.costMicros ?? 0);
  if (call.costMicros !== undefined) return;
  figures.unpricedCalls += sign;
  const key = `reason:${call.costWhy ?? 'unknown'}`;
  const count = (figures.reasons[key] ?? 0) + sign;
  if (count === 0) delete figures.reasons[key];
  else figures.reasons[key] = count;
}

const windowKey = (call: Call): string =>
  `${String(Math.floor(call.at / BUCKET_MS) * BUCKET_MS)}|${call.login}|${normalizeAnalyticsModelIdentity(call.model)?.modelId ?? UNNAMED_MODEL}`;

/** Adds or takes back a call in its bucket (a call with no readable time is in no window); true when it opened a bucket. */
function applyWindow(fold: Fold, call: Call, sign: 1 | -1): boolean {
  if (call.history || call.uncertain || !Number.isFinite(call.at)) return false;
  const key = windowKey(call);
  const existing = fold.windows[key];
  // A call whose bucket aged out is not brought back to take it away again.
  if (sign === -1 && existing === undefined) return false;
  const cell = existing ?? { calls: 0, micros: 0, unpricedCalls: 0 };
  cell.calls += sign;
  cell.micros += sign * (call.costMicros ?? 0);
  if (call.costMicros === undefined) cell.unpricedCalls += sign;
  if (cell.calls === 0 && cell.micros === 0 && cell.unpricedCalls === 0) delete fold.windows[key];
  else fold.windows[key] = cell;
  return existing === undefined && sign === 1;
}

/** A week of buckets and at most `KEPT.windowKeys` cells: the oldest go first and the fold says how far back it lost. */
function pruneWindows(fold: Fold, latestAt: number): void {
  const bucketOf = (key: string): number => Number(key.slice(0, key.indexOf('|')));
  const floor = windowFloor(Math.max(fold.lastAt ?? 0, latestAt), SPAN_MS);
  const keys = Object.keys(fold.windows).sort((a, b) => bucketOf(a) - bucketOf(b));
  for (const key of keys) if (bucketOf(key) < floor) delete fold.windows[key];
  const kept = Object.keys(fold.windows).sort((a, b) => bucketOf(a) - bucketOf(b));
  for (const key of kept.slice(0, Math.max(0, kept.length - KEPT.windowKeys))) {
    delete fold.windows[key];
    fold.windowsEvictedThrough = Math.max(fold.windowsEvictedThrough ?? bucketOf(key), bucketOf(key));
  }
}

/** Takes the old record of a request back exactly before applying its replacement: decreases and missing prices count too. */
function account(fold: Fold, next: Call, previous?: Call): void {
  const turn = fold.turns.find(row => row.n === next.turn);
  for (const figures of turn === undefined ? [fold.totals] : [fold.totals, turn]) {
    if (previous !== undefined) applyTally(figures, previous, -1);
    applyTally(figures, next, 1);
  }
  if (previous !== undefined) applyWindow(fold, previous, -1);
  if (applyWindow(fold, next, 1)) pruneWindows(fold, next.at);
  const counted = (call: Call | undefined, key: keyof Sources): number =>
    call === undefined || call.history || call.uncertain ? 0 : call.sources[key];
  for (const key of ['fixed', 'fileReads', 'toolResults', 'messages'] as const)
    fold.sources[key] += counted(next, key) - counted(previous, key);
}

const requestKey = (id: string): string => `request:${id}`;
const encodedSize = (key: string, call: Call): number =>
  new TextEncoder().encode(JSON.stringify([key, call])).byteLength + 1;

function remember(fold: Fold, id: string | undefined, call: Call): boolean {
  if (id === undefined) return true;
  const key = requestKey(id);
  const previous = fold.requests[key];
  const bytes = fold.requestBytes + encodedSize(key, call) - (previous === undefined ? 0 : encodedSize(key, previous));
  if (bytes > KEPT.requestBytes) {
    fold.accountingOverflow = true;
    return false;
  }
  fold.requestBytes = bytes;
  fold.requests[key] = call;
  return true;
}

/** What the context holds at this call, attributed to its sources: the parts that were added, scaled down if they overshoot. */
function attribute(fold: Fold, context: number): Sources {
  const { fileReads, toolResults, messages } = fold.buckets;
  const known = fileReads + toolResults + messages;
  const scale = known > context && known > 0 ? context / known : 1;
  return {
    fileReads: fileReads * scale,
    toolResults: toolResults * scale,
    messages: messages * scale,
    fixed: Math.max(0, context - known * scale),
  };
}

/** After a named request was replaced, the curve, peak, misses and turn contexts are walked again from every request in place. */
function replaceContext(fold: Fold): void {
  if (fold.hasUnnamedUsage) return;
  const calls = Object.values(fold.requests)
    .filter(call => !call.uncertain)
    .sort((a, b) => a.offset - b.offset);
  fold.growth = [];
  fold.peak = null;
  fold.misses = [];
  for (const turn of fold.turns) turn.miss = null;
  let context: number | null = null;
  const seen = new Set<number>();
  let previous: MissCall | undefined;
  for (const call of calls) {
    const turn = fold.turns.find(row => row.n === call.turn);
    const first = !seen.has(call.turn);
    seen.add(call.turn);
    if (turn !== undefined) {
      if (first) {
        turn.ctxBefore = context;
        turn.models = [];
      }
      turn.ctxAfter = call.context;
      turn.lastModel = call.model;
      addModel(turn, call.model);
    }
    context = call.context;
    if (Number.isFinite(call.at)) fold.growth.push([call.at, context]);
    fold.growth = thinned(fold.growth);
    if (fold.peak === null || context > fold.peak.tokens)
      fold.peak = { tokens: context, turn: call.turn, window: call.window ?? fold.window };
    const current = missOf(call);
    const miss = classifyMiss(current, previous, call.between);
    if (!call.history && miss !== null) noteMiss(fold, turn, miss, current, context);
    previous = current;
  }
  fold.ctx = context;
}

// ── events ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

type Ev<K extends ContextEvent['kind']> = Extract<ContextEvent, { kind: K }>;

function onUsage(fold: Fold, raw: Ev<'usage'>, price: CallPricer, timeline: LoginTimeline | undefined): void {
  if (raw.requestIdentityUnavailable) {
    fold.accountingDoubt = 'Usage is unknown: the exact request identity is unavailable.';
    return;
  }
  const event = { ...raw, model: raw.model ?? fold.settings.model };
  const required = [
    event.input,
    event.output,
    event.cacheRead,
    ...(event.cachePolicy === 'write-ttl' ? [event.cacheWrite] : []),
    ...(event.cachePolicy === 'read-only' ? [event.reasoning, event.sessionTotal] : []),
  ];
  const named = event.messageId === undefined ? undefined : fold.requests[requestKey(event.messageId)];
  if (required.some(value => value === undefined || !Number.isSafeInteger(value) || value < 0)) {
    if (named === undefined) fold.incompleteUsage = true;
    else if (!named.uncertain) {
      const uncertain = { ...named, uncertain: true };
      account(fold, uncertain, named);
      remember(fold, event.messageId, uncertain);
      replaceContext(fold);
    }
    return;
  }
  const inherited = inheritedCall(fold, event);
  if (fold.accountingDoubt !== undefined) return;
  const canonical = named;
  if (event.sessionTotal !== undefined) {
    if (event.sessionTotal === fold.sessionTotal && !canonical?.uncertain) return;
    fold.sessionTotal = event.sessionTotal;
  }
  const input = event.input ?? 0;
  const cacheRead = event.cacheRead ?? 0;
  const cacheWrite = event.cacheWrite ?? 0;
  const output = event.output ?? 0;
  if (input + cacheRead + cacheWrite + output === 0 && canonical === undefined) return;
  const history = canonical?.history ?? inherited;
  const timestamp = atMs(event.at);
  const at = timestamp ?? fold.lastAt ?? 0;
  const turn = canonical === undefined && !history ? turnOf(fold, at) : undefined;
  if (timestamp !== undefined) touch(fold, turn, at);
  const billed = input + cacheRead + cacheWrite;
  const context = event.contextTokens ?? billed;
  const priced = price({
    model: event.model,
    at: timestamp ?? Number.NaN,
    input,
    cacheRead,
    cacheWrite,
    cacheWrite5m: event.cacheWrite5m,
    cacheWrite1h: event.cacheWrite1h,
    output,
    reasoning: event.reasoning,
  });
  const oldInput = canonical === undefined ? 0 : canonical.input + canonical.cacheRead + canonical.cacheWrite;
  const sources =
    canonical === undefined || oldInput === 0
      ? attribute(fold, billed)
      : {
          fixed: (canonical.sources.fixed * billed) / oldInput,
          fileReads: (canonical.sources.fileReads * billed) / oldInput,
          toolResults: (canonical.sources.toolResults * billed) / oldInput,
          messages: (canonical.sources.messages * billed) / oldInput,
        };
  const call: Call = {
    at: canonical?.at ?? timestamp ?? Number.NaN,
    offset: canonical?.offset ?? event.offset,
    context,
    window: event.contextWindow,
    model: event.model,
    sources,
    cachePolicy: event.cachePolicy,
    cacheWrite1h: event.cacheWrite1h ?? 0,
    writeKnown: event.cachePolicy !== 'read-only' && event.cacheWrite !== undefined,
    between: canonical?.between ?? { compaction: fold.compactionBetween, settingsChanged: fold.settingsChanged },
    turn: canonical?.turn ?? turn?.n ?? 0,
    login: canonical?.login ?? loginAt(timeline, timestamp ?? Number.NaN),
    history,
    input,
    cacheRead,
    cacheWrite,
    output,
    costMicros: 'micros' in priced ? priced.micros : undefined,
    costWhy: 'why' in priced ? priced.why : undefined,
  };
  if (!remember(fold, event.messageId, call)) return;
  account(fold, call, canonical);
  const previous = fold.last;
  if (canonical !== undefined) {
    // A repeated record of a request replaces it in its ORIGINAL turn, never in the open one.
    if (previous !== undefined && previous.messageId === event.messageId)
      fold.last = { ...missOf(call, previous.at), messageId: event.messageId };
    replaceContext(fold);
    return;
  }
  if (history) fold.carriedCalls += 1;
  if (event.messageId === undefined) fold.hasUnnamedUsage = true;
  const current = missOf(call, at);
  const miss = classifyMiss(current, previous, {
    compaction: fold.compactionBetween,
    settingsChanged: fold.settingsChanged,
  });
  fold.compactionBetween = false;
  fold.settingsChanged = false;
  if (turn !== undefined) {
    turn.ctxAfter = context;
    turn.lastModel = event.model ?? turn.lastModel;
    addModel(turn, event.model);
  }
  if (event.contextWindow !== undefined) {
    if (turn !== undefined) turn.window = event.contextWindow;
    fold.window = Math.max(fold.window ?? 0, event.contextWindow);
  }
  fold.ctx = context;
  if (fold.firstContext === null && !history) fold.firstContext = context;
  if (fold.peak === null || context > fold.peak.tokens)
    fold.peak = { tokens: context, window: event.contextWindow ?? fold.window, turn: turn?.n ?? 0 };
  if (timestamp !== undefined) fold.growth.push([at, context]);
  fold.growth = thinned(fold.growth);
  if (miss !== null && !history) noteMiss(fold, turn, miss, current, context);
  fold.last = { ...current, messageId: event.messageId };
}

const toolRow = (fold: Fold, key: string): ToolTotals => (fold.tools[key] ??= { calls: 0, errors: 0, bytes: 0 });

/** A tool's own row while it has one or there is room for one, else the shared overflow row. */
const toolKey = (fold: Fold, tool: string): string =>
  !reserved(tool) && (Object.hasOwn(fold.tools, tool) || Object.keys(fold.tools).length < KEPT.tools)
    ? tool
    : OTHER_TOOLS;

/** Counts `name` in a bounded table; a full table leaves a name out and says so. */
function bump(fold: Fold, table: Record<string, UseRow>, name: string, at: number | undefined): void {
  let row = own(table, name);
  if (row === undefined) {
    if (Object.keys(table).length >= KEPT.uses || reserved(name)) {
      fold.usesFull = true;
      return;
    }
    row = { calls: 0, firstAt: null, lastAt: null, untimed: false };
    table[name] = row;
  }
  row.calls += 1;
  if (at === undefined) row.untimed = true;
  else {
    row.firstAt = Math.min(row.firstAt ?? at, at);
    row.lastAt = Math.max(row.lastAt ?? at, at);
  }
}

/** What the ferret itself loaded and called (MCP servers by call, skills by name); a record written twice counts once. */
function trackUse(fold: Fold, event: Ev<'tool-call'>): boolean {
  if (fold.seenCalls.includes(event.callId)) return false;
  fold.seenCalls.push(event.callId);
  if (fold.seenCalls.length > KEPT.seen) fold.seenCalls.shift();
  const server = serverOf(event.tool);
  const when = atMs(event.at);
  if (server !== null) bump(fold, fold.servers, serverKey(server), when);
  else if (event.tool.toLowerCase() === 'skill' && event.target !== undefined)
    bump(fold, fold.skills, serverKey(event.target), when);
  // A later call on the same file means the earlier large result was acted on.
  const place = event.file ?? event.key;
  if (place !== undefined) for (const big of fold.big) if (big.file === place) big.touched = true;
  return true;
}

type Keyed = PendingCall & { readonly key: string };

/** One more read of `key` in this stretch of context; a full table drops its smallest row, never a larger one. */
function noteRead(fold: Fold, call: Keyed, tokens: number, kind: ReadRow['kind']): void {
  const at = `${String(fold.epoch)}|${call.key}`;
  const row = own(fold.reads, at);
  if (row !== undefined) {
    row.count += 1;
    row.tokens += tokens;
    if (row.reads.length < KEPT.readTurns) row.reads.push({ turn: call.turn, tokens });
    return;
  }
  const rows = Object.entries(fold.reads);
  if (rows.length >= KEPT.reads) {
    const [smallest] = rows.sort(([, a], [, b]) => a.count - b.count || a.tokens - b.tokens);
    if (smallest !== undefined) delete fold.reads[smallest[0]];
    fold.readsDropped += 1;
  }
  fold.reads[at] = {
    key: call.key,
    label: call.label,
    kind,
    epoch: fold.epoch,
    count: 1,
    tokens,
    reads: [{ turn: call.turn, tokens }],
  };
}

/** A large file read is remembered until a later call touches the same file; the table keeps the largest. */
function noteBig(fold: Fold, call: Keyed, tokens: number): void {
  if (tokens < BIG_RESULT_TOKENS) return;
  const found = fold.big.findIndex(big => big.key === call.key);
  if (found >= 0) fold.big.splice(found, 1);
  fold.big.push({
    key: call.key,
    file: call.file ?? call.key,
    label: call.label,
    tokens,
    turn: call.turn,
    touched: false,
  });
  if (fold.big.length > KEPT.big) {
    fold.big.sort((a, b) => b.tokens - a.tokens);
    fold.big.length = KEPT.big;
  }
}

function onToolCall(fold: Fold, event: Ev<'tool-call'>, history: boolean): void {
  const fresh = !history && trackUse(fold, event);
  // A call record written twice is one call: it adds nothing and never replaces what the first one said about itself.
  if (!history && !fresh) return;
  const at = atMs(event.at);
  const turn = openTurn(fold);
  if (at !== undefined) touch(fold, turn, at);
  if (turn !== undefined) {
    turn.toolCalls += 1;
    turn.messageBytes += event.inputBytes;
  }
  fold.buckets.messages += estimatedTokens(event.inputBytes);
  if (!reserved(event.callId)) {
    fold.pending[event.callId] = {
      tool: event.tool,
      label: `${event.tool}${event.target === undefined ? '' : ` ${event.target}`}`.slice(0, LABEL_MAX),
      ...(fresh && event.key !== undefined ? { key: event.key } : {}),
      ...(fresh && event.file !== undefined ? { file: event.file } : {}),
      ...(fresh && event.access !== undefined ? { access: event.access } : {}),
      turn: turn?.n ?? 0,
    };
    const ids = Object.keys(fold.pending);
    if (ids.length > KEPT.pending) delete fold.pending[ids[0] as string];
  }
  toolRow(fold, toolKey(fold, event.tool)).calls += 1;
}

function onToolResult(fold: Fold, event: Ev<'tool-result'>, history: boolean): void {
  const at = atMs(event.at);
  const turn = openTurn(fold);
  if (at !== undefined) touch(fold, turn, at);
  const call = own(fold.pending, event.callId);
  delete fold.pending[event.callId];
  const row = toolRow(fold, call === undefined ? OTHER_TOOLS : toolKey(fold, call.tool));
  row.bytes += event.bytes;
  if (event.isError) row.errors += 1;
  const tokens = estimatedTokens(event.bytes);
  const read = call !== undefined && isFileRead(call.tool);
  // A failed read returned an error, not the content: a retry after it is not a repeat, and nothing of it is avoidable.
  if (call?.key !== undefined && !history && !event.isError && (read || call.access !== undefined)) {
    noteRead(fold, call as Keyed, tokens, read ? 'file' : (call.access as 'url' | 'command'));
    if (read) noteBig(fold, call as Keyed, tokens);
  }
  if (read) fold.buckets.fileReads += tokens;
  else fold.buckets.toolResults += tokens;
  if (turn !== undefined && tokens > 0)
    addItem(turn, {
      kind: read ? 'file-read' : 'tool-result',
      label: call?.label ?? 'A tool result',
      tokens: { tokens, estimated: true },
    });
}

function onMessage(fold: Fold, event: Ev<'message'>): void {
  const at = atMs(event.at);
  const byPerson = event.role === 'user' && !event.harness;
  if (byPerson && fold.firstUserBytes === null) fold.firstUserBytes = event.bytes;
  const turn = byPerson && !fold.sawStarted ? startTurn(fold, at ?? fold.lastAt ?? 0) : openTurn(fold);
  if (at !== undefined) touch(fold, turn, at);
  fold.buckets.messages += estimatedTokens(event.bytes);
  if (turn !== undefined) turn.messageBytes += event.bytes;
}

/** The context after a compaction is its summary; every earlier part of it is gone. */
function compacted(fold: Fold, event: Ev<'compaction'>): void {
  fold.compactionBetween = true;
  fold.epoch += 1;
  fold.buckets = { fileReads: 0, toolResults: 0, messages: event.tokensAfter ?? 0 };
}

function onCompaction(fold: Fold, event: Ev<'compaction'>): void {
  const at = atMs(event.at) ?? fold.lastAt ?? 0;
  const turn = turnOf(fold, at);
  touch(fold, turn, at);
  turn.compacted = true;
  compacted(fold, event);
  fold.compactions.push({
    at,
    turn: turn.n,
    trigger: event.trigger ?? null,
    before: event.tokensBefore ?? null,
    after: event.tokensAfter ?? null,
  });
  if (fold.compactions.length > KEPT.compactions) fold.compactions.shift();
}

function onSettings(fold: Fold, event: Ev<'settings'>): void {
  const { settings } = fold;
  if (event.model !== undefined) settings.model = event.model;
  if (event.effort !== undefined) settings.effort = event.effort;
  if (event.tier !== undefined) settings.tier = event.tier;
  const snapshotOf = `${settings.model ?? ''}|${settings.effort ?? ''}|${settings.tier ?? ''}`;
  if (fold.lastSettings !== undefined && fold.lastSettings !== snapshotOf) fold.settingsChanged = true;
  fold.lastSettings = snapshotOf;
}

function onTurn(fold: Fold, event: Ev<'turn'>): void {
  const at = atMs(event.at) ?? fold.lastAt ?? 0;
  if (event.state === 'started') {
    fold.sawStarted = true;
    touch(fold, startTurn(fold, at), at);
    return;
  }
  touch(fold, openTurn(fold), at);
  fold.open = false;
}

/**
 * Folds a page of context events into one ferret's state, in order. A TURN starts at the harness's own `started` marker or, for a
 * harness that writes none (Claude), at a message a person wrote; it ends at the harness's end marker; a request that arrives with
 * none open opens one. Each call is booked to the login in force at its own time. Pure: nothing is read or written.
 */
export function foldEvents(
  fold: Fold,
  events: readonly ContextEvent[],
  price: CallPricer,
  timeline?: LoginTimeline,
): void {
  for (const event of events) {
    if (fold.accountingOverflow || fold.accountingDoubt !== undefined) break;
    const history = inheritedEvent(fold, event);
    switch (event.kind) {
      case 'usage':
        onUsage(fold, event, price, timeline);
        break;
      case 'tool-call':
        onToolCall(fold, event, history);
        break;
      case 'tool-result':
        onToolResult(fold, event, history);
        break;
      case 'message':
        onMessage(fold, history ? { ...event, harness: true } : event);
        break;
      case 'compaction':
        if (history) compacted(fold, event);
        else onCompaction(fold, event);
        break;
      case 'settings':
        onSettings(fold, event);
        break;
      case 'turn':
        if (history) fold.sawStarted ||= event.state === 'started';
        else onTurn(fold, event);
        break;
    }
  }
}
