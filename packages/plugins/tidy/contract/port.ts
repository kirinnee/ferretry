import { definePort } from '@ferretry/kernel/contract';
import type { TidyTotals } from './wire.ts';

/** Tidy's port (§2.3): what the sweeps have reclaimed, for the health report and the app. Sweeping is a route. */
export interface TidyApi {
  totals(): Promise<TidyTotals>;
  /** Warden's ended-folder cleanup: Tidy proves merged/clean/pushed, Ferrets retains its quarantine for seven days. */
  /** True while Projects and Pulls, which every trash verdict reads, are live. Off or missing: nothing is retained or purged. */
  trashReady(): Promise<boolean>;
  /** `authorized` is the caller's "may this still happen?"; Core asks it at the point of action and does nothing on anything but true. */
  trashMergedWorktree(
    path: string,
    authorized: () => Promise<boolean>,
  ): Promise<{ readonly trashed: boolean; readonly reason: string }>;
}
export const TidyPort = definePort<TidyApi>('tidy');
