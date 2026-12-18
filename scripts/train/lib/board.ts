/** The one line the standing "Merge Train" task shows the owner, in the local zone, no seconds. */
import type { TrainConfig } from './config.ts';
import { clockText, plusMinutes } from './time.ts';
import type { HistoryEntry, TrainRecord } from './types.ts';

/** Median of the last `samples` green trains' wall time; `defaultMinutes` while there are fewer than `minSamples`. */
export function etaMinutes(history: readonly HistoryEntry[], config: TrainConfig): number {
  const walls = history
    .filter(entry => entry.outcome === 'landed' && entry.wallMinutes !== undefined)
    .slice(-config.eta.samples)
    .map(entry => entry.wallMinutes as number)
    .sort((a, b) => a - b);
  if (walls.length < config.eta.minSamples) return config.eta.defaultMinutes;
  const mid = Math.floor(walls.length / 2);
  return walls.length % 2 === 1 ? (walls[mid] as number) : ((walls[mid - 1] as number) + (walls[mid] as number)) / 2;
}

export function phaseText(train: TrainRecord, config: TrainConfig, history: readonly HistoryEntry[]): string {
  switch (train.phase) {
    case 'testing':
    case 'recut':
    case 'rerun-flake':
      return `testing, ETA ${clockText(plusMinutes(new Date(train.pushedAt), etaMinutes(history, config)), config.timeZone)}`;
    case 'green':
      return 'green: waiting for a lead to merge';
    case 'fixing':
      return `red: waiting for fix #${train.fix?.pr ?? '?'} until ${train.fix === undefined ? '?' : clockText(new Date(train.fix.deadline), config.timeZone)}`;
    case 'base-red':
      return 'red: the base is red, waiting for a fix';
    case 'inconclusive':
      return 'red: the targeted re-run could not tell, waiting for a lead';
    case 'landed':
      return 'landed';
    case 'aborted':
      return 'aborted';
    default:
      return 'red: finding the culprit';
  }
}

export function trainLine(train: TrainRecord, config: TrainConfig, history: readonly HistoryEntry[]): string {
  return `train ${train.n}: ${train.members.length} ${train.members.length === 1 ? 'PR' : 'PRs'}, ${phaseText(train, config, history)}`;
}

export function idleLine(ready: number, nextCut: string): string {
  return `no train; ${ready} ready, next cut ${nextCut}`;
}

export const landedLine = (n: number, at: Date, config: TrainConfig): string =>
  `train ${n}: landed ${clockText(at, config.timeZone)}`;
