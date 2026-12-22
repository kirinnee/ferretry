/**
 * WHAT EACH KIND OF COMMAND COST: runs, time, and the tokens and dollars its OUTPUT cost. In the Context answer (`commands`, one
 * ferret or a pack) and, for a period, in Insights (`GET /v1/usage/insights/commands`).
 *
 * DOLLARS ARE UNTIL THE OUTPUT LEFT THE CONTEXT, not the first time only. An output is paid once as new input (`usdFirst`),
 * then again on every later request that still carries it (`usdCarried`), at that request's own price: the cache-read price,
 * or the full price when the cache had expired. A compaction ends it. The two add up to what the group cost.
 * Every token and dollar here is ESTIMATED (output bytes / 4, scaled down so all sources together never exceed what the
 * request was billed). Runs, failures and times are MEASURED. The text the model wrote to START a command is not in here.
 *
 * Only these fixed words and numbers leave the daemon: never a command, a path or a tool's own name.
 */
import { z } from 'zod';

const Count = z.number().int().nonnegative();

/**
 * A call that only asks a person (a question, a plan to approve) is no command: no run, no time, no row.
 * Fixed words; the app owns the labels. `read` is a file read by a built-in tool or by a command that only prints a file;
 * `other-command` any command without a group; `tool` any other built-in tool (Edit, Write); `mcp` any MCP server's tool.
 */
export const COMMAND_GROUPS = [
  'test',
  'typecheck',
  'lint',
  'build',
  'install',
  'git',
  'search',
  'read',
  'ci',
  'sleep',
  'ferret',
  'other-command',
  'tool',
  'mcp',
] as const;
export type CommandGroup = (typeof COMMAND_GROUPS)[number];

export const CommandGroupRowSchema = z.strictObject({
  group: z.enum(COMMAND_GROUPS),
  /** Commands started. Asking a running command for more output is not another run. */
  runs: Count,
  failed: Count,
  /** Added up over runs. Commands that ran side by side both count, so this can be longer than the clock: never a share of wall time. */
  totalMs: Count,
  slowestMs: Count,
  /** Runs whose end nobody recorded: not in `totalMs`. */
  endUnknown: Count,
  outputTokens: z.strictObject({ tokens: Count, estimated: z.literal(true) }),
  /** `null` when none of it could be priced; `unpricedRequests` > 0 beside a number means "at least". */
  usdFirst: Count.nullable(),
  usdCarried: Count.nullable(),
  unpricedRequests: Count,
  /**
   * Why a dollar figure is null or a floor: the REASON alone ("no price for X in the rate catalog at that time"), never a count,
   * because a pack adds counts up and a sentence cannot. The number is `unpricedRequests`. Absent when every request was priced.
   */
  why: z.string().optional(),
});
export type CommandGroupRow = z.infer<typeof CommandGroupRowSchema>;

export const CommandCostSchema = z.strictObject({
  /** Dearest first (`usdFirst + usdCarried`), then most tokens, then longest. Groups with no runs are left out. USD micros. */
  rows: z.array(CommandGroupRowSchema).readonly(),
  /** All billed input of the same scope: the whole a share is taken of. Output the model wrote is not in it. */
  inputUsdMicros: Count,
  /** Input that no command's output explains (system prompt, messages, files typed in). Rows + this = `inputUsdMicros`. */
  otherInputUsdMicros: Count,
  /** Set when a transcript or a table was cut short, or a request had no price: every figure is then a floor. Says which. */
  partial: z.strictObject({ why: z.string() }).nullable(),
});
export type CommandCost = z.infer<typeof CommandCostSchema>;

/** The same split over every ended session that STARTED on one of the days `from`..`to` (the calendar Insights counts `day` in). */
export const CommandInsightsSchema = z.strictObject({
  v: z.literal(1),
  from: z.string(),
  to: z.string(),
  cost: CommandCostSchema,
  /** `notCounted`: sessions of the period whose commands were never read (older than this figure, or unreadable). Never silent. */
  sessions: z.strictObject({ counted: Count, notCounted: Count }),
});
export type CommandInsights = z.infer<typeof CommandInsightsSchema>;

const PARTIAL_REASONS_SAID = 3;

const added = (left: number | null, right: number | null): number | null =>
  left === null ? right : right === null ? left : left + right;

const both = (left: CommandGroupRow, right: CommandGroupRow): CommandGroupRow => {
  const why = left.why ?? right.why;
  return {
    group: left.group,
    runs: left.runs + right.runs,
    failed: left.failed + right.failed,
    totalMs: left.totalMs + right.totalMs,
    slowestMs: Math.max(left.slowestMs, right.slowestMs),
    endUnknown: left.endUnknown + right.endUnknown,
    outputTokens: { tokens: left.outputTokens.tokens + right.outputTokens.tokens, estimated: true },
    usdFirst: added(left.usdFirst, right.usdFirst),
    usdCarried: added(left.usdCarried, right.usdCarried),
    unpricedRequests: left.unpricedRequests + right.unpricedRequests,
    ...(why === undefined ? {} : { why }),
  };
};

/** What a group's output cost in all, or `null` when none of it could be priced. */
export const commandGroupUsd = (row: Pick<CommandGroupRow, 'usdFirst' | 'usdCarried'>): number | null =>
  added(row.usdFirst, row.usdCarried);

const dearestFirst = (left: CommandGroupRow, right: CommandGroupRow): number =>
  (commandGroupUsd(right) ?? -1) - (commandGroupUsd(left) ?? -1) ||
  right.outputTokens.tokens - left.outputTokens.tokens ||
  right.totalMs - left.totalMs ||
  COMMAND_GROUPS.indexOf(left.group) - COMMAND_GROUPS.indexOf(right.group);

/**
 * THE ONE SUM of command costs: a pack's ferrets, a period's sessions and several machines are all added here, so no reader adds
 * them another way. Rows + `otherInputUsdMicros` stays `inputUsdMicros`, and a floor in any part makes the whole a floor.
 */
export function mergeCommandCosts(costs: readonly CommandCost[]): CommandCost {
  const rows = new Map<CommandGroup, CommandGroupRow>();
  const reasons = new Set<string>();
  let inputUsdMicros = 0;
  let otherInputUsdMicros = 0;
  for (const cost of costs) {
    inputUsdMicros += cost.inputUsdMicros;
    otherInputUsdMicros += cost.otherInputUsdMicros;
    if (cost.partial !== null) reasons.add(cost.partial.why);
    for (const row of cost.rows) {
      const known = rows.get(row.group);
      rows.set(row.group, known === undefined ? row : both(known, row));
    }
  }
  return {
    rows: [...rows.values()].sort(dearestFirst),
    inputUsdMicros,
    otherInputUsdMicros,
    partial: reasons.size === 0 ? null : { why: [...reasons].slice(0, PARTIAL_REASONS_SAID).join(' ') },
  };
}
