/**
 * THE FERRET-TAIL RIG ROWS (H1–H20): what each row asks, its target (G, from the build plan), and how a BEFORE cell is read.
 *
 * A row is one of four kinds, and the table says which, so no cell is ever silently blank:
 *   - `measured`: a number (M) from the base, run by run, median and worst;
 *   - `impossible`: the base cannot produce the thing at all today, said as a sentence;
 *   - `tail-only`: the thing does not exist until the tail does, so BEFORE has nothing to measure; AFTER fills it;
 *   - `blocked`: could be measured, but this rig cannot reach it yet; the sentence says why (a "failed (reason)" cell).
 * Pure: the cells come from `ProfileResults` (`../results.ts`) and nothing here touches a clock, a socket or a browser.
 */
import { type Cell, type ProfileResults, formatCell, median } from '../results.ts';

type RowKind = 'measured' | 'impossible' | 'tail-only' | 'blocked';

export interface Row {
  readonly id: string;
  readonly what: string;
  /** The target (G) the tail PRs are held to: clean / A / B where the plan gives three. */
  readonly target: string;
  readonly kind: RowKind;
  /** `measured` rows: the cell for one profile. Others: the sentence every profile gets. */
  readonly read: (profile: ProfileResults) => string;
}

const TAIL_ONLY = 'not measurable before the tail exists (tail-only row; AFTER fills it)';
const say = (text: string) => (): string => text;
/** The numbers of one cell, for arithmetic across two cells. */
const numbers = (cell: Cell | undefined): readonly number[] =>
  (cell?.values ?? []).filter((value): value is number => typeof value === 'number');

/** A rate cell (values are ms per second), to one decimal: `formatCell` rounds to whole numbers, which hides a 2 ms/s target. */
export const rateCell = (cell: Cell | undefined): string => {
  const seen = numbers(cell);
  if (seen.length === 0) return `failed (${cell?.failures[0] ?? 'no run'})`;
  return `${median(seen).toFixed(1)} ms/s median / ${Math.max(...seen).toFixed(1)} ms/s worst (${seen.length} runs)`;
};
const one = (key: string) => (profile: ProfileResults) => formatCell(profile[key]);

/** Median of `top` ÷ median of `bottom`, or the reason a ratio cannot be made. */
export const ratioCell = (top: Cell | undefined, bottom: Cell | undefined, unit: string): string => {
  const above = numbers(top);
  const below = numbers(bottom);
  if (above.length === 0 || below.length === 0) {
    const why = [...(top?.failures ?? []), ...(bottom?.failures ?? [])][0];
    return `failed (${why ?? 'no run produced both numbers'})`;
  }
  const ratio = median(above) / Math.max(1, median(below));
  return `${ratio.toFixed(1)}× ${unit} (median of ${above.length} runs)`;
};

/** `a / b`, each read as its own cell, joined: two facts of one row. */
const both =
  (first: (profile: ProfileResults) => string, second: (profile: ProfileResults) => string) =>
  (profile: ProfileResults): string =>
    `${first(profile)}; ${second(profile)}`;

export const ROWS: readonly Row[] = [
  { id: 'H1', what: 'tap → bubble', target: '< 50 ms everywhere', kind: 'measured', read: one('sendShown') },
  {
    id: 'H2',
    what: 'tap → "on the machine" (the receipt says Delivered)',
    target: '< 0.1 s / < 1.5 s / < 4 s',
    kind: 'measured',
    read: one('sendDelivered'),
  },
  {
    id: 'H3',
    what: 'tap → proven in transcript (the harness wrote the line)',
    target: '< 1 s / < 3 s / < 6 s',
    kind: 'measured',
    read: one('ftProven'),
  },
  {
    id: 'H4',
    what: 'first reply token → phone (protocol ferrets)',
    target: '< 0.3 s / < 1.2 s / < 3 s',
    kind: 'impossible',
    read: say(
      'impossible today: no harness streams tokens to the daemon; a reply reaches the phone as a finished record',
    ),
  },
  {
    id: 'H5',
    what: 'finished Record → phone (typed ferrets, the one the base serves)',
    target: '< 1.3 s / < 2.5 s / < 4 s',
    kind: 'measured',
    read: one('reply200'),
  },
  {
    id: 'H6',
    what: 'bytes daemon → phone, a 60 s reply at 40 tok/s (modelled: one 160 B record a second)',
    target: '≤ 1.3 × text + framing',
    kind: 'measured',
    read: profile => ratioCell(profile.ftStreamDown, profile.ftStreamText, 'the text'),
  },
  {
    id: 'H7',
    what: '30 s blackout mid-reply → caught up; resent ÷ missed',
    target: '< 1 s / < 4 s / < 10 s; ≤ 1.2',
    kind: 'measured',
    read: both(one('resumeShown'), profile => `resent ÷ missed: ${formatCell(profile.resumeRatio)}`),
  },
  {
    id: 'H8',
    what: 'page frozen 30 s with its sockets gone (as iOS suspends it) → caught up; resent ÷ missed',
    target: 'as H7',
    kind: 'measured',
    read: both(one('ftFreezeShown'), profile =>
      ratioCell(profile.ftFreezeDown, profile.ftFreezeMissed, 'the missed bytes'),
    ),
  },
  {
    id: 'H9',
    what: 'cold open → readable ferret status (the agenda here; the fleet rows are not a sync object yet)',
    target: '< 1.5 s / < 15 s / < 40 s',
    kind: 'measured',
    read: one('openCurrent'),
  },
  {
    id: 'H10',
    what: "sessions per cold open (and per reconnect: dialled from the signal's return until 3 s after the first new record shows)",
    target: '2 / 1',
    kind: 'measured',
    read: both(one('sessionsAtOpen'), profile => `per reconnect: ${formatCell(profile.ftReconnectSessions)}`),
  },
  {
    id: 'H11',
    what: 'daemon restart mid-Turn: Records lost / Sends duplicated / child alive',
    target: '0 / 0 / yes',
    kind: 'blocked',
    read: say(
      'failed (the sandbox daemon runs inside the rig process and cannot be restarted in place; a compiled-fyd restart needs a built binary and the ACP fake wired as a ferret, which the base cannot launch)',
    ),
  },
  {
    id: 'H12',
    what: '200 Sends, faults injected at random points: duplicates / lost / unconfirmed',
    target: '0 duplicates; 0 lost (doubt = unconfirmed)',
    kind: 'measured',
    read: profile => formatCell(profile.ftSends),
  },
  {
    id: 'H13',
    what: 'CPU: daemon main ms/s per streaming ferret (this process: daemon + rig + shapers + the browser driver, idle taken off, so an upper bound); Tail host ms/s; phone ms/s',
    target: '< 2 ms/s main; < 10 ms/s Tail host; < 30 ms/s phone',
    kind: 'measured',
    read: profile =>
      `main ${rateCell(profile.ftCpuMain)}; Tail host: n/a (no Tail host); phone ${rateCell(profile.ftCpuPhone)}`,
  },
  {
    id: 'H14',
    what: 'live lane on vs off, H4/H5 p95 on B',
    target: '≥ 30 % cut, or the lane is not built',
    kind: 'tail-only',
    read: say(TAIL_ONLY),
  },
  {
    id: 'H15',
    what: 'Tail host killed with 40 ferrets: time to every ferret-tail serving',
    target: '< 1 s',
    kind: 'tail-only',
    read: say(TAIL_ONLY),
  },
  {
    id: 'H16',
    what: 'Tail log: read of 50 records at version 1 of a 256 MiB log',
    target: 'one indexed query, < 1 ms, rows ≤ 50',
    kind: 'tail-only',
    read: say(TAIL_ONLY),
  },
  {
    id: 'H17',
    what: 'host link dropped 30 s mid-reply → tail caught up; records lost / duplicated',
    target: '0 / 0; < 2 s on clean',
    kind: 'tail-only',
    read: say(TAIL_ONLY),
  },
  {
    id: 'H18',
    what: 'link down: a send made while down',
    target: 'held as `prepared`, never `handed`; sent once on return',
    kind: 'tail-only',
    read: say(TAIL_ONLY),
  },
  {
    id: 'H19',
    what: "a daemon request while the daemon main thread is held 2 s: p95 vs idle (no MCP tool is called: the daemon's own request path stands in)",
    target: 'unchanged vs idle (< +50 ms)',
    kind: 'measured',
    read: profile => `idle ${formatCell(profile.ftHeldIdle)}; held ${formatCell(profile.ftHeldBusy)}`,
  },
  {
    id: 'H20',
    what: 'remote ferret: tap → proven in transcript, over profile A',
    target: '< 4 s',
    kind: 'tail-only',
    read: say('not measurable before the tail exists (a ferret on another server does not exist yet)'),
  },
];
