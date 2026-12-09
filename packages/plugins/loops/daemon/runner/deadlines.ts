/**
 * HOW A RUN ENDS WHEN ITS FERRET DID NOT REPORT (PLAN §5 step 6). Ferret limits have no wall clock, so the RUNNER stops the
 * ferret at `deadline_at`: politely, and 60 seconds later for good. A hung run never holds its loop. The run row, not a timer in
 * memory, is the truth: after a restart the snapshot still shows a running run past its deadline, and the rules ask for it again.
 *
 * While the polite stop is in grace the run stays `running`, so a report that lands in those seconds still counts (L1's guard).
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { milliseconds } from '@ferretry/std';
import type { RunnerPorts, UsageHealth } from './ports.ts';
import type { RunnerRepo } from './repo.ts';

export const FORCE_AFTER_MS = 60_000;

export class Deadlines {
  private readonly expiring = new Set<string>();

  constructor(
    private readonly repo: RunnerRepo,
    private readonly ports: RunnerPorts,
    private readonly usage: UsageHealth,
  ) {}

  /** What the run cost, or `null` when Usage cannot say (or is down): unknown is never zero. */
  private async spend(ferret: FerretId | null): Promise<number | null> {
    if (ferret === null) return null;
    try {
      const cost = (await this.ports.costUsd(ferret)) ?? null;
      this.usage.up = true;
      return cost;
    } catch {
      this.usage.up = false;
      return null;
    }
  }

  /** The deadline passed: stop politely now, force after 60 s, then close the run `no-report`. Once per run. */
  async expire(runId: string): Promise<void> {
    if (this.expiring.has(runId)) return;
    const run = await this.repo.run(runId);
    if (run === undefined || run.state !== 'running' || run.ferret === null) return;
    this.expiring.add(runId);
    const ferret = run.ferret;
    await this.ports.lifecycle.stop(ferret, 'polite', 'the loop run reached its deadline');
    this.ports.clock.after(milliseconds(FORCE_AFTER_MS), () => {
      this.force(runId, ferret).catch((error: unknown) => {
        this.ports.log.warn('loops: stopping a run at its deadline failed', { runId, error: String(error) });
      });
    });
  }

  private async force(runId: string, ferret: FerretId): Promise<void> {
    try {
      await this.ports.lifecycle.stop(ferret, 'now', 'the loop run reached its deadline');
      await this.repo.finish(runId, {
        state: 'stopped',
        outcome: 'no-report',
        reasonClass: 'timeout',
        usd: await this.spend(ferret),
      });
    } finally {
      this.expiring.delete(runId);
    }
  }

  /**
   * The run's ferret ended by itself with no report. One that did nothing at all (it ended within moments of starting) is a
   * DEAD WORKER: retried once without spending a round. Later, it is only a report that never came.
   */
  async ended(runId: string, deadWorker: boolean): Promise<void> {
    const run = await this.repo.run(runId);
    if (run === undefined || run.state !== 'running') return;
    await this.repo.finish(runId, {
      state: 'failed',
      outcome: deadWorker ? null : 'no-report',
      reasonClass: deadWorker ? 'dead-worker' : 'no-report',
      usd: await this.spend(run.ferret),
    });
  }
}
