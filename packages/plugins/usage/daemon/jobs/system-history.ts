import type { JobSpec, LoopPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { HISTORY_EVERY_MS, type SystemHistory } from '../lib/system/history.ts';

interface HistoryKernel {
  readonly clock: { nowMs(): number };
  readonly jobs: { add(job: JobSpec): void };
  readonly loop: Pick<LoopPort, 'pressure' | 'machineHealth'>;
}

/** Every 30 seconds, one row of the readings the daemon already holds: the kernel's pressure and the state disk. */
export function systemHistoryJob(kernel: HistoryKernel, history: SystemHistory): void {
  kernel.jobs.add({
    id: 'usage-system-history',
    schedule: { every: milliseconds(HISTORY_EVERY_MS) },
    run: async () => {
      const health = await kernel.loop.machineHealth?.().catch(() => undefined);
      history.record(kernel.clock.nowMs(), kernel.loop.pressure?.(), health);
    },
  });
}
