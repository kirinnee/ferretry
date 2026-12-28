import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import type { AddedItem, AnalyticsPricingRate } from '../../../contract/index.ts';
import { classifyMiss, type MissCall } from './cache-miss.ts';
import {
  addedTokens,
  callForgotten,
  callStarted,
  clearTokens,
  endReported,
  requestAgain,
  requestDoubted,
  requestSeen,
  resultSeen,
} from './command-cost.ts';
import { priceCall } from './call-cost.ts';
import { accountCall, previousCall, rememberCall, sameContextSide } from './call-accounting.ts';
import { inheritedCall, inheritedEvent } from './call-ownership.ts';
import {
  type FerretFold,
  KEPT_COMPACTIONS,
  KEPT_COSTLY,
  KEPT_ITEMS,
  KEPT_MISSES,
  KEPT_PENDING_CALLS,
  KEPT_POINTS,
  BIG_RESULT_TOKENS,
  KEPT_BIG_RESULTS,
  KEPT_READ_TURNS,
  KEPT_READS,
  KEPT_SEEN_CALLS,
  KEPT_USES,
  KEPT_TOOLS,
  KEPT_TURNS,
  type LastCall,
  type PendingCall,
  type LoginTimeline,
  loginAt,
  noParts,
  OTHER_TOOLS,
  type ReadRow,
  type UseRow,
  type ToolTotals,
  type TurnDraft,
} from './fold-state.ts';
import { estimatedTokens, isFileRead, isSkillTool, serverKey, serverOf } from './tool-kind.ts';

/** The longest an item's label is, in characters. */
const LABEL_MAX = 96;

type Usage = Extract<ContextEvent, { kind: 'usage' }>;

const atMs = (at: string | undefined): number | undefined => {
  const parsed = at === undefined ? Number.NaN : Date.parse(at);
  return Number.isFinite(parsed) ? parsed : undefined;
};

/** Keeps the newest `KEPT_POINTS` of a series by merging neighbours: the later time and the LARGER size, so no peak is lost. */
function thinned(points: [number, number][]): [number, number][] {
  if (points.length <= KEPT_POINTS * 2) return points;
  const merged: [number, number][] = [];
  for (let index = 0; index < points.length; index += 2) {
    const first = points[index] as [number, number];
    const second = points[index + 1];
    merged.push(second === undefined ? first : [second[0], Math.max(first[1], second[1])]);
  }
  return merged;
}

/** A turn leaving the kept rows stays in the costly list when it is among the {@link KEPT_COSTLY} dearest seen. */
function rememberCostly(fold: FerretFold, turn: TurnDraft): void {
  if (turn.calls === 0) return;
  fold.costly.push(turn);
  fold.costly.sort((a, b) => b.costMicros - a.costMicros || a.n - b.n);
  if (fold.costly.length > KEPT_COSTLY) fold.costly.length = KEPT_COSTLY;
}

function startTurn(fold: FerretFold, at: number): TurnDraft {
  fold.totals.turns += 1;
  fold.open = true;
  const turn: TurnDraft = {
    n: fold.totals.turns,
    startAt: at,
    endAt: at,
    calls: 0,
    inCache: 0,
    inNew: 0,
    out: 0,
    costMicros: 0,
    parts: noParts(),
    unpricedCalls: 0,
    costWhy: undefined,
    priceReasons: {},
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
  if (fold.turns.length > KEPT_TURNS) rememberCostly(fold, fold.turns.shift() as TurnDraft);
  return turn;
}

/** The turn events belong to: the open one, or a new implicit one when a request arrives with none open. */
const turnOf = (fold: FerretFold, at: number): TurnDraft => {
  const current = fold.turns.at(-1);
  return fold.open && current !== undefined ? current : startTurn(fold, at);
};

const touch = (fold: FerretFold, turn: TurnDraft | undefined, at: number): void => {
  fold.firstAt = Math.min(fold.firstAt ?? at, at);
  fold.lastAt = Math.max(fold.lastAt ?? at, at);
  if (turn !== undefined) turn.endAt = Math.max(turn.endAt, at);
};

function addItem(turn: TurnDraft, item: AddedItem): void {
  turn.items.push(item);
  turn.items.sort((a, b) => b.tokens.tokens - a.tokens.tokens);
  if (turn.items.length > KEPT_ITEMS) turn.items.length = KEPT_ITEMS;
}

/** What the context holds at this call, attributed to its sources: the parts that were added, scaled down if they overshoot. */
function attribute(fold: FerretFold, context: number): FerretFold['sources'] {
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

/** Records the call's cache miss on its turn: the turn keeps its largest. */
function recordMiss(
  turn: TurnDraft,
  reason: NonNullable<TurnDraft['miss']>['reason'],
  detail: string,
  size: number,
): void {
  const calls = (turn.miss?.calls ?? 0) + 1;
  turn.miss = turn.miss === null || size > turn.miss.size ? { reason, detail, calls, size } : { ...turn.miss, calls };
}

/**
 * Named requests retain their original position. Replacements also correct the bounded context curve and turn models.
 * Once records were forgotten the curve is built from what is left and would lose the early part, so it is left as it is:
 * the money of the replacement is corrected (that is `accountCall`'s), the early curve keeps what it had.
 */
function replacementContext(fold: FerretFold): void {
  if (fold.hasUnnamedUsage || fold.forgottenRequests > 0) return;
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
      if (call.model !== undefined && !turn.models.includes(call.model) && turn.models.length < 4)
        turn.models.push(call.model);
    }
    context = call.context;
    if (Number.isFinite(call.at)) fold.growth.push([call.at, context]);
    fold.growth = thinned(fold.growth);
    if (fold.peak === null || context > fold.peak.tokens)
      fold.peak = { tokens: context, turn: call.turn, window: call.window ?? fold.window };
    const current: MissCall = {
      at: call.at,
      model: call.model,
      billed: call.input + call.cacheRead + call.cacheWrite,
      cacheRead: call.cacheRead,
      cacheWrite: call.cacheWrite,
      cacheWrite1h: call.cacheWrite1h,
      cachePolicy: call.cachePolicy,
      writeKnown: call.writeKnown,
    };
    const miss = classifyMiss(current, previous, call.between);
    if (!call.history && miss !== null) {
      if (turn !== undefined)
        recordMiss(
          turn,
          miss.reason,
          miss.detail,
          call.cacheWrite > 0 ? call.cacheWrite : current.billed - call.cacheRead,
        );
      fold.misses.push({ t: call.at, tokens: context });
      if (fold.misses.length > KEPT_MISSES) fold.misses.shift();
    }
    previous = current;
  }
  fold.ctx = context;
}

function onUsage(
  fold: FerretFold,
  raw: Usage,
  catalog: readonly AnalyticsPricingRate[],
  timeline: LoginTimeline | undefined,
  nowMs: number | undefined,
): void {
  if (raw.requestIdentityUnavailable) {
    fold.accountingDoubt = 'Usage is unknown: the exact request identity is unavailable.';
    return;
  }
  const event = { ...raw, model: raw.model ?? fold.settings.model, harness: raw.harness ?? fold.settings.harness };
  const required = [
    event.input,
    event.output,
    event.cacheRead,
    ...(event.cachePolicy === 'write-ttl' ? [event.cacheWrite] : []),
    ...(event.cachePolicy === 'read-only' ? [event.reasoning, event.sessionTotal] : []),
  ];
  if (required.some(value => value === undefined || !Number.isSafeInteger(value) || value < 0)) {
    const previous = previousCall(fold, event.messageId);
    if (previous === undefined) fold.incompleteUsage = true;
    if (previous !== undefined && !previous.uncertain) {
      const uncertain = { ...previous, uncertain: true };
      accountCall(fold, uncertain, previous, nowMs);
      requestDoubted(fold, event.messageId);
      rememberCall(fold, event.messageId, uncertain);
      replacementContext(fold);
    }
    return;
  }
  const inherited = inheritedCall(fold, event);
  if (fold.accountingDoubt !== undefined) return;
  const canonical = previousCall(fold, event.messageId);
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
  const priced = priceCall(
    {
      model: event.model,
      at: timestamp ?? Number.NaN,
      input,
      cacheRead,
      cacheWrite,
      cacheWrite5m: event.cacheWrite5m,
      cacheWrite1h: event.cacheWrite1h,
      output,
      reasoning: event.reasoning,
    },
    catalog,
  );
  const costMicros = 'micros' in priced ? priced.micros : undefined;
  const costWhy = 'why' in priced ? priced.why : undefined;
  const parts = 'parts' in priced ? priced.parts : undefined;
  const previous = fold.last;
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
  // What happened since the previous request, taken BEFORE the miss rules below clear it.
  const between = canonical?.between ?? { compaction: fold.compactionBetween, settingsChanged: fold.settingsChanged };
  const writeKnown = event.cachePolicy !== 'read-only' && event.cacheWrite !== undefined;
  const call: MissCall = {
    harness: event.harness,
    cachePolicy: event.cachePolicy,
    at,
    model: event.model,
    billed,
    cacheRead,
    cacheWrite,
    cacheWrite1h: event.cacheWrite1h ?? 0,
    writeKnown,
  };
  const miss =
    canonical !== undefined
      ? null
      : classifyMiss(
          call,
          previous === undefined
            ? undefined
            : {
                at: previous.at,
                harness: previous.harness,
                cachePolicy: previous.cachePolicy,
                model: previous.model,
                billed: previous.billed,
                cacheRead: previous.cacheRead,
                cacheWrite: previous.cacheWrite,
                cacheWrite1h: previous.cacheWrite1h ?? 0,
                writeKnown: previous.writeKnown,
              },
          { compaction: fold.compactionBetween, settingsChanged: fold.settingsChanged },
        );
  if (canonical === undefined) {
    fold.compactionBetween = false;
    fold.settingsChanged = false;
  }
  const rebuilt = canonical?.rebuilt ?? (miss?.reason === 'ttl-gap' && !history);
  const contribution = {
    at: canonical?.at ?? timestamp ?? Number.NaN,
    offset: canonical?.offset ?? event.offset,
    context,
    window: event.contextWindow,
    model: event.model,
    sources,
    cachePolicy: event.cachePolicy,
    cacheWrite1h: event.cacheWrite1h ?? 0,
    writeKnown: event.cachePolicy !== 'read-only' && event.cacheWrite !== undefined,
    between,
    turn: canonical?.turn ?? turn?.n ?? 0,
    login: canonical?.login ?? loginAt(timeline, timestamp ?? Number.NaN),
    history,
    input,
    cacheRead,
    cacheWrite,
    output,
    costMicros,
    costWhy,
    ...(parts === undefined ? {} : { parts }),
    // Whether this request's cache write is the cost of a wait is settled when it is first read, below; a repeated record of
    // the same request keeps the answer it had.
    rebuilt,
  };
  if (!rememberCall(fold, event.messageId, contribution)) return;
  accountCall(fold, contribution, canonical, nowMs);
  const request = {
    id: event.messageId,
    billed,
    cacheRead,
    parts: parts === undefined ? undefined : { cached: parts.cached, written: parts.written, fresh: parts.fresh },
    why: costWhy,
  };
  if (canonical === undefined) requestSeen(fold, request, history);
  else if (!canonical.history) requestAgain(fold, request);
  if (canonical !== undefined) {
    // Records can be interleaved across requests and pages. Their original turn owns the replacement, never the open turn.
    if (previous !== undefined && previous.messageId === event.messageId)
      fold.last = {
        ...previous,
        input,
        cacheRead,
        cacheWrite,
        output,
        billed,
        costMicros,
        costWhy,
        model: event.model,
        harness: event.harness,
        cachePolicy: event.cachePolicy,
        cacheWrite5m: event.cacheWrite5m,
        cacheWrite1h: event.cacheWrite1h,
        reasoning: event.reasoning,
        writeKnown: event.cachePolicy !== 'read-only' && event.cacheWrite !== undefined,
      };
    // A repeated line that states the same context changes nothing the curve is built from (every real one: only the output
    // grows), so the walk over every kept record is skipped.
    if (!sameContextSide(canonical, contribution)) replacementContext(fold);
    return;
  }
  if (history) fold.carriedCalls += 1;
  if (event.messageId === undefined) fold.hasUnnamedUsage = true;

  if (turn !== undefined) {
    turn.ctxAfter = context;
    turn.lastModel = event.model ?? turn.lastModel;
    if (event.model !== undefined && !turn.models.includes(event.model) && turn.models.length < 4)
      turn.models.push(event.model);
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
  if (miss !== null && !history) {
    if (turn !== undefined)
      recordMiss(turn, miss.reason, miss.detail, cacheWrite > 0 ? cacheWrite : billed - cacheRead);
    fold.misses.push({ t: at, tokens: context });
    if (fold.misses.length > KEPT_MISSES) fold.misses.shift();
  }
  const last: LastCall = {
    harness: event.harness,
    cachePolicy: event.cachePolicy,
    messageId: event.messageId,
    at,
    model: event.model,
    billed,
    input,
    cacheRead,
    cacheWrite,
    cacheWrite5m: event.cacheWrite5m,
    cacheWrite1h: event.cacheWrite1h,
    reasoning: event.reasoning,
    output,
    writeKnown,
    costMicros,
    costWhy,
  };
  fold.last = last;
}

/** The totals row of a tool, made when it first appears. */
function toolRow(fold: FerretFold, key: string): ToolTotals {
  const made = (Object.hasOwn(fold.tools, key) ? fold.tools[key] : undefined) ?? { calls: 0, errors: 0, bytes: 0 };
  fold.tools[key] = made;
  return made;
}

/** Names a plain object already has (`__proto__`, `constructor`…): a transcript names its tools and calls, so they are never keys. */
const inherited = (name: string): boolean => name in Object.prototype;

/** The row a tool is counted under: its own while it has one or there is room for one, else the shared overflow row. */
const toolKey = (fold: FerretFold, tool: string): string =>
  !inherited(tool) && (Object.hasOwn(fold.tools, tool) || Object.keys(fold.tools).length < KEPT_TOOLS)
    ? tool
    : OTHER_TOOLS;

/** Counts `name` in a bounded table; a full table leaves a name out and says so. */
function bump(fold: FerretFold, table: Record<string, UseRow>, name: string, at: number | undefined): void {
  let row = Object.hasOwn(table, name) ? table[name] : undefined;
  if (row === undefined) {
    if (Object.keys(table).length >= KEPT_USES || inherited(name)) {
      fold.usesFull = true;
      return;
    }
    row = { calls: 0, firstAt: null, lastAt: null, untimed: false };
    table[name] = row;
  }
  row.calls += 1;
  if (at === undefined) row.untimed = true;
  else {
    row.firstAt = row.firstAt === null ? at : Math.min(row.firstAt, at);
    row.lastAt = row.lastAt === null ? at : Math.max(row.lastAt, at);
  }
}

/**
 * What the ferret itself loaded and called: MCP servers by call, skills by name. A call it inherited from the conversation it
 * was forked from is not its own, and a record written twice counts once.
 */
function trackUse(fold: FerretFold, event: Extract<ContextEvent, { kind: 'tool-call' }>): boolean {
  if (fold.seenCalls.includes(event.callId)) return false;
  fold.seenCalls.push(event.callId);
  if (fold.seenCalls.length > KEPT_SEEN_CALLS) fold.seenCalls.shift();
  const server = serverOf(event.tool);
  const when = atMs(event.at);
  if (server !== null) bump(fold, fold.servers, serverKey(server), when);
  else if (isSkillTool(event.tool) && event.target !== undefined)
    bump(fold, fold.skills, serverKey(event.target), when);
  // A later call on the same file (an edit, a read of another part) means the earlier large result was acted on.
  const place = event.file ?? event.key;
  if (place !== undefined) for (const big of fold.big) if (big.file === place) big.touched = true;
  return true;
}

/** Counts one more read of `key` in this stretch of context; a full table drops its smallest row, never a larger one. */
function noteRead(
  fold: FerretFold,
  call: PendingCall & { readonly key: string },
  tokens: number,
  kind: ReadRow['kind'],
): void {
  const at = `${String(fold.epoch)}|${call.key}`;
  const row = Object.hasOwn(fold.reads, at) ? fold.reads[at] : undefined;
  if (row !== undefined) {
    row.count += 1;
    row.tokens += tokens;
    if (row.reads.length < KEPT_READ_TURNS) row.reads.push({ turn: call.turn, tokens });
    return;
  }
  const rows = Object.entries(fold.reads);
  if (rows.length >= KEPT_READS) {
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

/** Remembers a large file read until a later call touches the same file; the table keeps the largest. */
function noteBig(fold: FerretFold, call: PendingCall & { readonly key: string }, tokens: number): void {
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
  if (fold.big.length > KEPT_BIG_RESULTS) {
    fold.big.sort((a, b) => b.tokens - a.tokens);
    fold.big.length = KEPT_BIG_RESULTS;
  }
}

function onToolCall(fold: FerretFold, event: Extract<ContextEvent, { kind: 'tool-call' }>, history: boolean): void {
  const fresh = !history && trackUse(fold, event);
  // A call record written twice is one call: it adds nothing and never replaces what the first one said about itself.
  if (!history && !fresh) return;
  const at = atMs(event.at);
  const turn = fold.open ? fold.turns.at(-1) : undefined;
  if (at !== undefined) touch(fold, turn, at);
  if (turn !== undefined) {
    turn.toolCalls += 1;
    turn.messageBytes += event.inputBytes;
  }
  fold.buckets.messages += estimatedTokens(event.inputBytes);
  addedTokens(fold, estimatedTokens(event.inputBytes));
  const stored = !inherited(event.callId);
  const tag = callStarted(fold, event, fresh, at, stored);
  if (stored) {
    const label = `${event.tool}${event.target === undefined ? '' : ` ${event.target}`}`.slice(0, LABEL_MAX);
    fold.pending[event.callId] = {
      tool: event.tool,
      label,
      ...(fresh && event.key !== undefined ? { key: event.key } : {}),
      ...(fresh && event.file !== undefined ? { file: event.file } : {}),
      ...(fresh && event.access !== undefined ? { access: event.access } : {}),
      turn: turn?.n ?? 0,
      ...tag,
    };
    const ids = Object.keys(fold.pending);
    if (ids.length > KEPT_PENDING_CALLS) {
      const gone = fold.pending[ids[0] as string];
      if (gone !== undefined) callForgotten(fold, gone);
      delete fold.pending[ids[0] as string];
    }
  }
  toolRow(fold, toolKey(fold, event.tool)).calls += 1;
}

function onToolResult(fold: FerretFold, event: Extract<ContextEvent, { kind: 'tool-result' }>, history: boolean): void {
  const at = atMs(event.at);
  const turn = fold.open ? fold.turns.at(-1) : undefined;
  if (at !== undefined) touch(fold, turn, at);
  const call = Object.hasOwn(fold.pending, event.callId) ? fold.pending[event.callId] : undefined;
  delete fold.pending[event.callId];
  const row = toolRow(fold, call === undefined ? OTHER_TOOLS : toolKey(fold, call.tool));
  row.bytes += event.bytes;
  if (event.isError) row.errors += 1;
  const tokens = estimatedTokens(event.bytes);
  resultSeen(fold, call, event, at, tokens);
  addedTokens(fold, tokens);
  const read = call !== undefined && isFileRead(call.tool);
  // A failed read returned an error, not the content: a retry after it is not a repeat, and nothing of it is avoidable.
  if (call?.key !== undefined && !history && !event.isError && (read || call.access !== undefined)) {
    const keyed = call as PendingCall & { readonly key: string };
    noteRead(fold, keyed, tokens, read ? 'file' : (call.access as 'url' | 'command'));
    if (read) noteBig(fold, keyed, tokens);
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

/**
 * Follows whether every question so far was turned away at the door (`TurnedAway`). A person's second question while the first has
 * no answer is unsure: the first may have been broken off in the middle of an answer nobody wrote down (Claude Code writes that a
 * person interrupted it as such a second message). So is any other answer, a tool call, thinking and a try that failed.
 */
function onAsked(fold: FerretFold, event: ContextEvent): void {
  const seen = fold.turnedAway;
  if (event.kind !== 'message') seen.unsure = true;
  else if (event.turnedAway === true) {
    seen.some = true;
    seen.asking = null;
  } else if (event.role === 'assistant') seen.unsure = true;
  else if (event.role === 'user') {
    if (!event.harness && seen.asking === 'person') seen.unsure = true;
    seen.asking = event.harness ? (seen.asking ?? 'harness') : 'person';
  }
}

function onMessage(fold: FerretFold, event: Extract<ContextEvent, { kind: 'message' }>): void {
  const at = atMs(event.at);
  if (event.ended !== undefined) endReported(fold, event.ended, at);
  // A background command's end that Claude queued while busy is a record for the timeline only: it changes no number here.
  if (event.ended?.queued === true) return;
  if (event.role === 'user' && !event.harness && fold.firstUserBytes === null) fold.firstUserBytes = event.bytes;
  const opens = event.role === 'user' && !event.harness && !fold.sawStarted;
  const turn = opens ? startTurn(fold, at ?? fold.lastAt ?? 0) : fold.open ? fold.turns.at(-1) : undefined;
  if (at !== undefined) touch(fold, turn, at);
  fold.buckets.messages += estimatedTokens(event.bytes);
  addedTokens(fold, estimatedTokens(event.bytes));
  if (turn !== undefined) turn.messageBytes += event.bytes;
}

function onCompaction(fold: FerretFold, event: Extract<ContextEvent, { kind: 'compaction' }>): void {
  const at = atMs(event.at) ?? fold.lastAt ?? 0;
  const turn = turnOf(fold, at);
  touch(fold, turn, at);
  turn.compacted = true;
  fold.compactionBetween = true;
  fold.epoch += 1;
  // The context after a compaction is its summary; every earlier part of it is gone.
  fold.buckets = { fileReads: 0, toolResults: 0, messages: event.tokensAfter === undefined ? 0 : event.tokensAfter };
  clearTokens(fold);
  fold.compactions.push({
    at,
    turn: turn.n,
    trigger: event.trigger ?? null,
    before: event.tokensBefore ?? null,
    after: event.tokensAfter ?? null,
  });
  if (fold.compactions.length > KEPT_COMPACTIONS) fold.compactions.shift();
}

function onSettings(fold: FerretFold, event: Extract<ContextEvent, { kind: 'settings' }>): void {
  const settings = fold.settings;
  if (event.model !== undefined) settings.model = event.model;
  if (event.harness !== undefined) settings.harness = event.harness;
  if (event.effort !== undefined) settings.effort = event.effort;
  if (event.tier !== undefined) settings.tier = event.tier;
  const snapshot = `${settings.model ?? ''}|${settings.effort ?? ''}|${settings.tier ?? ''}`;
  if (fold.lastSettings !== undefined && fold.lastSettings !== snapshot) fold.settingsChanged = true;
  fold.lastSettings = snapshot;
}

function onTurn(fold: FerretFold, event: Extract<ContextEvent, { kind: 'turn' }>): void {
  const at = atMs(event.at) ?? fold.lastAt ?? 0;
  if (event.state === 'started') {
    fold.sawStarted = true;
    startTurn(fold, at);
    touch(fold, fold.turns.at(-1), at);
    return;
  }
  touch(fold, fold.open ? fold.turns.at(-1) : undefined, at);
  fold.open = false;
}

/**
 * Folds a page of context events into one ferret's state, in order. A TURN starts at the harness's own `started` marker or,
 * for a harness that writes none (Claude), at a message a person wrote; it ends at the harness's end marker. A request that
 * arrives with no turn open opens one. Pure: the state is changed in place and nothing is read or written.
 */
export function foldEvents(
  fold: FerretFold,
  events: readonly ContextEvent[],
  catalog: readonly AnalyticsPricingRate[],
  /** Who the session ran on, and when it moved: each call is booked to the login in force at its own time. */
  timeline?: LoginTimeline,
  /** The time now: a line dated after it never moves the week's edge the cost cells are pruned at (a ferret can write such a line itself). */
  nowMs?: number,
): void {
  for (const event of events) {
    if (fold.accountingOverflow || fold.accountingDoubt !== undefined) break;
    const history = inheritedEvent(fold, event);
    // What only seems inherited (no proved start of its own) is not left out here: it may be the answer that cost something.
    const own = !history || fold.spendFromOffset === undefined;
    switch (event.kind) {
      case 'usage':
        onUsage(fold, event, catalog, timeline, nowMs);
        break;
      case 'tool-call':
        if (own) onAsked(fold, event);
        onToolCall(fold, event, history);
        break;
      case 'tool-result':
        onToolResult(fold, event, history);
        break;
      case 'message':
        if (own) onAsked(fold, event);
        onMessage(fold, history ? { ...event, harness: true } : event);
        break;
      case 'other':
        if (own) onAsked(fold, event);
        break;
      case 'compaction':
        if (own) onAsked(fold, event);
        if (history) {
          fold.compactionBetween = true;
          fold.epoch += 1;
          fold.buckets = { fileReads: 0, toolResults: 0, messages: event.tokensAfter ?? 0 };
          clearTokens(fold);
        } else onCompaction(fold, event);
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
