import type { ProcessIdentity } from './identity.ts';
import type { CrashBudgetState } from './limits.ts';

/**
 * What the host knows about one hosted process: the doctor, `fy` and the app read this. The crash-budget SIGNAL is
 * the move to `parked`: the host stops restarting for some minutes, every request answers `parked`, and the owner sees the sentence.
 */
export type ProcessState = 'starting' | 'up' | 'draining' | 'restarting' | 'parked' | 'stopped';

export interface ProcessExit {
  /** Exit code, or the signal name. */
  readonly code: number | string;
  /** Whether it counted against the budget (a crash, missed beats, `unwell`), or not (drain, idle, owner stop). */
  readonly counted: boolean;
  /** A fixed sentence of the host's, never the process's own output. */
  readonly sentence: string;
}

export interface ProcessStatus {
  readonly identity: ProcessIdentity;
  readonly state: ProcessState;
  readonly budget: CrashBudgetState;
  readonly lastExit?: ProcessExit;
}
