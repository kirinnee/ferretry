import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import type { AddedItem, AnalyticsPricingRate } from '../../../contract/index.ts';
import { classifyMiss, type MissCall } from './cache-miss.ts';
import { priceCall } from './call-cost.ts';
import {
  type FerretFold,
  KEPT_COMPACTIONS,
  KEPT_ITEMS,
  KEPT_MISSES,
  KEPT_PENDING_CALLS,
  KEPT_POINTS,
  KEPT_TOOLS,
  KEPT_TURNS,
  type LastCall,
  OTHER_TOOLS,
  type ToolTotals,
  type TurnDraft,
} from './fold-state.ts';
import { estimatedTokens, isFileRead } from './tool-kind.ts';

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
    unpricedCalls: 0,
    costWhy: undefined,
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
  if (fold.turns.length > KEPT_TURNS) fold.turns.shift();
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
function attribute(fold: FerretFold, context: number): void {
  const { fileReads, toolResults, messages } = fold.buckets;
  const known = fileReads + toolResults + messages;
  const scale = known > context && known > 0 ? context / known : 1;
  fold.sources.fileReads += fileReads * scale;
  fold.sources.toolResults += toolResults * scale;
  fold.sources.messages += messages * scale;
  fold.sources.fixed += Math.max(0, context - known * scale);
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

function onUsage(fold: FerretFold, raw: Usage, catalog: readonly AnalyticsPricingRate[]): void {
  const event = { ...raw, model: raw.model ?? fold.settings.model, harness: raw.harness ?? fold.settings.harness };
  if (event.sessionTotal !== undefined) {
    if (event.sessionTotal === fold.sessionTotal) return;
    fold.sessionTotal = event.sessionTotal;
  }
  const input = event.input ?? 0;
  const cacheRead = event.cacheRead ?? 0;
  const cacheWrite = event.cacheWrite ?? 0;
  const output = event.output ?? 0;
  if (input + cacheRead + cacheWrite + output === 0) return;
  const at = atMs(event.at) ?? fold.lastAt ?? 0;
  const turn = turnOf(fold, at);
  touch(fold, turn, at);
  const billed = input + cacheRead + cacheWrite;
  const priced = priceCall(
    {
      model: event.model,
      at,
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
  const previous = fold.last;
  const repeated = previous !== undefined && event.messageId !== undefined && previous.messageId === event.messageId;

  if (repeated) {
    // Claude writes one record per content block of a reply, each with the reply's usage: one request, counted at its largest.
    const out = Math.max(previous.output, output);
    turn.out += out - previous.output;
    fold.totals.out += out - previous.output;
    const delta = (costMicros ?? 0) - (previous.costMicros ?? 0);
    turn.costMicros += delta;
    fold.totals.costMicros += delta;
    fold.last = { ...previous, output: out, costMicros: costMicros ?? previous.costMicros };
    return;
  }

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
  const miss = classifyMiss(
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
  fold.compactionBetween = false;
  fold.settingsChanged = false;

  const context = event.contextTokens ?? billed;
  attribute(fold, billed);
  turn.calls += 1;
  turn.inCache += cacheRead;
  turn.inNew += input + cacheWrite;
  turn.out += output;
  turn.ctxAfter = context;
  turn.lastModel = event.model ?? turn.lastModel;
  if (event.model !== undefined && !turn.models.includes(event.model) && turn.models.length < 4)
    turn.models.push(event.model);
  if (event.contextWindow !== undefined) {
    turn.window = event.contextWindow;
    fold.window = Math.max(fold.window ?? 0, event.contextWindow);
  }
  if (costMicros === undefined) {
    turn.unpricedCalls += 1;
    turn.costWhy ??= costWhy;
    fold.totals.unpricedCalls += 1;
    fold.totals.costWhy ??= costWhy;
  } else {
    turn.costMicros += costMicros;
    fold.totals.costMicros += costMicros;
  }
  fold.totals.calls += 1;
  fold.totals.inCache += cacheRead;
  fold.totals.inNew += input + cacheWrite;
  fold.totals.out += output;
  fold.ctx = context;
  if (fold.peak === null || context > fold.peak.tokens)
    fold.peak = { tokens: context, window: event.contextWindow ?? fold.window, turn: turn.n };
  fold.growth.push([at, context]);
  fold.growth = thinned(fold.growth);
  if (miss !== null) {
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

function onToolCall(fold: FerretFold, event: Extract<ContextEvent, { kind: 'tool-call' }>): void {
  const at = atMs(event.at);
  const turn = fold.open ? fold.turns.at(-1) : undefined;
  if (at !== undefined) touch(fold, turn, at);
  if (turn !== undefined) {
    turn.toolCalls += 1;
    turn.messageBytes += event.inputBytes;
  }
  fold.buckets.messages += estimatedTokens(event.inputBytes);
  if (!inherited(event.callId)) {
    const label = `${event.tool}${event.target === undefined ? '' : ` ${event.target}`}`.slice(0, LABEL_MAX);
    fold.pending[event.callId] = { tool: event.tool, label };
    const ids = Object.keys(fold.pending);
    if (ids.length > KEPT_PENDING_CALLS) delete fold.pending[ids[0] as string];
  }
  toolRow(fold, toolKey(fold, event.tool)).calls += 1;
}

function onToolResult(fold: FerretFold, event: Extract<ContextEvent, { kind: 'tool-result' }>): void {
  const at = atMs(event.at);
  const turn = fold.open ? fold.turns.at(-1) : undefined;
  if (at !== undefined) touch(fold, turn, at);
  const call = Object.hasOwn(fold.pending, event.callId) ? fold.pending[event.callId] : undefined;
  delete fold.pending[event.callId];
  const row = toolRow(fold, call === undefined ? OTHER_TOOLS : toolKey(fold, call.tool));
  row.bytes += event.bytes;
  if (event.isError) row.errors += 1;
  const tokens = estimatedTokens(event.bytes);
  const read = call !== undefined && isFileRead(call.tool);
  if (read) fold.buckets.fileReads += tokens;
  else fold.buckets.toolResults += tokens;
  if (turn !== undefined && tokens > 0)
    addItem(turn, {
      kind: read ? 'file-read' : 'tool-result',
      label: call?.label ?? 'A tool result',
      tokens: { tokens, estimated: true },
    });
}

function onMessage(fold: FerretFold, event: Extract<ContextEvent, { kind: 'message' }>): void {
  const at = atMs(event.at);
  const opens = event.role === 'user' && !event.harness && !fold.sawStarted;
  const turn = opens ? startTurn(fold, at ?? fold.lastAt ?? 0) : fold.open ? fold.turns.at(-1) : undefined;
  if (at !== undefined) touch(fold, turn, at);
  fold.buckets.messages += estimatedTokens(event.bytes);
  if (turn !== undefined) turn.messageBytes += event.bytes;
}

function onCompaction(fold: FerretFold, event: Extract<ContextEvent, { kind: 'compaction' }>): void {
  const at = atMs(event.at) ?? fold.lastAt ?? 0;
  const turn = turnOf(fold, at);
  touch(fold, turn, at);
  turn.compacted = true;
  fold.compactionBetween = true;
  // The context after a compaction is its summary; every earlier part of it is gone.
  fold.buckets = { fileReads: 0, toolResults: 0, messages: event.tokensAfter === undefined ? 0 : event.tokensAfter };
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
): void {
  for (const event of events) {
    switch (event.kind) {
      case 'usage':
        onUsage(fold, event, catalog);
        break;
      case 'tool-call':
        onToolCall(fold, event);
        break;
      case 'tool-result':
        onToolResult(fold, event);
        break;
      case 'message':
        onMessage(fold, event);
        break;
      case 'compaction':
        onCompaction(fold, event);
        break;
      case 'settings':
        onSettings(fold, event);
        break;
      case 'turn':
        onTurn(fold, event);
        break;
    }
  }
}
