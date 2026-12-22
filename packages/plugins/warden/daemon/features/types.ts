import type { FeatureContribution } from '@ferretry/kernel/manifest';
import type { WardenApi } from '../subsystem-types.ts';
import type { WardenContext } from './shared.ts';

/** Timers stop in arm order; the monitor, sweep and scratch cleanup follow in that order. */
export interface WardenArmed {
  readonly stopTick?: () => void;
  readonly stop?: () => void;
  /** Settles when an act this feature already started has ended; teardown waits for it. */
  readonly drain?: () => Promise<void>;
}

export interface WardenContribution extends FeatureContribution<WardenApi> {
  readonly lifecycleOrder?: number;
  readonly arm?: (stopped: () => boolean) => WardenArmed;
  readonly stop?: () => void;
}

export interface WardenFeature {
  readonly id: string;
  readonly register: (context: WardenContext) => WardenContribution;
}
