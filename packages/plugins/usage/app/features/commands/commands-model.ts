/**
 * WHAT EACH KIND OF COMMAND COST, in words and in rows: pure and total. The Context page (one ferret or a pack) and Insights (a
 * period, several machines) both hand a `CommandCost` here and draw what comes back, so the two never say it two ways.
 *
 * Dollars are the cost of a command's OUTPUT as input: once when it first arrived, again on every later request that still
 * carried it. All of it is estimated (`~`); runs, failures and times are measured. A kind that could not be priced is "unpriced",
 * never $0, and a figure with an unpriced request or a cut transcript behind it is "at least".
 */
import { type CommandCost, type CommandGroup, type CommandGroupRow, commandGroupUsd } from '../../../contract/index.ts';
import { durationText, tokensText, usdText } from '../context/format.ts';

/** The words for each group; the contract carries only the fixed ids. */
export const GROUP_LABELS: Readonly<Record<CommandGroup, string>> = {
  test: 'Tests',
  typecheck: 'Type checks',
  lint: 'Lint and format',
  build: 'Builds',
  install: 'Installs',
  git: 'Git',
  search: 'Searching',
  read: 'Reading files',
  ci: 'Waiting for CI',
  sleep: 'Waiting in a sleep',
  ferret: 'Waiting for another ferret',
  'other-command': 'Other commands',
  tool: 'Other tools',
  mcp: 'MCP tools',
};

/** Labels that read as one thing: "Git costs", "Tests cost". */
const SINGULAR: ReadonlySet<CommandGroup> = new Set(['lint', 'git', 'search', 'ci', 'sleep', 'ferret']);

/** The most slices a ring carries before the rest are one. */
const RING_KINDS = 5;

/** How many decimals a dollar column prints: 3 when any figure in it is under a cent, so one column reads at one precision. */
export type Places = 2 | 3;

/**
 * Dollars in a table column. A real amount under a tenth of a cent is "<$0.001", never "$0.00"; an exact zero is "$0".
 */
export function usdColumnText(micros: number, places: Places): string {
  if (micros === 0) return '$0';
  if (places === 3) return micros < 1_000 ? '<$0.001' : `$${(micros / 1_000_000).toFixed(3)}`;
  return usdText(micros);
}

const placesOf = (micros: readonly number[]): Places => (micros.some(value => value > 0 && value < 10_000) ? 3 : 2);

export const estimatedUsd = (micros: number): string => `~${usdText(micros)}`;

const runsText = (runs: number): string => `${String(runs)} ${runs === 1 ? 'run' : 'runs'}`;

/** A dollar figure that may be unknown (`micros: null`, unpriced) or a floor (`atLeast`). */
export interface Money {
  readonly micros: number | null;
  readonly atLeast: boolean;
}

export interface CommandLine {
  readonly group: CommandGroup;
  readonly label: string;
  readonly runs: number;
  readonly failed: number;
  readonly totalMs: number;
  readonly endUnknown: number;
  readonly outputTokens: number;
  readonly first: Money;
  readonly carried: Money;
  readonly cost: Money;
  /** Why a figure is unpriced or a floor, with how many requests it is about: the line under the cost. */
  readonly reason: string | undefined;
  /** `3 failed`; a search that found nothing also exits with an error, so it says so. */
  readonly failedWords: string | undefined;
}

export interface CommandSheet {
  readonly lines: readonly CommandLine[];
  /** The billed input is a floor too: a request had no price, or a figure was cut short. */
  readonly inputAtLeast: boolean;
  /** Decimals of each dollar column. */
  readonly places: { readonly first: Places; readonly carried: Places; readonly cost: Places };
  /** Nothing of the input could be priced: the total is unknown, never $0.00. */
  readonly inputUnpriced: boolean;
  /** The input no command explains. */
  readonly elseMicros: number;
  readonly inputMicros: number;
  /** The sentence for a cut or unpriced whole, or `null`. */
  readonly partial: string | null;
}

const reasonOf = (row: CommandGroupRow): string | undefined => {
  if (row.why === undefined) return undefined;
  const n = row.unpricedRequests;
  return n > 0 ? `${String(n)} ${n === 1 ? 'request' : 'requests'} unpriced: ${row.why}` : row.why;
};

/** rg and grep exit with an error when they find nothing, so a failed search is not necessarily a failure. */
const failedWordsOf = (row: CommandGroupRow): string | undefined =>
  row.failed === 0
    ? undefined
    : `${String(row.failed)} ${row.group === 'search' ? 'found nothing or failed' : 'failed'}`;

const money = (micros: number | null, atLeast: boolean): Money => ({ micros, atLeast: micros !== null && atLeast });

/** The rows as the page lists them: the contract's own order (dearest first), each with its floors named. */
export function commandSheet(cost: CommandCost): CommandSheet {
  const cut = cost.partial !== null;
  const known = (pick: (row: CommandGroupRow) => number | null, ...more: number[]): number[] => [
    ...cost.rows.flatMap(row => pick(row) ?? []),
    ...more,
  ];
  return {
    places: {
      first: placesOf(known(row => row.usdFirst)),
      carried: placesOf(known(row => row.usdCarried)),
      cost: placesOf(known(commandGroupUsd, cost.otherInputUsdMicros, cost.inputUsdMicros)),
    },
    // Rows without a price come last, on every page: the one place that orders the rows.
    lines: [
      ...cost.rows.filter(row => commandGroupUsd(row) !== null),
      ...cost.rows.filter(row => commandGroupUsd(row) === null),
    ].map(row => {
      const floor = cut || row.unpricedRequests > 0;
      return {
        group: row.group,
        label: GROUP_LABELS[row.group],
        runs: row.runs,
        failed: row.failed,
        totalMs: row.totalMs,
        endUnknown: row.endUnknown,
        outputTokens: row.outputTokens.tokens,
        first: money(row.usdFirst, floor),
        carried: money(row.usdCarried, floor),
        cost: money(commandGroupUsd(row), floor),
        reason: reasonOf(row),
        failedWords: failedWordsOf(row),
      };
    }),
    inputAtLeast: inputIsFloor(cost),
    inputUnpriced: inputIsFloor(cost) && cost.inputUsdMicros === 0,
    elseMicros: cost.otherInputUsdMicros,
    inputMicros: cost.inputUsdMicros,
    partial: cost.partial?.why ?? null,
  };
}

/** Billed input is measured; but a request that had no price leaves it short, so then it is "at least". */
const inputIsFloor = (cost: CommandCost): boolean =>
  cost.partial !== null || cost.rows.some(row => row.unpricedRequests > 0 || commandGroupUsd(row) === null);

const isFloor = (cost: CommandCost, row: CommandGroupRow): boolean => cost.partial !== null || row.unpricedRequests > 0;

const listed = (labels: readonly string[]): string =>
  labels.length < 2 ? (labels[0] ?? '') : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1] ?? ''}`;

/** `over 41 runs and 1 h 12 min`; says so when the end of a run was not recorded. */
function overText(row: CommandGroupRow): string {
  if (row.totalMs === 0 && row.endUnknown > 0)
    return `over ${runsText(row.runs)} (no end recorded for ${String(row.endUnknown)})`;
  return `over ${runsText(row.runs)} and ${row.endUnknown > 0 ? 'at least ' : ''}${durationText(row.totalMs)}`;
}

/**
 * THE ANSWER, one sentence: which kind cost the most, of how much input, over how many runs and how long. A tie names every
 * kind that shares the top; a floor says "at least"; when nothing is priced it names what took the longest instead.
 */
export function commandSentence(cost: CommandCost): string {
  const rows = cost.rows;
  const priced = rows.flatMap(row => {
    const usd = commandGroupUsd(row);
    return usd === null ? [] : [{ row, usd }];
  });
  const top = Math.max(0, ...priced.map(entry => entry.usd));
  if (top > 0) {
    const leaders = priced.filter(entry => entry.usd === top);
    // A row with no price, or only some of one, may really be the dearest: "the most" is then claimed of what could be priced.
    // (A leader's own floor is already said by its "at least".)
    const unpricedElsewhere = rows.some(
      row => !leaders.some(entry => entry.row === row) && (commandGroupUsd(row) === null || row.unpricedRequests > 0),
    );
    // A cut answer may be missing a whole row (what was not read was not priced either), and an unpriced row may be the
    // dearest: one wording that is true for both.
    const lead = cost.partial !== null || unpricedElsewhere ? 'Of what could be priced, ' : '';
    const first = leaders[0]!;
    const amount = `${isFloor(cost, first.row) ? 'at least ' : ''}${estimatedUsd(top)}`;
    // The input total is only said when it is exact; a floor is left to the table's "at least" row.
    const input = cost.inputUsdMicros > 0 && !inputIsFloor(cost) ? ` of ${usdText(cost.inputUsdMicros)} input` : '';
    if (leaders.length > 1)
      return `${lead}${listed(leaders.map(entry => GROUP_LABELS[entry.row.group]))} tie for the most: ${amount} each${input}.`;
    const verb = SINGULAR.has(first.row.group) ? 'costs' : 'cost';
    return `${lead}${GROUP_LABELS[first.row.group]} ${verb} the most: ${amount}${input}, ${overText(first.row)}.`;
  }
  const longest = rows.reduce<CommandGroupRow | undefined>(
    (best, row) => (best === undefined || row.totalMs > best.totalMs ? row : best),
    undefined,
  );
  if (longest === undefined) return 'No command was run in the transcripts read.';
  const took =
    longest.totalMs === 0 && longest.endUnknown > 0
      ? 'no end was recorded'
      : `${longest.endUnknown > 0 ? 'at least ' : ''}${durationText(longest.totalMs)}`;
  const incomplete = rows.some(row => commandGroupUsd(row) === null || row.unpricedRequests > 0);
  // "Billed yet" is only true when nothing is unpriced; a row of zero beside an unpriced one proves nothing.
  const unbilled =
    priced.length === 0
      ? 'Nothing could be priced.'
      : incomplete
        ? 'Of what could be priced, nothing has been billed yet.'
        : 'No command output has been billed yet.';
  return `${unbilled} ${GROUP_LABELS[longest.group]} took the longest: ${took} over ${runsText(longest.runs)}.`;
}

export interface CommandSlice {
  readonly key: string;
  readonly label: string;
  readonly value: number;
  readonly text: string;
  readonly tone: string;
}

export type CommandChart =
  | { readonly kind: 'donut'; readonly slices: readonly CommandSlice[]; readonly centre: number }
  | { readonly kind: 'bars'; readonly why: string };

const NEUTRAL_REST = 'var(--fg-soft)';
const NEUTRAL_ELSE = 'var(--border-strong)';

/**
 * A ring only for parts of one whole that add up: the 5 dearest kinds, the rest as one, and what no command explains. A kind
 * with no price, a floor or a cut figure means the parts are not a whole, so the answer is bars, with the reason in words.
 */
export function commandChart(cost: CommandCost, tone: (index: number) => string = () => ''): CommandChart {
  const unpriced = cost.rows.filter(row => commandGroupUsd(row) === null);
  const floors = cost.rows.filter(row => row.unpricedRequests > 0);
  if (cost.partial !== null)
    return {
      kind: 'bars',
      why: 'Bars, not a ring: every figure is a floor, so the parts do not add up to a whole.',
    };
  if (unpriced.length > 0 || floors.length > 0) {
    const named = listed(
      [...unpriced, ...floors.filter(row => !unpriced.includes(row))].map(row => GROUP_LABELS[row.group]),
    );
    return {
      kind: 'bars',
      why: `Bars, not a ring: ${named} could not be fully priced, so the parts do not add up to the input.`,
    };
  }
  if (cost.inputUsdMicros <= 0)
    return { kind: 'bars', why: 'Bars, not a ring: no input was priced, so there is no whole.' };
  const dearest = cost.rows.slice(0, RING_KINDS);
  const rest = cost.rows.slice(RING_KINDS);
  const slices: CommandSlice[] = dearest.map((row, index) => {
    const value = commandGroupUsd(row) ?? 0;
    return { key: row.group, label: GROUP_LABELS[row.group], value, text: estimatedUsd(value), tone: tone(index) };
  });
  if (rest.length > 0) {
    const value = rest.reduce((sum, row) => sum + (commandGroupUsd(row) ?? 0), 0);
    slices.push({
      key: 'rest',
      label: `Other kinds (${String(rest.length)})`,
      value,
      text: estimatedUsd(value),
      tone: NEUTRAL_REST,
    });
  }
  slices.push({
    key: 'everything-else',
    label: 'Everything else',
    value: cost.otherInputUsdMicros,
    text: estimatedUsd(cost.otherInputUsdMicros),
    tone: NEUTRAL_ELSE,
  });
  return { kind: 'donut', slices, centre: cost.inputUsdMicros };
}

/** `~12.4k` for an output size. */
export const outputText = (tokens: number): string => `~${tokensText(tokens)}`;
