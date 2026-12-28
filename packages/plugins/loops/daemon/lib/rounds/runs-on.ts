/**
 * TELLS THE BOARD WHICH TASKS HAVE A ROUND RUN NOW, so Work's page says Doing while the rounds work. A LEVEL, not a begin and an end: every
 * 15 seconds (and so after a boot) it reads the runs that are active and hands the Board the whole set, so a stop by a money limit, a trip,
 * a pass, a drop and a restart all just leave it, and nothing in the runner has to remember to say so. A read that FAILS says nothing: an
 * empty set would put every task back to Ready, so the Board keeps the set it has until the runs can be read again.
 */
import type { KernelPorts } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import type { RunStore } from './run-store.ts';

const RUNS_ON_JOB = 'loops-runs-on';
const RUNS_ON_SECONDS = 15;

/** One look: the active runs, said to the Board. Never throws (a Board that is off is tried again next time). */
export const reportRunsOn = async (input: {
  readonly runs: Pick<RunStore, 'active'>;
  readonly board: () => BoardApi | undefined;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}): Promise<void> => {
  let tasks: readonly string[];
  try {
    tasks = (await input.runs.active()).map(run => run.task);
  } catch (error) {
    input.warn('the active runs cannot be read: the Board keeps the set it has', { error: String(error) });
    return;
  }
  const work = input.board()?.work;
  if (work === undefined) return;
  try {
    await work.roundsRunning(tasks as never);
  } catch (error) {
    input.warn('the Board could not be told which runs are active: tried again next time', { error: String(error) });
  }
};

export function buildRunsOn(input: {
  readonly kernel: KernelPorts;
  readonly runs: Pick<RunStore, 'active'>;
  readonly board: () => BoardApi | undefined;
}): void {
  const { kernel } = input;
  kernel.jobs.add({
    id: RUNS_ON_JOB,
    schedule: { every: seconds(RUNS_ON_SECONDS) },
    run: async () => {
      await reportRunsOn({
        runs: input.runs,
        board: input.board,
        warn: (what, detail) => kernel.log.warn(`loops: ${what}`, detail),
      });
    },
  });
}
