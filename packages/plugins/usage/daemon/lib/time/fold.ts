import type { ContextCommandKind, ContextEvent } from '@ferretry/plugin-conversation/contract';
import type { TimeKind } from '../../../contract/index.ts';
import { inheritedEvent } from '../context/call-ownership.ts';
import { boundSpans, isWaitingKind, type Span } from './spans.ts';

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
  /** The handle of the command this call polls, when it is a poll. */
  readonly polls?: string;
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
  failed?: true;
  /** False when nobody recorded its end: `to` is then the last event. */
  endKnown: boolean;
  /** Its end was lost when the ferret moved on (a new turn, a person's message): `to` is the last event before that. */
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
  /** Commands still running in a Codex process, by handle: the call to end when a poll says they ended. */
  running: Record<string, string>;
  /** A model request in flight: when it started and the time of the last record of its reply. */
  request: { start: number; last: number } | undefined;
  openBeside: Record<string, BesideRow>;
  closedBeside: BesideRow[];
  besideTotal: number;
  spans: Span[];
  /** Milliseconds by `kind|waiting`: kept apart from the spans, so folding spans never changes a total. */
  totals: Record<string, number>;
  /** The longest finished waiting spans, longest first. */
  longest: Span[];
}

const KEPT_CALLS = 512;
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
  running: {},
  request: undefined,
  openBeside: {},
  closedBeside: [],
  besideTotal: 0,
  spans: [],
  totals: {},
  longest: [],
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
  if (
    last !== undefined &&
    span.id !== undefined &&
    last.id === span.id &&
    last.kind === span.kind &&
    last.waiting === span.waiting &&
    last.to === span.from
  ) {
    last.to = span.to;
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
  fold.closedBeside.push(row);
  if (fold.closedBeside.length > KEPT_BESIDE * 2) {
    fold.closedBeside.sort((a, b) => b.to - b.from - (a.to - a.from) || a.from - b.from);
    fold.closedBeside.length = KEPT_BESIDE;
  }
}

/**
 * A person, a new turn or a turn's end finds calls still open: nothing will answer them (an interrupt, a crash, a resume).
 * They end at the last event BEFORE it, their end not known, so they never take the time after. A Codex command still running
 * moves beside, where a later poll can still say when it ended.
 */
function dropStale(fold: TimeFold, before: number): void {
  if (fold.calls.length === 0) return;
  settle(fold, before, 'none', false);
  for (const call of fold.calls) {
    const handle = Object.keys(fold.running).find(key => fold.running[key] === call.id);
    if (handle === undefined) continue;
    delete fold.running[handle];
    fold.openBeside[handle] = {
      from: call.start,
      to: before,
      kind: call.kind,
      tool: call.tool,
      ...(call.target === undefined ? {} : { target: call.target }),
      ...(call.command === undefined ? {} : { command: call.command }),
      turn: call.turn,
      offset: call.offset,
      endKnown: false,
      lost: true,
    };
  }
  fold.calls = [];
}

function onResult(fold: TimeFold, event: Extract<ContextEvent, { kind: 'tool-result' }>, at: number): void {
  const call = fold.calls.find(open => open.id === event.callId);
  if (call === undefined) return;
  settle(fold, at, 'none', false);
  const failed = event.isError || event.ended?.failed === true;
  const remove = (done: OpenCall, bad: boolean): void => {
    fold.calls.splice(fold.calls.indexOf(done), 1);
    if (bad) markFailed(fold, done.id);
  };
  if (event.background !== undefined) {
    remove(call, failed);
    if (Object.keys(fold.openBeside).length >= KEPT_BESIDE) {
      const oldest = Object.keys(fold.openBeside)[0] as string;
      closeBeside(fold, { ...(fold.openBeside[oldest] as BesideRow), to: at });
      delete fold.openBeside[oldest];
    }
    fold.openBeside[event.background] = {
      from: call.start,
      to: at,
      kind: call.kind,
      tool: call.tool,
      ...(call.target === undefined ? {} : { target: call.target }),
      ...(call.command === undefined ? {} : { command: call.command }),
      turn: call.turn,
      offset: call.offset,
      endKnown: false,
    };
  } else if (event.running !== undefined) {
    // Still running (Codex): a poll of this handle will say when it ended. A poll that finds it running only ends itself.
    if (call.polls !== undefined) remove(call, false);
    else fold.running[event.running] = call.id;
  } else {
    remove(call, failed);
    if (call.polls !== undefined && event.ended !== undefined) {
      const first = fold.running[call.polls];
      delete fold.running[call.polls];
      const polled = first === undefined ? undefined : fold.calls.find(open => open.id === first);
      if (polled !== undefined) remove(polled, event.ended.failed);
      const beside = fold.openBeside[call.polls];
      if (beside !== undefined) {
        delete fold.openBeside[call.polls];
        const { lost: _lost, ...row } = beside;
        closeBeside(fold, { ...row, to: at, endKnown: true, ...(event.ended.failed ? { failed: true as const } : {}) });
      }
    }
  }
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

/** Folds a page of events into one ferret's time, in the order they were written. */
export function foldTime(fold: TimeFold, events: readonly ContextEvent[]): void {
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
        const row = event.ended === undefined ? undefined : fold.openBeside[event.ended.task];
        if (event.ended?.queued === true) {
          // Queued while the harness was busy: it says when the command ended and nothing about the ferret's own time, and a
          // report of a command already closed (the same end written again) changes nothing.
          if (row === undefined || event.ended === undefined) break;
          delete fold.openBeside[event.ended.task];
          row.to = at;
          row.endKnown = true;
          if (event.ended.failed) row.failed = true;
          closeBeside(fold, row);
        } else if (event.ended !== undefined && row !== undefined) {
          delete fold.openBeside[event.ended.task];
          row.to = at;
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
        fold.calls.push({
          id: event.callId,
          start: at,
          kind: callKind(event.tool, command),
          tool: event.tool,
          ...(event.target === undefined ? {} : { target: event.target }),
          ...(command === undefined ? {} : { command }),
          turn: fold.turn,
          offset: event.offset,
          ...(event.polls === undefined ? {} : { polls: event.polls }),
        });
        if (fold.calls.length > KEPT_CALLS) fold.calls.shift();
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
 * The fold as an answer would see it: a COPY carried to its end, the original untouched (the next page resumes from it). A
 * live ferret runs to `now`; an ended one stops at its last event. A call still open then is shown as running to that end, and a
 * command beside whose end nobody recorded ends at the last event, flagged.
 */
export function finishedTime(fold: TimeFold, now: number | undefined, working: boolean): TimeFold {
  const copy = structuredClone(fold);
  if (copy.clock === undefined || copy.cursor === undefined) return copy;
  const lastEvent = copy.clock;
  const end = now === undefined ? lastEvent : Math.max(lastEvent, now);
  const head = copy.calls[0];
  if (end > copy.cursor) {
    if (head !== undefined) put(copy, callSpan(head, copy.cursor, end));
    else if (copy.request !== undefined && working && now !== undefined)
      put(copy, {
        kind: 'model',
        waiting: false,
        from: copy.cursor,
        to: end,
        id: `m:${String(copy.seams)}`,
        turn: copy.turn,
      });
    // A live ferret that is not working has finished its turn: the time since is spent waiting for you.
    else put(copy, gap(now !== undefined && (!working || !copy.open) ? 'idle' : 'none', copy.cursor, end, copy.seams));
    copy.cursor = end;
  }
  for (const row of Object.values(copy.openBeside))
    closeBeside(copy, row.lost === true ? row : { ...row, to: lastEvent });
  copy.openBeside = {};
  const last = copy.spans.at(-1);
  if (last !== undefined) consider(copy, last);
  copy.clock = end;
  return copy;
}
