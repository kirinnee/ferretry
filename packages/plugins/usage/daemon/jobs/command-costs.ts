import type { JobSpec } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { CommandCostFiller } from '../lib/analytics/command-costs.ts';

/** The job id: the ingestion job kicks it after a pass, and a test runs it by name. */
export const COMMAND_COSTS_JOB = 'usage-command-costs';
/** The backstop: a pass is looked for this often when nothing kicked it. It is cheap when nothing is due. */
export const COMMAND_COSTS_EVERY_MS = 5 * 60_000;
/** How long after a pass that left sessions due the next one runs: ONE wait at a time, so passes keep this pace. */
export const COMMAND_COSTS_CATCH_UP_MS = 20_000;

interface CommandCostKernel {
  readonly clock: { after(delay: ReturnType<typeof milliseconds>, fire: () => void): unknown };
  readonly jobs: { add(job: JobSpec): void; kick(id: string): void };
}

/**
 * The filler as a daemon job, in the kernel's worker lane (housekeeping that reads transcripts waits for the daemon to settle, never
 * runs beside another lane job and is paced). A pass that leaves sessions due asks for the next one after
 * {@link COMMAND_COSTS_CATCH_UP_MS}: ONE such wait is kept, so the schedule and every ingestion kick join it and passes cannot
 * pile up into a run without a pause.
 */
export function commandCostJob(
  kernel: CommandCostKernel,
  filler: Pick<CommandCostFiller, 'pass'>,
  idle: () => boolean,
): void {
  let waiting = false;
  kernel.jobs.add({
    id: COMMAND_COSTS_JOB,
    lane: 'worker',
    schedule: { every: milliseconds(COMMAND_COSTS_EVERY_MS) },
    run: async () => {
      const summary = await filler.pass({ idle: idle() });
      if (summary.due === 0 || waiting) return;
      waiting = true;
      kernel.clock.after(milliseconds(COMMAND_COSTS_CATCH_UP_MS), () => {
        waiting = false;
        kernel.jobs.kick(COMMAND_COSTS_JOB);
      });
    },
  });
}
