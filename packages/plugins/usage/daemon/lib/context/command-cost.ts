import type { ContextCommandKind, ContextEvent } from '@ferretry/plugin-conversation/contract';
import {
  COMMAND_GROUPS,
  type CommandCost,
  type CommandGroup,
  type CommandGroupRow,
  mergeCommandCosts,
} from '../../../contract/index.ts';
import type { FerretFold, FoldSnapshot, PendingCall } from './fold-state.ts';
import { isFileRead, isShellTool, serverOf } from './tool-kind.ts';

/**
 * WHAT EACH KIND OF COMMAND'S OUTPUT COST ONE FERRET, riding on the Context fold: it reads nothing itself, the fold calls it as
 * each event is folded, and its state is part of the fold (so it is resumable, snapshotted and counted in its memory share).
 *
 * RUNS AND TIME. One run per tool call the ferret made itself; a poll is no run and what it returns is the output of the command
 * it polls. A run's time is call to result, or, for a command left running, call to the first report that it ended.
 *
 * MONEY. A request is billed `input + cacheRead + cacheWrite`; the part that is not a cache read (`U`) paid the writing or the
 * full price, the rest the cache price. The old part of a prompt comes first, so the cache covers it first: the tokens added since
 * the previous request (`N`, every source, scaled exactly as Context scales its sources) pay the uncached price while they fit
 * in `U`, and the old tokens pay whatever the cache did not cover. A group's `usdFirst` is its new tokens at the new price, its
 * `usdCarried` its old tokens at the old price; whatever the groups do not explain is `other`. Fractions are kept while folding
 * and rounded once, in {@link commandCostOf}.
 */

/**
 * Background commands whose end is still awaited, the last that ended (a poll that comes after the end still brings that command's
 * output), and requests whose share is remembered for a repeated record (it follows within a few requests).
 */
const KEPT_OPEN_COMMANDS = 64;
const KEPT_ENDED_COMMANDS = 64;
const KEPT_RECENT_REQUESTS = 16;

const GROUPS = COMMAND_GROUPS.length;
const indexOf = (group: CommandGroup): number => COMMAND_GROUPS.indexOf(group);

/** What one group has added up to. Money is in fractional USD micros until it is answered. */
interface GroupStats {
  runs: number;
  failed: number;
  totalMs: number;
  slowestMs: number;
  endUnknown: number;
  /** Requests that carried some of its output, and how many of them had a price (the rest had none). */
  requests: number;
  priced: number;
  unpriced: number;
  /** Estimated tokens, scaled so every source together stays within what each request was billed. */
  tokens: number;
  usdFirst: number;
  usdCarried: number;
  why?: string;
}

/** One group's part in one request, as `[group, new tokens, old tokens]` (as counted, not scaled): kept small, a few are kept. */
type Share = readonly [number, number, number];

/**
 * What a request was booked at, so booking it again can first take it out exactly: `[billed, cacheRead]` when it had no price,
 * else `[billed, cacheRead, cached, written, fresh]` (its input dollars by what they paid for).
 */
type Booked = readonly number[];

interface RequestShare {
  readonly id: string;
  /** All tokens the context held when it was made, and those added since the request before it (as counted, not scaled). */
  readonly known: number;
  readonly since: number;
  applied: Booked | null;
  readonly shares: Share[];
}

/** A command that ended, by its handle: only so what a later poll returns is still its output. */
type EndedCommand = readonly [handle: string, group: number];

interface OpenCommand {
  readonly handle: string;
  readonly g: number;
  readonly at: number | null;
}

export interface CommandState {
  /** By group; a group nothing ran in is `null` (not kept). */
  groups: (GroupStats | null)[];
  /** Tokens added since the last request, and tokens already in the context, by group; `since` counts every source. */
  fresh: number[];
  old: number[];
  since: number;
  /** Calls made and not yet answered, by group. */
  awaiting: number[];
  open: OpenCommand[];
  ended: EndedCommand[];
  recent: RequestShare[];
  /** A table was full and something was let go: some figure is a floor. */
  overflow: boolean;
}

const emptyGroup = (): GroupStats => ({
  runs: 0,
  failed: 0,
  totalMs: 0,
  slowestMs: 0,
  endUnknown: 0,
  requests: 0,
  priced: 0,
  unpriced: 0,
  tokens: 0,
  usdFirst: 0,
  usdCarried: 0,
});

export const emptyCommands = (): CommandState => ({
  groups: Array.from({ length: GROUPS }, () => null),
  fresh: Array.from({ length: GROUPS }, () => 0),
  old: Array.from({ length: GROUPS }, () => 0),
  since: 0,
  awaiting: Array.from({ length: GROUPS }, () => 0),
  open: [],
  ended: [],
  recent: [],
  overflow: false,
});

/** The stats of a group, made when something first ran in it. */
function statsOf(state: CommandState, g: number): GroupStats {
  const found = state.groups[g];
  if (found !== undefined && found !== null) return found;
  const made = emptyGroup();
  state.groups[g] = made;
  return made;
}

/** A command that ended is remembered a while by its handle. */
function ended(state: CommandState, handle: string, g: number): void {
  state.ended.push([handle, g]);
  if (state.ended.length > KEPT_ENDED_COMMANDS) state.ended.shift();
}

/** The group a tool call belongs to: its command word, `other-command`, `mcp`, `read` for a built-in file read, else `tool`. */
function groupOf(tool: string, command: ContextCommandKind | undefined): CommandGroup {
  if (serverOf(tool) !== null) return 'mcp';
  if (isFileRead(tool)) return 'read';
  return isShellTool(tool) ? (command ?? 'other-command') : 'tool';
}

/** Tokens added to the context by anything (a message, a call's input, a result): the `N` of the next request. */
export const addedTokens = (fold: Pick<FerretFold, 'commands'>, tokens: number): void => {
  fold.commands.since += tokens;
};

/** A compaction empties the context, and with it what every group held. */
export function clearTokens(fold: Pick<FerretFold, 'commands'>): void {
  const state = fold.commands;
  state.fresh.fill(0);
  state.old.fill(0);
  state.since = 0;
}

function endRun(state: CommandState, g: number, start: number | null, end: number | null, failed: boolean): void {
  const group = statsOf(state, g);
  if (failed) group.failed += 1;
  if (start === null || end === null) group.endUnknown += 1;
  else {
    const ms = Math.max(0, end - start);
    group.totalMs += ms;
    group.slowestMs = Math.max(group.slowestMs, ms);
  }
}

type ToolCall = Extract<ContextEvent, { kind: 'tool-call' }>;
type ToolResult = Extract<ContextEvent, { kind: 'tool-result' }>;

/**
 * A call the ferret made itself (`own`): counted as one run, unless it only polls a command. Returns what the pending-call table
 * keeps of it; `stored` says whether that table will hold it (a name an object cannot key is never held, so its end is unknown).
 */
export function callStarted(
  fold: Pick<FerretFold, 'commands'>,
  event: ToolCall,
  own: boolean,
  at: number | undefined,
  stored: boolean,
): Pick<PendingCall, 'group' | 'at' | 'polls'> {
  if (!own) return {};
  if (event.polls !== undefined) return { polls: event.polls };
  const state = fold.commands;
  const g = indexOf(groupOf(event.tool, event.command));
  statsOf(state, g).runs += 1;
  if (stored) state.awaiting[g] = (state.awaiting[g] as number) + 1;
  else statsOf(state, g).endUnknown += 1;
  return { group: g, at: at ?? null };
}

/** A pending call fell out of its full table: it will never be matched, so its end is unknown. */
export function callForgotten(fold: Pick<FerretFold, 'commands'>, call: PendingCall): void {
  if (call.group === undefined) return;
  const state = fold.commands;
  state.awaiting[call.group] = Math.max(0, (state.awaiting[call.group] as number) - 1);
  statsOf(state, call.group).endUnknown += 1;
  state.overflow = true;
}

/**
 * A result arrived: it ends its run, or leaves a command running (Claude's `background`, Codex's `running`), or, for a poll,
 * ends the command it polled. Its output belongs to the group of the command it came from, never to a group of its own.
 */
export function resultSeen(
  fold: Pick<FerretFold, 'commands'>,
  call: PendingCall | undefined,
  event: ToolResult,
  at: number | undefined,
  tokens: number,
): void {
  const state = fold.commands;
  const end = at ?? null;
  let g: number | undefined;
  if (call?.polls !== undefined) {
    const found = state.open.findIndex(open => open.handle === call.polls);
    const target = found < 0 ? undefined : state.open[found];
    // A poll after the end (the usual order of a background run) finds the command among those that ended: its output still
    // belongs to it, and it is neither a second run nor any more time.
    g = target?.g ?? state.ended.find(([handle]) => handle === call.polls)?.[1];
    if (target !== undefined && event.ended !== undefined) {
      state.open.splice(found, 1);
      ended(state, target.handle, target.g);
      endRun(state, target.g, target.at, end, event.ended.failed);
    }
  } else if (call?.group !== undefined) {
    g = call.group;
    state.awaiting[g] = Math.max(0, (state.awaiting[g] as number) - 1);
    const handle = event.background ?? event.running;
    if (handle !== undefined && !event.isError) {
      state.open.push({ handle, g, at: call.at ?? null });
      if (state.open.length > KEPT_OPEN_COMMANDS) {
        const gone = state.open.shift() as OpenCommand;
        statsOf(state, gone.g).endUnknown += 1;
        state.overflow = true;
      }
    } else endRun(state, g, call.at ?? null, end, event.isError || event.ended?.failed === true);
  }
  if (g !== undefined) state.fresh[g] = (state.fresh[g] as number) + tokens;
}

/** A message reports a background command ended: the first report closes its run, a second one finds nothing. */
export function endReported(
  fold: Pick<FerretFold, 'commands'>,
  report: { readonly task: string; readonly failed: boolean },
  at: number | undefined,
): void {
  const state = fold.commands;
  const found = state.open.findIndex(open => open.handle === report.task);
  const target = found < 0 ? undefined : state.open[found];
  if (target === undefined) return;
  state.open.splice(found, 1);
  ended(state, target.handle, target.g);
  endRun(state, target.g, target.at, at ?? null, report.failed);
}

/** What one model request was billed and what its input cost, apart by cache read, write and uncached. */
interface RequestIn {
  readonly id: string | undefined;
  readonly billed: number;
  readonly cacheRead: number;
  readonly parts: { readonly cached: number; readonly written: number; readonly fresh: number } | undefined;
  readonly why: string | undefined;
}

const bookedAt = ({ billed, cacheRead, parts }: RequestIn): Booked =>
  parts === undefined ? [billed, cacheRead] : [billed, cacheRead, parts.cached, parts.written, parts.fresh];

const scaleOf = (known: number, billed: number): number => (known > billed && known > 0 ? billed / known : 1);

/**
 * Books (`sign` 1) or takes out (-1) a request's share at the figures it was billed. The same figures give the same fractions to
 * the last bit, so taking out what was booked leaves exactly what was there.
 */
function book(state: CommandState, share: RequestShare, request: Booked, sign: 1 | -1, why?: string): void {
  const [billed, cacheRead, cached, written, fresh] = request;
  const parts = cached === undefined ? undefined : { cached, written: written ?? 0, fresh: fresh ?? 0 };
  const uncached = (billed as number) - (cacheRead as number);
  const scale = scaleOf(share.known, billed as number);
  const added = share.since * scale;
  let newPrice = 0;
  let oldPrice = 0;
  if (parts !== undefined) {
    const cachePrice = (cacheRead as number) > 0 ? parts.cached / (cacheRead as number) : 0;
    const uncachedPrice = uncached > 0 ? (parts.written + parts.fresh) / uncached : 0;
    if (added <= uncached) {
      // The old part of the prompt is first, so the cache covers it first; the new tokens are all uncached.
      const old = (billed as number) - added;
      newPrice = uncachedPrice;
      oldPrice = old > 0 ? (parts.cached + (uncached - added) * uncachedPrice) / old : 0;
    } else {
      newPrice = (uncached * uncachedPrice + (added - uncached) * cachePrice) / added;
      oldPrice = cachePrice;
    }
  }
  for (const part of share.shares) {
    const [g, n, o] = part;
    const group = statsOf(state, g);
    group.requests += sign;
    group.tokens += sign * n * scale;
    group.usdFirst += sign * n * scale * newPrice;
    group.usdCarried += sign * o * scale * oldPrice;
    if (parts !== undefined) group.priced += sign;
    else {
      group.unpriced += sign;
      if (sign === 1) group.why ??= why ?? 'unknown';
    }
  }
}

/**
 * A model request, seen for the first time: the tokens the groups added become part of what it paid for, then become old. An
 * inherited (`history`) request counts for nothing but still moves what was added into what was already there.
 */
export function requestSeen(fold: FerretFold, request: RequestIn, history: boolean): void {
  const state = fold.commands;
  const { fileReads, toolResults, messages } = fold.buckets;
  const share: RequestShare = {
    id: request.id ?? '',
    known: fileReads + toolResults + messages,
    since: state.since,
    applied: null,
    shares: history
      ? []
      : state.fresh.flatMap((n, g) =>
          n > 0 || (state.old[g] as number) > 0 ? [[g, n, state.old[g] as number] as const] : [],
        ),
  };
  if (!history) {
    book(state, share, bookedAt(request), 1, request.why);
    share.applied = bookedAt(request);
  }
  for (let g = 0; g < GROUPS; g += 1) {
    state.old[g] = (state.old[g] as number) + (state.fresh[g] as number);
    state.fresh[g] = 0;
  }
  state.since = 0;
  if (!history && request.id !== undefined) {
    state.recent.push(share);
    if (state.recent.length > KEPT_RECENT_REQUESTS) state.recent.shift();
  }
}

/** The same request reported again: its earlier share is replaced at the new figures. A share no longer remembered stays. */
export function requestAgain(fold: Pick<FerretFold, 'commands'>, request: RequestIn): void {
  const state = fold.commands;
  const share = state.recent.find(row => row.id === request.id);
  if (share === undefined) return;
  if (share.applied !== null) book(state, share, share.applied, -1);
  book(state, share, bookedAt(request), 1, request.why);
  share.applied = bookedAt(request);
}

/** The same request reported again with figures that cannot be trusted: it counts for nothing from here on. */
export function requestDoubted(fold: Pick<FerretFold, 'commands'>, id: string | undefined): void {
  const state = fold.commands;
  const share = state.recent.find(row => row.id === id);
  if (share === undefined || share.applied === null) return;
  book(state, share, share.applied, -1);
  share.applied = null;
}

/** What an answer needs of the state, and nothing it could be changed through. Commands still running have no known end. */
export interface CommandSummary {
  readonly groups: readonly (GroupStats | null)[];
  readonly overflow: boolean;
}

export function summarizeCommands(state: CommandState): CommandSummary {
  return {
    groups: state.groups.map((kept, g) =>
      kept === null
        ? null
        : {
            ...kept,
            endUnknown:
              kept.endUnknown + (state.awaiting[g] as number) + state.open.filter(open => open.g === g).length,
          },
    ),
    overflow: state.overflow,
  };
}

/** Whole numbers that add to exactly `total`, each as near its exact value as possible (the largest remainders round up). */
function apportion(exact: readonly number[], total: number): number[] {
  const sum = exact.reduce((all, value) => all + value, 0);
  const scaled = sum > total && sum > 0 ? exact.map(value => (value * total) / sum) : exact;
  // Never above the value, so the floors cannot pass the total: what is short is the largest remainders' to give.
  const floors = scaled.map(value => Math.max(0, Math.floor(value)));
  let left = total - floors.reduce((all, value) => all + value, 0);
  const order = scaled
    .map((value, index) => ({ index, rest: value - (floors[index] as number) }))
    .sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (let at = 0; left > 0 && order.length > 0; left -= 1, at += 1) {
    const { index } = order[at % order.length] as { index: number };
    floors[index] = (floors[index] as number) + 1;
  }
  return floors;
}

const clean = (value: number): number => (value > 1e-9 ? value : 0);

/**
 * What each kind of command's output cost one ferret, from its folded snapshot. `inputUsdMicros` is the input part of the cost
 * Context shows (cached + rebuilt + fresh), and the rows plus `otherInputUsdMicros` add up to it exactly.
 */
export function commandCostOf(
  fold: Pick<FoldSnapshot, 'totals' | 'commands' | 'incompleteUsage' | 'launchesWhy'>,
): CommandCost {
  const { parts } = fold.totals;
  const inputUsdMicros = parts.cached + parts.rebuilt + parts.fresh;
  const groups = fold.commands.groups.flatMap((group, g) => (group !== null && group.runs > 0 ? [{ group, g }] : []));
  const exact = groups.flatMap(({ group }) => {
    const unpricedOnly = group.unpriced > 0 && group.priced === 0;
    return unpricedOnly ? [] : [clean(group.usdFirst), clean(group.usdCarried)];
  });
  const explained = exact.reduce((all, value) => all + value, 0);
  const rounded = apportion([...exact, Math.max(0, inputUsdMicros - explained)], inputUsdMicros);
  let next = 0;
  const rows: CommandGroupRow[] = groups.map(({ group, g }) => {
    const unpricedOnly = group.unpriced > 0 && group.priced === 0;
    const first = unpricedOnly ? null : (rounded[next++] as number);
    const carried = unpricedOnly ? null : (rounded[next++] as number);
    return {
      group: COMMAND_GROUPS[g] as CommandGroup,
      runs: group.runs,
      failed: group.failed,
      totalMs: group.totalMs,
      slowestMs: group.slowestMs,
      endUnknown: group.endUnknown,
      outputTokens: { tokens: Math.max(0, Math.floor(group.tokens + 1e-9)), estimated: true },
      usdFirst: first,
      usdCarried: carried,
      unpricedRequests: group.unpriced,
      ...(group.unpriced === 0
        ? {}
        : {
            why: `${String(group.unpriced)} of ${String(group.requests)} requests have no price: ${group.why ?? 'unknown'}`,
          }),
    };
  });
  const why = [
    ...(fold.commands.overflow
      ? ['A table of running commands was full, so some commands were not followed to their end.']
      : []),
    ...(rows.some(row => row.unpricedRequests > 0) ? ['Some requests have no price, so dollars are a floor.'] : []),
    ...(fold.incompleteUsage ? ['Some requests have incomplete usage records, so figures are a floor.'] : []),
    ...(fold.launchesWhy === undefined ? [] : [fold.launchesWhy]),
  ];
  return mergeCommandCosts([
    {
      rows,
      inputUsdMicros,
      otherInputUsdMicros: rounded[rounded.length - 1] as number,
      partial: why.length === 0 ? null : { why: why.join(' ') },
    },
  ]);
}
