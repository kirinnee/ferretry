/**
 * THE CHECKPOINT (E10): on a head commit, run the spec's `Built check` commands and keep what they said. It is what the judge's
 * `checks` and `goals` are made of for commands, so it is written down (in the round's `checkpoint` column) and never re-run for
 * the same head: a restart reads it back.
 *
 * WHO RUNS THE COMMANDS. A command is text a ferret wrote into a spec. It runs ONLY when the spec carries an approval, and then
 * as the LEAD (`RoundCommands`: the lead's limits slice, a sealed environment with no secret, killed at a timeout), never with the
 * daemon's own reach: the same rule the watch probes keep. A task whose spec is not approved is refused before this is called.
 */
import { z } from 'zod';
import { type BuiltCheck, ROUND_TIMES, checkName } from '../../../contract/index.ts';
import type { CheckResult } from './assess.ts';
import type { RoundCommands } from './ports.ts';

/** What one command left: kept so the lead (and the next fixer) can read why a check failed. */
const CheckpointCommandSchema = z.strictObject({
  name: z.string().min(1),
  exitCode: z.number().int().nullable(),
  timedOut: z.boolean(),
  status: z.enum(['pass', 'fail']),
  tail: z.string(),
});

export const CheckpointSchema = z.strictObject({
  head: z.string().min(1),
  at: z.number().int(),
  commands: z.array(CheckpointCommandSchema),
  /** What the judgement is waiting for now, so the lead is told once and a restart does not tell again. */
  waiting: z.string().nullable(),
  /** The open issues the reviewers were handed at this checkpoint (so a replayed start sends the same words). */
  openIssues: z.array(z.string()).default([]),
  /** Notes already said to the lead for this head (each is said once). */
  said: z.array(z.string()),
});
export type Checkpoint = z.infer<typeof CheckpointSchema>;

/** The tail of each command's output that is kept: enough to read a failure, small enough that 30 commands fit a round's row. */
const KEEP_TAIL = 2500;

const emptyCheckpoint = (head: string, at: number): Checkpoint => ({
  head,
  at,
  commands: [],
  waiting: null,
  openIssues: [],
  said: [],
});

/** Runs every `run:` check of the spec on `head`, one after another (they share a working tree). */
export async function runCheckpoint(input: {
  readonly checks: readonly BuiltCheck[];
  readonly lead: string;
  readonly folder: string;
  readonly head: string;
  readonly commands: RoundCommands;
  readonly nowMs: number;
  /** The wall clock one command may have; never more than {@link ROUND_TIMES.commandMs}. */
  readonly commandMs?: number;
}): Promise<Checkpoint> {
  const timeoutMs = Math.min(input.commandMs ?? ROUND_TIMES.commandMs, ROUND_TIMES.commandMs);
  const done: Checkpoint['commands'][number][] = [];
  for (const check of input.checks) {
    if (check.kind !== 'run') continue;
    const result = await input.commands.run({
      lead: input.lead,
      folder: input.folder,
      command: check.command,
      timeoutMs,
    });
    done.push({
      name: checkName(check),
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      status: result.exitCode === 0 && !result.timedOut ? 'pass' : 'fail',
      tail: result.tail.slice(-KEEP_TAIL),
    });
  }
  return { ...emptyCheckpoint(input.head, input.nowMs), commands: done };
}

/** The commands' results as the judge's check list, every one about the commit the checkpoint was made on. */
export const localChecks = (checkpoint: Checkpoint): readonly CheckResult[] =>
  checkpoint.commands.map(command => ({ name: command.name, sha: checkpoint.head, status: command.status }));
