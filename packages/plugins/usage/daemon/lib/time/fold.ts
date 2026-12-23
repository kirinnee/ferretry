import type { ContextCommandKind, ContextEvent } from '@ferretry/plugin-conversation/contract';
import type { TimeKind } from '../../../contract/index.ts';
import { inheritedEvent } from '../context/call-ownership.ts';
import { type CommandGroup } from '../../../contract/index.ts';
import { groupOf } from '../context/command-cost.ts';
import { isQuestionTool } from '../context/tool-kind.ts';
import { ownRun } from '../run-rule.ts';
import { type Breakdown, addStretch } from './breakdown.ts';
import { copyRuns, emptyRuns, recordRun, type RunsFold } from './calls.ts';
import { boundSpans, isWaitingKind, MAX_SPANS, type Span } from './spans.ts';

/**
 * ONE FERRET'S TIME, FOLDED FROM CONVERSATION'S EVENTS, a page at a time, resumable from a byte offset like Context's fold.
 *
 * EVERY MILLISECOND IS COUNTED ONCE. The ferret's own timeline (`main`) is one unbroken run of spans from its first event, and
 * each millisecond of it is in exactly one:
 *  1. a call running in the foreground (of several at once: the one that started first, until it ends, then the next);
 *  2. else a model request in flight: from what started it (a message, a tool result) to the last record of its reply;
 *  3. else a gap between turns, named by what ENDED it: a background command's end is that command's kind, another ferret's
 *     message is `ferret`, a person's is `idle`;
 *  4. else nothing recorded.
 * A command left running in the background (Claude) runs BESIDE it and is never added to a total again.
 *
 * TIME NEVER RUNS BACKWARDS. A record's time is the later of its own and the latest seen before it (files were measured with
 * records out of order and going back), so no span is negative and the totals always add up to the whole.
 *
 * Pure: the state is changed in place; nothing is read, written or timed here. The state is plain data so a size can be
 * estimated and a copy taken.
 */

/** A foreground call that has started and has not been answered. */
interface OpenCall {
  readonly id: string;
  readonly start: number;
  readonly kind: TimeKind;
  readonly tool: string;
  readonly target?: string;
  readonly command?: Exclude<ContextCommandKind, 'read'>;
  readonly turn: number;
  readonly offset: number;
  /** The group Command cost files this call under (its own, also for a poll that starts a command). */
  readonly group: CommandGroup;
  /** The handle of the command this call polls, when it is a poll. */
  readonly polls?: string;
  /** The other handles the same poll names (a script can poll several); `polls` is the first. */
  readonly alsoPolls?: readonly string[];
  /** A poll whose script also starts commands (Codex): what it finds running that was not running before is its own run. */
  readonly starts?: true;
  /** What the call itself is, when a poll takes the kind of the command it waits for (a new run of its own takes this one). */
  readonly own?: { readonly kind: TimeKind; readonly command?: Exclude<ContextCommandKind, 'read'> };
}

/** A command that runs BESIDE the ferret: from when it was started to when its end was reported. */
export interface BesideRow {
  readonly from: number;
  to: number;
  readonly kind: TimeKind;
  readonly tool: string;
  readonly target?: string;
  readonly command?: Exclude<ContextCommandKind, 'read'>;
  readonly turn: number;
  readonly offset: number;
  readonly group: CommandGroup;
  failed?: true;
  /** False when nobody recorded its end: `to` is then the last event. */
  endKnown: boolean;
  /** The handles of the command's processes still running (Codex): every one points at this row, which closes with the last. */
  handles?: string[];
  /** Nobody recorded its end: `to` is the last event that spoke of it, and it is never drawn on to the end of the file. */
  lost?: true;
}

export interface TimeFold {
  /** Where the next read starts, which file those offsets name, and its size when last read. */
  offset: number;
  file: string;
  checkpoint?: string;
  size: number;
  spendFromOffset: number | undefined;
  ownerCreatedAt: string | undefined;
  /** The first event of the ferret's own work, the latest time seen, and the time every span has been written up to. */
  startedAt: number | undefined;
  clock: number | undefined;
  cursor: number | undefined;
  /** Turn counting, exactly Context's rule. */
  turn: number;
  /** How many seams (a person's message, a turn's start or end) the lane has crossed. */
  seams: number;
  /** A turn started at this time and no event has named the gap before it yet: the next record does (a person, usually). */
  cutAt: number | undefined;
  open: boolean;
  sawStarted: boolean;
  sessionTotal: number | undefined;
  recentRequests: string[];
  recentCalls: string[];
  calls: OpenCall[];
  /** A model request in flight: when it started and the time of the last record of its reply. */
  request: { start: number; last: number } | undefined;
  openBeside: Map<string, BesideRow>;
  closedBeside: BesideRow[];
  besideTotal: number;
  spans: Span[];
  /** Milliseconds by `kind|waiting`: kept apart from the spans, so folding spans never changes a total. */
  totals: Record<string, number>;
  /** The same milliseconds by what the ferret did (kind, command word, tool, target), exact and bounded (breakdown.ts); never folded. */
  breakdown: Breakdown;
  /** The longest finished waiting spans, longest first. */
  longest: Span[];
  /** The runs, for the Calls view: the slowest and a table by tool, bounded (calls.ts). */
  runs: RunsFold;
}

const KEPT_CALLS = 512;
/** The most handles one command holds, and the most live handles the fold follows: the oldest row is closed, its end not known. */
const MAX_HANDLES = 32;
const KEPT_HANDLES = 512;
const KEPT_BESIDE = 600;
const KEPT_RECENT = 128;
const LONGEST = 10;

export const emptyTime = (): TimeFold => ({
  offset: 0,
  file: '',
  size: 0,
  spendFromOffset: 0,
  ownerCreatedAt: undefined,
  startedAt: undefined,
  clock: undefined,
  cursor: undefined,
  turn: 0,
  seams: 0,
  cutAt: undefined,
  open: false,
  sawStarted: false,
  sessionTotal: undefined,
  recentRequests: [],
  recentCalls: [],
  calls: [],
  request: undefined,
  openBeside: new Map(),
  closedBeside: [],
  besideTotal: 0,
  spans: [],
  totals: {},
  breakdown: new Map(),
  longest: [],
  runs: emptyRuns(),
});

const instant = (value: string | undefined): number | undefined => {
  const parsed = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

/** The tools whose open call is a question or approval waiting for a person. */
const QUESTION_TOOLS = new Set(['askuserquestion', 'request_user_input', 'exitplanmode']);

/** What a foreground call's time is called: tests, builds, type checks and lints are `build`; the rest as the reader said. */
function callKind(tool: string, command: ContextCommandKind | undefined): TimeKind {
  if (QUESTION_TOOLS.has(tool.toLowerCase())) return 'you';
  switch (command) {
    case 'test':
    case 'typecheck':
    case 'lint':
    case 'build':
      return 'build';
    case 'ci':
    case 'sleep':
    case 'ferret':
      return command;
    default:
      return 'command';
  }
}

const totalKey = (kind: TimeKind, waiting: boolean): string => `${kind}|${waiting ? 1 : 0}`;
export const splitTotalKey = (key: string): { kind: TimeKind; waiting: boolean } => {
  const [kind, waiting] = key.split('|');
  return { kind: kind as TimeKind, waiting: waiting === '1' };
};

/** Remembers a finished waiting span if it is among the longest. */
function consider(fold: TimeFold, span: Span): void {
  if (!span.waiting || span.folded !== undefined) return;
  const width = span.to - span.from;
  if (fold.longest.length >= LONGEST && width <= (fold.longest.at(-1) as Span).to - (fold.longest.at(-1) as Span).from)
    return;
  fold.longest.push({ ...span });
  fold.longest.sort((a, b) => b.to - b.from - (a.to - a.from) || a.from - b.from);
  if (fold.longest.length > LONGEST) fold.longest.length = LONGEST;
}

/** Writes one stretch down: counted in its total once, and joined to the span before it when it is the same thing continuing. */
function put(fold: TimeFold, span: Span): void {
  if (span.to <= span.from) return;
  const key = totalKey(span.kind, span.waiting);
  fold.totals[key] = (fold.totals[key] ?? 0) + (span.to - span.from);
  const last = fold.spans.at(-1);
  const continued =
    last !== undefined &&
    span.id !== undefined &&
    last.id === span.id &&
    last.kind === span.kind &&
    last.waiting === span.waiting &&
    last.to === span.from;
  addStretch(fold.breakdown, span, continued);
  if (continued) {
    (last as Span).to = span.to;
    return;
  }
  if (last !== undefined) consider(fold, last);
  fold.spans.push(span);
  if (fold.spans.length > 6_000) fold.spans = boundSpans(fold.spans);
}

/** A gap never joins the one before it across a seam (a person's message, a turn's start or end): its id carries the count. */
const gap = (kind: TimeKind, from: number, to: number, seam: number): Span => ({
  kind,
  waiting: true,
  from,
  to,
  id: `g:${kind}:${String(seam)}`,
});

const callSpan = (call: OpenCall, from: number, to: number): Span => ({
  kind: call.kind,
  waiting: isWaitingKind(call.kind),
  from,
  to,
  id: `c:${call.id}`,
  turn: call.turn,
  tool: call.tool,
  ...(call.target === undefined ? {} : { target: call.target }),
  ...(call.command === undefined ? {} : { command: call.command }),
  offset: call.offset,
});

/** What the time since `cursor` was, given what is open now; the event at `to` has not been applied yet. */
function settle(fold: TimeFold, to: number, closer: TimeKind, reply: boolean): void {
  const cursor = fold.cursor as number;
  if (to > cursor) {
    const head = fold.calls[0];
    if (head !== undefined) put(fold, callSpan(head, cursor, to));
    else if (fold.request !== undefined && reply)
      put(fold, { kind: 'model', waiting: false, from: cursor, to, id: `m:${String(fold.seams)}`, turn: fold.turn });
    else put(fold, gap(closer, cursor, to, fold.seams));
    fold.cursor = to;
  }
  if (reply) {
    fold.request ??= { start: to, last: to };
    fold.request.last = to;
  }
}

/** A message, a tool result or a command's end asks the model for a reply: a request is in flight from now. */
const trigger = (fold: TimeFold, at: number): void => {
  fold.request = { start: at, last: at };
};

function startTurn(fold: TimeFold): void {
  fold.turn += 1;
  fold.open = true;
}

/** Marks the span of a call that failed, near the end where it was just written. */
function markFailed(fold: TimeFold, callId: string): void {
  for (let at = fold.spans.length - 1; at >= 0 && at >= fold.spans.length - 64; at -= 1) {
    const span = fold.spans[at] as Span;
    if (span.id === `c:${callId}`) {
      span.failed = true;
      return;
    }
  }
}

function remember(list: string[], id: string): boolean {
  if (list.includes(id)) return false;
  list.push(id);
  if (list.length > KEPT_RECENT) list.shift();
  return true;
}

function closeBeside(fold: TimeFold, row: BesideRow): void {
  fold.besideTotal += 1;
  recordRun(fold.runs, {
    tool: row.tool,
    group: row.group,
    from: row.from,
    ms: row.endKnown ? row.to - row.from : undefined,
    failed: row.failed === true,
    offset: row.offset,
    waiting: isWaitingKind(row.kind),
  });
  const { handles: _handles, lost: _lost, ...done } = row;
  fold.closedBeside.push(done);
  if (fold.closedBeside.length > KEPT_BESIDE * 2) {
    fold.closedBeside.sort((a, b) => b.to - b.from - (a.to - a.from) || a.from - b.from);
    fold.closedBeside.length = KEPT_BESIDE;
  }
}

/**
 * A person, a new turn or a turn's end finds calls still open: nothing will answer them (an interrupt, a crash, a resume).
 * They end at the last event BEFORE it, their end not known, so they never take the time after. (A command a call left running
 * is no open call: it is a row beside already.)
 */
function dropStale(fold: TimeFold, before: number): void {
  if (fold.calls.length === 0) return;
  settle(fold, before, 'none', false);
  for (const call of fold.calls) forgetCall(fold.runs, call);
  fold.calls = [];
}

/** A call that will never get its result (cut off, dropped, or the read ended) is a run whose end nobody recorded, as Command cost counts it; a poll that starts nothing and a question for a person are none. */
function forgetCall(runs: RunsFold, call: OpenCall): void {
  if ((call.polls !== undefined && call.starts !== true) || isQuestionTool(call.tool)) return;
  recordRun(runs, {
    tool: call.tool,
    group: call.group,
    from: call.start,
    ms: undefined,
    failed: false,
    offset: call.offset,
    waiting: isWaitingKind(ownOf(call).kind),
  });
}

/** A row of a command beside, put under each of its handles; the oldest is closed, its end not known, past the bounds. */
function placeBeside(fold: TimeFold, handles: readonly string[], row: BesideRow): void {
  row.handles = handles.slice(-MAX_HANDLES);
  const rows = (): Set<BesideRow> => new Set([...fold.openBeside.values()]);
  while (rows().size >= KEPT_BESIDE || fold.openBeside.size + row.handles.length > KEPT_HANDLES) {
    const oldest = rows().values().next().value as BesideRow | undefined;
    if (oldest === undefined) break;
    for (const handle of oldest.handles ?? []) fold.openBeside.delete(handle);
    closeBeside(fold, oldest);
  }
  for (const handle of row.handles) {
    const old = fold.openBeside.get(handle);
    if (old !== undefined && old !== row) {
      // A handle still held by an earlier run belongs to the new one from now; that run ends, its end not known, if it was its last.
      old.handles = (old.handles ?? []).filter(other => other !== handle);
      if (old.handles.length === 0) closeBeside(fold, { ...old, endKnown: false });
    }
    fold.openBeside.set(handle, row);
  }
}

/** One handle of the command ended: the row closes, once, when it was the last. */
function endHandle(fold: TimeFold, row: BesideRow, handle: string, at: number, known = true): void {
  fold.openBeside.delete(handle);
  row.handles = (row.handles ?? []).filter(other => other !== handle);
  if (row.handles.length === 0) closeRow(fold, row, at, known);
}

/** The command ended (or a result cut short ended it with no time: `known` false): the row closes, once, however many handles it held. */
function closeRow(fold: TimeFold, row: BesideRow, at: number, known = true): void {
  for (const handle of row.handles ?? []) fold.openBeside.delete(handle);
  closeBeside(fold, { ...row, to: at, endKnown: known });
}

/** The row now holds these handles instead of `from`; it was spoken of at `at`. */
function followRow(fold: TimeFold, row: BesideRow, from: string, to: readonly string[], at: number): void {
  for (const handle of row.handles ?? []) fold.openBeside.delete(handle);
  const kept = (row.handles ?? []).filter(handle => handle !== from);
  row.handles = [...kept, ...to.filter(handle => !kept.includes(handle))].slice(-MAX_HANDLES);
  row.to = Math.max(row.to, at);
  for (const handle of row.handles) fold.openBeside.set(handle, row);
}

/** What a call is itself: a poll's own kind and command word, not the one it took from the command it waits for. */
const ownOf = (call: OpenCall): { kind: TimeKind; command?: Exclude<ContextCommandKind, 'read'> } =>
  call.own ?? { kind: call.kind, ...(call.command === undefined ? {} : { command: call.command }) };

/** What a call that started a command is, as a row beside from its start. */
const rowOf = (call: OpenCall, to: number, own = ownOf(call)): BesideRow => ({
  from: call.start,
  to,
  kind: own.kind,
  tool: call.tool,
  ...(call.target === undefined ? {} : { target: call.target }),
  ...(own.command === undefined ? {} : { command: own.command }),
  turn: call.turn,
  offset: call.offset,
  group: call.group,
  endKnown: false,
});

function onResult(fold: TimeFold, event: Extract<ContextEvent, { kind: 'tool-result' }>, at: number): void {
  const call = fold.calls.find(open => open.id === event.callId);
  if (call === undefined) return;
  settle(fold, at, 'none', false);
  // A failure is marked exactly once. A failed result marks its own main span (the call, or the poll that heard it), UNLESS the
  // command's failure was put on a row beside, which then carries it. A call that errored itself always marks its own span.
  const commandFailed = event.ended?.failed === true || event.exitFailed === true;
  let placed = false;
  const cut = event.endUnrecorded === true;
  const failRow = (row: BesideRow): void => {
    // One result is one failure, even when it names several commands: the first row it reaches carries it.
    if (placed) return;
    row.failed = true;
    placed = true;
  };
  const left = [event.background ?? event.running, ...(event.alsoRunning ?? [])].filter(
    (handle): handle is string => handle !== undefined,
  );
  const live = event.background === undefined ? left : [];
  fold.calls.splice(fold.calls.indexOf(call), 1);
  // What the result does to the call's OWN run (a call that is no poll, or a poll that also starts commands) is the one rule
  // Command cost counts by (run-rule.ts): it ends here, goes on beside as a row, or is a session that came back.
  const own =
    call.polls === undefined || call.starts === true
      ? ownRun({
          left,
          polls: call.polls !== undefined,
          isOpen: handle => fold.openBeside.has(handle),
          isError: event.isError,
        })
      : undefined;
  if (call.polls === undefined && own !== undefined) {
    // A session already held that comes back in a call naming no poll (a script polling through a variable) is the SAME command:
    // that row goes on, spoken of again, and nothing is overwritten.
    for (const handle of own.again) {
      const held = fold.openBeside.get(handle);
      if (held !== undefined) held.to = Math.max(held.to, at);
    }
    if (own.run === 'goes-on' && commandFailed) {
      const held = fold.openBeside.get(own.again[0] as string);
      if (held !== undefined) failRow(held);
    }
    if (own.run === 'opens') {
      // Claude: the command goes on beside. Codex: its time in the main lane ends here, and it goes on as ONE row holding every handle.
      const row = event.background === undefined ? { ...rowOf(call, at), lost: true as const } : rowOf(call, at);
      if (commandFailed && event.background === undefined) failRow(row);
      placeBeside(fold, own.rest, row);
    }
  } else {
    // A poll of one or more handles (a script can poll several): each is judged by the same rule, what the result says deciding
    // what becomes of the command it polled. The poll's own time was the kind of the first command it knew.
    for (const polled of [call.polls as string, ...(call.alsoPolls ?? [])]) {
      const row = fold.openBeside.get(polled);
      if (row === undefined) continue;
      row.to = Math.max(row.to, at);
      if (call.starts !== true) {
        // A failed exit is this row's, marked before the row can be closed (a closed row is a copy).
        if (event.exitFailed === true) failRow(row);
        if (live.includes(polled)) {
          // still running: it goes on
        } else if (live.length > 0) {
          // It moved (a cell became a session): the command goes on under the handles nobody else holds, or is over when
          // those are held already.
          const free = live.filter(handle => !fold.openBeside.has(handle) || fold.openBeside.get(handle) === row);
          if (free.length > 0) followRow(fold, row, polled, free, at);
          else endHandle(fold, row, polled, at);
        } else if (event.ended !== undefined || cut) {
          if (event.ended?.failed === true) failRow(row);
          endHandle(fold, row, polled, at, !cut);
        }
      } else if (live.includes(polled)) {
        // The row goes on, so a failed exit is the poll's own new run's (a choice: a result with one exit code cannot say which
        // command it was): its row below, or its own run when it ended here.
      } else {
        // The polled command ended (a failed exit is its).
        if (event.exitFailed === true || event.ended?.failed === true) failRow(row);
        endHandle(fold, row, polled, at, !cut);
      }
    }
    if (own?.run === 'opens') {
      const run = { ...rowOf(call, at, ownOf(call)), lost: true as const };
      if (event.exitFailed === true) failRow(run);
      placeBeside(fold, own.rest, run);
    }
  }
  if (own?.run === 'ends' && !isQuestionTool(call.tool))
    recordRun(fold.runs, {
      tool: call.tool,
      group: call.group,
      from: call.start,
      ms: cut ? undefined : at - call.start,
      failed: event.isError || (commandFailed && !placed),
      offset: call.offset,
      waiting: isWaitingKind(ownOf(call).kind),
    });
  if (event.isError || (commandFailed && !placed)) markFailed(fold, call.id);
  if (fold.calls.length === 0) trigger(fold, at);
}

function onUsage(fold: TimeFold, event: Extract<ContextEvent, { kind: 'usage' }>, at: number): void {
  settle(fold, at, 'none', true);
  // A request written twice is one request, and a record that changed no running total is none: only a new one opens a turn.
  const fresh = event.messageId === undefined || remember(fold.recentRequests, event.messageId);
  if (event.sessionTotal !== undefined) {
    if (event.sessionTotal === fold.sessionTotal) return;
    fold.sessionTotal = event.sessionTotal;
  }
  const empty = (event.input ?? 0) + (event.output ?? 0) + (event.cacheRead ?? 0) + (event.cacheWrite ?? 0) === 0;
  if (fresh && !empty && !fold.open) startTurn(fold);
}

const states = new WeakMap<TimeFold, number>();
let stateCount = 0;

/**
 * Which state a fold is in: a number no other fold or state of this process ever had. It changes whenever {@link foldTime} is given
 * events, so what was worked out from one state (a ferret's folded lane) is used again only while the number is the same.
 */
export function foldState(fold: TimeFold): number {
  const known = states.get(fold);
  if (known !== undefined) return known;
  stateCount += 1;
  states.set(fold, stateCount);
  return stateCount;
}

/** Folds a page of events into one ferret's time, in the order they were written. */
export function foldTime(fold: TimeFold, events: readonly ContextEvent[]): void {
  if (events.length > 0) states.set(fold, ++stateCount);
  for (const event of events) {
    if (inheritedEvent(fold, event)) {
      if (event.kind === 'turn' && event.state === 'started') fold.sawStarted = true;
      continue;
    }
    const stated = instant(event.at);
    if (fold.clock === undefined) {
      if (stated === undefined) continue;
      fold.startedAt = fold.clock = fold.cursor = stated;
    }
    const before = fold.clock;
    const at = Math.max(fold.clock, stated ?? fold.clock);
    fold.clock = at;
    // Settings and the harness's own instructions (a developer or system message) come between a turn's start and its first words.
    const inert =
      event.kind === 'settings' || (event.kind === 'message' && event.role !== 'user' && event.role !== 'assistant');
    if (fold.cutAt !== undefined && !inert) {
      // A person's (or a ferret's) message names the gap before it, and a turn's start inside that gap only splits it in two of
      // the same kind; anything else after a turn's start finds the gap unnamed, and it ends at the start. Either way the start
      // is a seam nothing joins across.
      const who =
        event.kind === 'message' && event.role === 'user' && event.ended?.queued !== true
          ? (event.from ?? (event.harness ? 'harness' : 'person'))
          : undefined;
      settle(
        fold,
        fold.cutAt,
        who === undefined || who === 'harness' ? 'none' : who === 'ferret' ? 'ferret' : 'idle',
        false,
      );
      fold.seams += 1;
      fold.cutAt = undefined;
    }
    switch (event.kind) {
      case 'message': {
        if (event.role === 'assistant') {
          // A line the harness wrote in the model's name ("no response requested", an interrupt) is no reply of the model's.
          settle(fold, at, 'none', !event.harness);
          break;
        }
        if (event.role !== 'user') break;
        if (!event.harness && event.ended?.queued !== true && !fold.sawStarted) startTurn(fold);
        const from = event.from ?? (event.harness ? 'harness' : 'person');
        const row = event.ended === undefined ? undefined : fold.openBeside.get(event.ended.task);
        if (event.ended?.queued === true) {
          // Queued while the harness was busy: it says when the command ended and nothing about the ferret's own time, and a
          // report of a command already closed (the same end written again) changes nothing.
          if (row === undefined || event.ended === undefined) break;
          fold.openBeside.delete(event.ended.task);
          // The command ended when the report SAYS it did (as Command cost reads it), never later: a queued report is written when the harness got to it.
          row.to = Math.max(row.from, stated ?? at);
          row.endKnown = true;
          if (event.ended.failed) row.failed = true;
          closeBeside(fold, row);
        } else if (event.ended !== undefined && row !== undefined) {
          fold.openBeside.delete(event.ended.task);
          // The command ended when the report SAYS it did (as Command cost reads it), never later: a queued report is written when the harness got to it.
          row.to = Math.max(row.from, stated ?? at);
          row.endKnown = true;
          if (event.ended.failed) row.failed = true;
          closeBeside(fold, row);
          settle(fold, at, row.kind, false);
          if (fold.calls.length === 0) trigger(fold, at);
        } else if (from !== 'harness') {
          dropStale(fold, before);
          settle(fold, at, from === 'ferret' ? 'ferret' : 'idle', false);
          fold.seams += 1;
          trigger(fold, at);
        } else if (fold.calls.length === 0) {
          // A notice that ends nothing we know: it starts a request, and the gap before it is nobody's.
          settle(fold, at, 'none', false);
          trigger(fold, at);
        }
        break;
      }
      case 'tool-call': {
        if (!remember(fold.recentCalls, event.callId)) break;
        settle(fold, at, 'none', true);
        // `read` is Context's word: Time has no such kind, so a file print is any other command here.
        const command = event.command === 'read' ? undefined : event.command;
        // The command a poll waits for: the first of the handles it names that is a command beside.
        const waited = [event.polls, ...(event.alsoPolls ?? [])]
          .map(handle => (handle === undefined ? undefined : fold.openBeside.get(handle)))
          .find(row => row !== undefined);
        const own = {
          kind: callKind(event.tool, command),
          ...(command === undefined ? {} : { command }),
        };
        fold.calls.push({
          id: event.callId,
          start: at,
          // A poll waits for that command: its time is the command's kind (test, build, ci, sleep ...), or plain command time.
          kind: waited === undefined ? own.kind : waited.kind,
          tool: event.tool,
          ...(event.target === undefined ? {} : { target: event.target }),
          ...(waited === undefined
            ? command === undefined
              ? {}
              : { command }
            : waited.command === undefined
              ? {}
              : { command: waited.command }),
          ...(waited === undefined ? {} : { own }),
          ...(event.alsoPolls === undefined ? {} : { alsoPolls: event.alsoPolls }),
          ...(event.starts === true ? { starts: true as const } : {}),
          turn: fold.turn,
          offset: event.offset,
          group: groupOf(event.tool, event.command, event.noCommand === true),
          ...(event.polls === undefined ? {} : { polls: event.polls }),
        });
        if (fold.calls.length > KEPT_CALLS) forgetCall(fold.runs, fold.calls.shift() as OpenCall);
        break;
      }
      case 'tool-result':
        onResult(fold, event, at);
        break;
      case 'usage':
        onUsage(fold, event, at);
        break;
      case 'turn':
        dropStale(fold, before);
        if (event.state === 'started') {
          fold.cutAt = at;
          fold.sawStarted = true;
          startTurn(fold);
        } else {
          settle(fold, at, 'none', false);
          fold.seams += 1;
          fold.open = false;
          fold.request = undefined;
        }
        break;
      case 'compaction':
        if (!fold.open) startTurn(fold);
        break;
      case 'settings':
        break;
    }
  }
}

/**
 * The fold as an answer would see it: carried to its end on a COPY, the original untouched (the next page resumes from it). A
 * live ferret runs to `now`; an ended one stops at its last event. A call still open then is shown as running to that end, and a
 * command beside whose end nobody recorded ends at the last event, flagged.
 *
 * COPY ON WRITE: only what carrying it to the end writes to is copied (the span list and its last span, the totals, the cells,
 * the longest and the closed rows, and the runs only when a call or a command is still open); the rest is shared with the
 * original, so a reader of the copy never changes it. The answer reads the copy and builds its own objects.
 *
 * `newestOnly`: the copy's `spans` holds only the newest span (and what is written after it) instead of all of them, for a reader
 * that keeps the rest as it was (Pack's running lanes). A fold at the span limit is copied whole, as it is cut when a span is added.
 */
export function finishedTime(fold: TimeFold, now: number | undefined, working: boolean, newestOnly = false): TimeFold {
  if (fold.clock === undefined || fold.cursor === undefined) return { ...fold };
  const spans = newestOnly && fold.spans.length < MAX_SPANS ? fold.spans.slice(-1) : [...fold.spans];
  const newest = spans.at(-1);
  if (newest !== undefined) spans[spans.length - 1] = { ...newest };
  const copy: TimeFold = {
    ...fold,
    spans,
    totals: { ...fold.totals },
    breakdown: new Map([...fold.breakdown].map(([key, cell]) => [key, { ...cell }])),
    longest: [...fold.longest],
    closedBeside: [...fold.closedBeside],
    runs: fold.calls.length > 0 || fold.openBeside.size > 0 ? copyRuns(fold.runs) : fold.runs,
  };
  // The original is known to have a clock and a cursor (checked above); the copy's types do not say so.
  const lastEvent = fold.clock;
  const start = fold.cursor;
  const end = now === undefined ? lastEvent : Math.max(lastEvent, now);
  const head = copy.calls[0];
  if (end > start) {
    if (head !== undefined) put(copy, callSpan(head, start, end));
    else if (copy.request !== undefined && working && now !== undefined)
      put(copy, {
        kind: 'model',
        waiting: false,
        from: start,
        to: end,
        id: `m:${String(copy.seams)}`,
        turn: copy.turn,
      });
    // A live ferret that is not working has finished its turn: the time since is spent waiting for you.
    else put(copy, gap(now !== undefined && (!working || !copy.open) ? 'idle' : 'none', start, end, copy.seams));
    copy.cursor = end;
  }
  for (const row of new Set([...copy.openBeside.values()]))
    closeBeside(copy, row.lost === true ? row : { ...row, to: lastEvent });
  for (const call of copy.calls) forgetCall(copy.runs, call);
  copy.openBeside = new Map();
  const last = copy.spans.at(-1);
  if (last !== undefined) consider(copy, last);
  copy.clock = end;
  return copy;
}
