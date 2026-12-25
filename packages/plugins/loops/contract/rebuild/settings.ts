/**
 * THE REBUILD LOOP'S SETTINGS: every number of it, once, with its default. The machine's file names what this computer uses, a
 * project's file REPLACES a value, up or down, and a key nobody names is the default here. There is NO money key: a loop has no
 * amount of its own (the limits are on the runtimes), and an amount somebody sets for a project is the money door's to hold.
 */
import { z } from 'zod';

const count = (max: number) => z.number().int().min(1).max(max);
const Command = z.string().trim().min(1).max(2000);

export const REBUILD_LIMITS = { rounds: 50, makers: 4, areas: 6, minutes: 24 * 60, commands: 20 } as const;

/** `auto` is the size and risk rule (`reviewSeats`); a number is a person's. */
const Auto = <T extends z.ZodType>(schema: T) => z.union([z.literal('auto'), schema]);

/** What a file may name. Every key optional, so a project names only what it changes. */
export const RebuildWrittenSchema = z.strictObject({
  /** Which loop a new run gets: the one of today, or this one. */
  engine: z.enum(['today', 'rebuild']).optional(),
  /** Is a loop used: decided per task at its start, or one answer for the whole project. The owner's word on a task wins over all. */
  loop: z.enum(['per-task', 'always', 'never']).optional(),
  /** Failed rounds before the loop stops and asks. */
  rounds: count(REBUILD_LIMITS.rounds).optional(),
  /** Reviewers of different makers for EACH focus area. */
  makers: Auto(count(REBUILD_LIMITS.makers)).optional(),
  /** Into how many reviews the focus areas are dealt: 1 means one review looks at all of them. */
  areas: Auto(count(REBUILD_LIMITS.areas)).optional(),
  /** The failed round from which the checkpointer and the redesign check are asked, then after every further failed one. */
  thinkAfter: count(REBUILD_LIMITS.rounds).optional(),
  /** How often the same builder is sent back for red checks before the round fails. */
  sentBack: z.number().int().min(0).max(10).optional(),
  minutes: z
    .strictObject({
      builder: count(REBUILD_LIMITS.minutes).optional(),
      reviewer: count(REBUILD_LIMITS.minutes).optional(),
      other: count(REBUILD_LIMITS.minutes).optional(),
    })
    .optional(),
  /** Tools that only tidy (a formatter, an import sorter). The PROGRAM runs them; a plan may name its own. */
  quickFix: z.array(Command).max(REBUILD_LIMITS.commands).optional(),
  /** The project's standing checks: what a task with no plan is checked with. */
  checks: z.array(Command).max(REBUILD_LIMITS.commands).optional(),
});
export type RebuildWritten = z.infer<typeof RebuildWrittenSchema>;

export interface RebuildSettings {
  readonly engine: 'today' | 'rebuild';
  readonly loop: 'per-task' | 'always' | 'never';
  readonly rounds: number;
  readonly makers: number | 'auto';
  readonly areas: number | 'auto';
  readonly thinkAfter: number;
  readonly sentBack: number;
  readonly minutes: { readonly builder: number; readonly reviewer: number; readonly other: number };
  readonly quickFix: readonly string[];
  readonly checks: readonly string[];
}

export const DEFAULT_REBUILD: RebuildSettings = {
  engine: 'today',
  loop: 'per-task',
  rounds: 6,
  makers: 'auto',
  areas: 'auto',
  thinkAfter: 3,
  sentBack: 2,
  minutes: { builder: 90, reviewer: 45, other: 15 },
  quickFix: [],
  checks: [],
};

/** The project's value, else the machine's, else the default: key by key, the minutes one by one. */
export const resolveRebuild = (
  machine: RebuildWritten | undefined,
  project: RebuildWritten | undefined,
): RebuildSettings => {
  const pick = <K extends Exclude<keyof RebuildSettings, 'minutes'>>(key: K): RebuildSettings[K] =>
    (project?.[key] ?? machine?.[key] ?? DEFAULT_REBUILD[key]) as RebuildSettings[K];
  const minutes = (key: keyof RebuildSettings['minutes']): number =>
    project?.minutes?.[key] ?? machine?.minutes?.[key] ?? DEFAULT_REBUILD.minutes[key];
  return {
    engine: pick('engine'),
    loop: pick('loop'),
    rounds: pick('rounds'),
    makers: pick('makers'),
    areas: pick('areas'),
    thinkAfter: pick('thinkAfter'),
    sentBack: pick('sentBack'),
    minutes: { builder: minutes('builder'), reviewer: minutes('reviewer'), other: minutes('other') },
    quickFix: pick('quickFix'),
    checks: pick('checks'),
  };
};
