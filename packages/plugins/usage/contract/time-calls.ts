/**
 * `GET /v1/ferrets/:ferretId/time/calls`: which single calls and which tools of ONE ferret were slow or heavy.
 *
 * A CALL is one run (the same run rule as Command cost: a command left running, and every handle it holds, is ONE run; asking it
 * for more output is no run; a call that only asks a person is none). Its time is call to result, or, for a command left
 * running, call to the first report that it ended. A run whose end nobody recorded has no time and is only counted (`endUnknown`).
 *
 * CPU AND MEMORY come from the call meter (`TerminalsApi.callMeter`) and mean AT LEAST (docs/call-meter.md). A call with no
 * reading says why in `why`; a missing number is `null`, never 0. No tokens and no dollars here: Context's tool table has them.
 *
 * NUMBERS AND FIXED WORDS ONLY, and the tool's name as Time's spans already carry it. NEVER a command line, a path or an argument.
 */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import { InstantSchema } from './common.ts';
import { COMMAND_GROUPS } from './command-cost.ts';

const Count = z.number().int().nonnegative();
const Ms = z.number().int().nonnegative();

/** The most calls and tools one answer lists. */
export const TIME_CALLS_LIMITS = { calls: 50, tools: 60, heaviest: 50 } as const;

/** The call meter's word for one call (`how`) and the reason for no number (`why`), exactly as its port says them. */
export const CallReadingSchema = z.strictObject({
  how: z.enum(['seen', 'shared', 'none']),
  /** AT LEAST this much CPU, in ms; null when there is no reading. */
  cpuMs: Count.nullable(),
  /** AT LEAST this much resident memory: the largest SINGLE process of the command, seen at one look; null when there is no reading. */
  peakBytes: Count.nullable(),
  /** `together` ran side by side, `other` other work ran beside it, `running` went on after its call, `short` too short to measure; null: not measured. */
  why: z.enum(['together', 'other', 'running', 'short']).nullable(),
});
export type CallReading = z.infer<typeof CallReadingSchema>;

export const CallRowSchema = z.strictObject({
  /** The tool's name as the transcript spells it (an MCP tool is `mcp__server__tool`). */
  tool: z.string().max(96),
  group: z.enum(COMMAND_GROUPS),
  /** Offsets from `startedAt`, like Time's spans: the page zooms the timeline to [`from`, `to`]. */
  from: Ms,
  to: Ms,
  ms: Ms,
  failed: z.boolean(),
  /** Where its record sits in the transcript (Time's span `offset`): opens the place in the chat. */
  offset: Count,
  /** null: no reading exists (no meter, a tool the meter does not follow, or the call began before it followed the ferret). */
  reading: CallReadingSchema.nullable(),
});
export type CallRow = z.infer<typeof CallRowSchema>;

export const ToolRowSchema = z.strictObject({
  tool: z.string().max(96),
  /** A tool that runs shell commands: the only kind that can have CPU and memory. */
  shell: z.boolean(),
  /** Runs started, those that failed, and those whose end nobody recorded (not in the times). */
  calls: Count,
  failed: Count,
  endUnknown: Count,
  /** Added up over the runs with a known end. */
  totalMs: Ms,
  /** The typical (median) time and the slowest. The median comes from fixed buckets 1.2 times apart: its error is under 10%. null: no run had a known end. */
  medianMs: Ms.nullable(),
  slowestMs: Ms.nullable(),
  /** Added up over this tool's runs among the ferret's 1,000 longest shell runs that have a reading (at least); the peak is the largest of them. null: none has one. */
  cpuMs: Count.nullable(),
  peakBytes: Count.nullable(),
  /** How many runs the two numbers above are over. */
  read: Count,
  /** Timed runs of a shell tool that were not among the 1,000 longest the numbers are read over (they stay "at least"); 0 for any other tool. */
  runsLeftOut: Count,
});
export type ToolRow = z.infer<typeof ToolRowSchema>;

export const TimeCallsSchema = z.strictObject({
  v: z.literal(1),
  ferret: FerretIdSchema,
  computedAt: InstantSchema,
  /** `read`: every byte was read. `partial` and `unreadable` say why in `note`. */
  status: z.enum(['read', 'partial', 'unreadable']),
  note: z.string().optional(),
  startedAt: InstantSchema.nullable(),
  /** The ferret is still running: the page reads again every few seconds; a stopped one, rarely. */
  live: z.boolean(),
  /** The slowest runs, slowest first, at most {@link TIME_CALLS_LIMITS}.calls. A run that only waited (a sleep, watching CI, waiting for a ferret) is in none of this: those are in Time's own timeline. */
  slowest: z.array(CallRowSchema).max(TIME_CALLS_LIMITS.calls).readonly(),
  /**
   * The heaviest of the ferret's 1,000 longest shell runs that the meter put numbers on: the top 25 by CPU and the top 25 by
   * memory, without doubles, most CPU first. Only runs with a reading, so every row has one.
   */
  heaviest: z.array(CallRowSchema).max(TIME_CALLS_LIMITS.heaviest).readonly(),
  /** By tool, most time first, at most {@link TIME_CALLS_LIMITS}.tools; `toolsTotal` counts all the ferret used. */
  tools: z.array(ToolRowSchema).max(TIME_CALLS_LIMITS.tools).readonly(),
  toolsTotal: Count,
  callsTotal: Count,
  /** Runs that only waited (CI, a sleep, another ferret): in no list, only counted, so a ferret that did nothing else can be told so. */
  waited: Count,
  /**
   * `on`: the meter answered. `off`: it did not, and `why` says so in a sentence (this computer has none, the meter is not
   * running, or its answer failed): every reading is then null.
   */
  meter: z.strictObject({ state: z.enum(['on', 'off']), why: z.string().optional() }),
});
export type TimeCalls = z.infer<typeof TimeCallsSchema>;
