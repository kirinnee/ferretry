/**
 * THE CHECKPOINT (E10): on a head commit, run the spec's `Built check` commands and keep what they said. It is what the judge's
 * `checks` and `goals` are made of for commands, so it is written down (in the round's `checkpoint` column) and never re-run for
 * the same head: a restart reads it back.
 *
 * WHICH COMMIT THE COMMANDS SEE. They run in a DETACHED WORKTREE AT THE EXACT HEAD SHA (`RoundCommands.open`), never in the lead's
 * working folder, so a branch switch or a push while they run cannot change what a result is about. Each result stores the sha it
 * ran on, and the judge counts only results whose sha is the round's current head.
 *
 * WHO RUNS THE COMMANDS. A command is text a ferret wrote into a spec. It runs ONLY when the spec carries an approval, and then
 * as the LEAD (`RoundCommands`: the lead's limits slice, a sealed environment with no secret, killed at a timeout), never with the
 * daemon's own reach: the same rule the watch probes keep. A task whose spec is not approved is refused before this is called.
 * Before EVERY command the runner's guard is asked (`mayRun`): a stop, a restart or a re-versioned spec launches no further one.
 */
import { z } from 'zod';
import { type BuiltCheck, ROUND_TIMES, checkName } from '../../../contract/index.ts';
import { MAX_CHECKPOINT_BYTES } from '../round-store.ts';
import type { CheckResult } from './assess.ts';
import type { RoundCommands } from './ports.ts';

/** What one command left: kept so the lead (and the next fixer) can read why a check failed. */
const CheckpointCommandSchema = z.strictObject({
  name: z.string().min(1),
  /** The commit the command ran on: the judge counts the result only while this is the round's head. */
  sha: z.string().min(1),
  exitCode: z.number().int().nullable(),
  timedOut: z.boolean(),
  status: z.enum(['pass', 'fail']),
  tail: z.string(),
});

export const CheckpointSchema = z.strictObject({
  head: z.string().min(1),
  at: z.number().int(),
  /** Which checkpoint of the round this is (1, 2, ...): a head visited twice is two visits, so nothing keyed on it repeats. */
  visit: z.number().int().min(1),
  commands: z.array(CheckpointCommandSchema),
  /** The open issues the reviewers were handed at this checkpoint (so a replayed start sends the same words). */
  openIssues: z.array(z.string()).default([]),
});
export type Checkpoint = z.infer<typeof CheckpointSchema>;

/** The most of each command's output that is kept: enough to read a failure, small enough that 30 commands fit a round's row. */
const KEEP_TAIL = 2500;

/** What a serialized checkpoint may weigh: the row's limit less room for the keys the store adds around it. */
const BUDGET = MAX_CHECKPOINT_BYTES - 1024;

/** The last `keep` CODE POINTS of `text`: a cut never lands inside a surrogate pair. */
export const clipTail = (text: string, keep: number): string => {
  const points = Array.from(text);
  return points.length <= keep ? text : points.slice(points.length - keep).join('');
};

const sizeOf = (checkpoint: Checkpoint): number => Buffer.byteLength(JSON.stringify(checkpoint), 'utf8');

const withTails = (checkpoint: Checkpoint, keep: number): Checkpoint => ({
  ...checkpoint,
  commands: checkpoint.commands.map(command => ({ ...command, tail: clipTail(command.tail, keep) })),
});

/**
 * Makes the SERIALIZED checkpoint (every result, the issue list and the keys around them) fit the row: every result and its status
 * stay, and the diagnostics are trimmed EVENLY (the largest tail length that fits, found by bisection, applied to each). Only
 * when even empty diagnostics do not fit is the oldest of the open issues (still readable by `fy round show`) let go.
 */
export const fitCheckpoint = (checkpoint: Checkpoint): Checkpoint => {
  const fits = (keep: number, issues: number): boolean =>
    sizeOf({ ...withTails(checkpoint, keep), openIssues: checkpoint.openIssues.slice(issues) }) <= BUDGET;
  // The fewest of the oldest issues to let go so that even empty diagnostics fit (none, in every ordinary case).
  let issues = 0;
  let most = checkpoint.openIssues.length;
  while (issues < most) {
    const middle = Math.floor((issues + most) / 2);
    if (fits(0, middle)) most = middle;
    else issues = middle + 1;
  }
  let low = 0;
  let high = KEEP_TAIL;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle, issues)) low = middle;
    else high = middle - 1;
  }
  return { ...withTails(checkpoint, low), openIssues: checkpoint.openIssues.slice(issues) };
};

/**
 * Runs every `run:` check of the spec on the snapshot of `head`, one after another (they share the snapshot). `undefined` says the
 * guard refused a launch (`mayRun`): the checkpoint is abandoned and nothing is stored.
 */
export async function runCheckpoint(input: {
  readonly checks: readonly BuiltCheck[];
  readonly lead: string;
  readonly folder: string;
  readonly head: string;
  readonly commands: RoundCommands;
  /** The clock, read AFTER the commands ran: the checkpoint is stamped when the move was decided, so commands never eat a reviewer's time. */
  readonly nowMs: () => number;
  /** Which checkpoint of the round this is (1 for the first). */
  readonly visit: number;
  /** The wall clock one command may have; never more than {@link ROUND_TIMES.commandMs}. */
  readonly commandMs?: number;
  /** Asked before every command is launched: false abandons the checkpoint (a stop, a restart or a new spec). */
  readonly mayRun: () => Promise<boolean>;
  readonly openIssues: readonly string[];
}): Promise<Checkpoint | undefined> {
  const timeoutMs = Math.min(input.commandMs ?? ROUND_TIMES.commandMs, ROUND_TIMES.commandMs);
  const runs = input.checks.filter((check): check is Extract<BuiltCheck, { kind: 'run' }> => check.kind === 'run');
  const done: Checkpoint['commands'][number][] = [];
  if (runs.length > 0) {
    if (!(await input.mayRun())) return undefined;
    const snapshot = await input.commands.open(input.lead, input.folder, input.head);
    try {
      for (const check of runs) {
        if (done.length > 0 && !(await input.mayRun())) return undefined;
        const result = snapshot.ok
          ? await snapshot.value.run({ command: check.command, timeoutMs })
          : {
              exitCode: null,
              timedOut: false,
              tail: `the commit could not be checked out to run it: ${snapshot.error}`,
            };
        done.push({
          name: checkName(check),
          sha: input.head,
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          status: result.exitCode === 0 && !result.timedOut ? 'pass' : 'fail',
          tail: result.tail,
        });
      }
    } finally {
      if (snapshot.ok) await snapshot.value.close();
    }
  }
  return fitCheckpoint({
    head: input.head,
    at: input.nowMs(),
    visit: input.visit,
    commands: done,
    openIssues: [...input.openIssues],
  });
}

/** The commands' results as the judge's check list: each about the commit it ran on (only the head's are counted). */
export const localChecks = (checkpoint: Checkpoint): readonly CheckResult[] =>
  checkpoint.commands.map(command => ({ name: command.name, sha: command.sha, status: command.status }));
