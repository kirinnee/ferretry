import type { JobSpec } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { CommandCostFiller } from '../lib/analytics/command-costs.ts';

/** The job id: the ingestion job kicks it after a pass, and a test runs it by name. */
export const COMMAND_COSTS_JOB = 'usage-command-costs';
/** How often a pass is looked for when nothing kicked it: it is cheap when nothing is due. */
export const COMMAND_COSTS_EVERY_MS = 60_000;
/** How long after a pass that left sessions due the next one runs. */
export const COMMAND_COSTS_CATCH_UP_MS = 20_000;

interface CommandCostKernel {
  readonly clock: { after(delay: ReturnType<typeof milliseconds>, fire: () => void): unknown };
  readonly jobs: { add(job: JobSpec): void; kick(id: string): void };
}

/** The filler as a daemon job: a pass each minute, the next one soon while sessions are still due. */
export function commandCostJob(
  kernel: CommandCostKernel,
  filler: Pick<CommandCostFiller, 'pass'>,
  idle: () => boolean,
): void {
  kernel.jobs.add({
    id: COMMAND_COSTS_JOB,
    schedule: { every: milliseconds(COMMAND_COSTS_EVERY_MS) },
    run: async () => {
      const summary = await filler.pass({ idle: idle() });
      if (summary.due > 0)
        kernel.clock.after(milliseconds(COMMAND_COSTS_CATCH_UP_MS), () => kernel.jobs.kick(COMMAND_COSTS_JOB));
    },
  });
}
