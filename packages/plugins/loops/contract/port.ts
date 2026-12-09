import { definePort } from '@ferretry/kernel/contract';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Result } from '@ferretry/std';
import type { LoopId, RunId } from './ids.ts';
import type { LoopRow, Page, RunOutcome, RunRow } from './wire.ts';

export interface LoopsRefusal {
  readonly code: 'invalid' | 'not-found' | 'forbidden' | 'refused';
  readonly message: string;
}

/**
 * What other plugins and the app read through Loops. READ-ONLY today (W0a): the verbs that change a loop are L1's
 * `fy loop …` (the only agent door), and nothing here loosens anything. `report` is the one write, and it is a ferret
 * telling its own run how it went.
 */
export interface LoopsApi {
  list(options: { readonly cursor?: string; readonly limit?: number }): Promise<Page<LoopRow>>;
  show(id: LoopId): Promise<LoopRow | undefined>;
  /** One run, report included (a list leaves reports out); `undefined` when the run does not exist or is not this loop's. */
  run(id: LoopId, runId: RunId): Promise<RunRow | undefined>;
  runs(id: LoopId, options: { readonly cursor?: string; readonly limit?: number }): Promise<Page<RunRow>>;
  /**
   * The run's own ferret (`by`, as the board's port names its caller), while the run is `running`, says how it went: once, bound
   * to that ferret (a second report or another ferret's is refused `forbidden`). `text` is at most 4 KiB.
   */
  report(
    by: FerretId,
    runId: RunId,
    outcome: Exclude<RunOutcome, 'no-report'>,
    text: string,
  ): Promise<Result<RunRow, LoopsRefusal>>;
}
export const LoopsPort = definePort<LoopsApi>('loops');
