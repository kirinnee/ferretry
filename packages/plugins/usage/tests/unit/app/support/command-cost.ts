/** An invented CommandCost, shaped like the daemon's and adding up the way the contract says it does. */
import {
  COMMAND_GROUPS,
  type CommandCost,
  type CommandGroup,
  type CommandGroupRow,
} from '../../../../contract/index.ts';

export const commandRow = (group: CommandGroup, patch: Partial<CommandGroupRow> = {}): CommandGroupRow => ({
  group,
  runs: 10,
  failed: 0,
  totalMs: 60_000,
  slowestMs: 20_000,
  endUnknown: 0,
  // A different size for every group, so a picture can show a figure in the wrong column.
  outputTokens: { tokens: 3_100 + COMMAND_GROUPS.indexOf(group) * 4_700, estimated: true },
  usdFirst: 1_000_000,
  usdCarried: 2_000_000,
  unpricedRequests: 0,
  ...patch,
});

/** Rows as given (the daemon sorts them dearest first); the rest of the input is what no row explains. */
export const commandCost = (
  rows: readonly CommandGroupRow[],
  patch: Partial<CommandCost> & { readonly other?: number } = {},
): CommandCost => {
  const { other = 4_000_000, ...rest } = patch;
  const priced = rows.reduce((sum, row) => sum + (row.usdFirst ?? 0) + (row.usdCarried ?? 0), 0);
  return { rows, inputUsdMicros: priced + other, otherInputUsdMicros: other, partial: null, ...rest };
};

/** The made-up pack: tests dearest, then builds and git, with a 41-run, 1 h 12 min test group. */
export const SEVEN_KINDS: readonly CommandGroupRow[] = [
  commandRow('test', {
    outputTokens: { tokens: 214_000, estimated: true },
    runs: 41,
    failed: 3,
    totalMs: 72 * 60_000,
    usdFirst: 900_000,
    usdCarried: 2_300_000,
  }),
  commandRow('build', {
    outputTokens: { tokens: 96_000, estimated: true },
    runs: 12,
    totalMs: 9 * 60_000,
    usdFirst: 500_000,
    usdCarried: 1_100_000,
  }),
  commandRow('git', {
    outputTokens: { tokens: 31_400, estimated: true },
    runs: 88,
    totalMs: 3 * 60_000,
    usdFirst: 300_000,
    usdCarried: 900_000,
  }),
  commandRow('read', {
    outputTokens: { tokens: 152_000, estimated: true },
    runs: 120,
    totalMs: 40_000,
    usdFirst: 250_000,
    usdCarried: 700_000,
  }),
  commandRow('search', {
    outputTokens: { tokens: 18_200, estimated: true },
    runs: 60,
    totalMs: 20_000,
    usdFirst: 100_000,
    usdCarried: 500_000,
  }),
  commandRow('typecheck', {
    outputTokens: { tokens: 22_800, estimated: true },
    runs: 9,
    totalMs: 4 * 60_000,
    usdFirst: 100_000,
    usdCarried: 300_000,
  }),
  commandRow('mcp', {
    outputTokens: { tokens: 1_900, estimated: true },
    runs: 4,
    totalMs: 10_000,
    usdFirst: 20_000,
    usdCarried: 60_000,
  }),
];

export const KNOWN_GROUPS = COMMAND_GROUPS;
