import { availableParallelism, loadavg } from 'node:os';
import type { HostLoad } from './lib/index.ts';

/** The host's one-minute load and how many cores share it (the sus classifiers' load-aware thresholds, `sus.ts`). */
export const hostLoad = (): HostLoad => ({ load1: loadavg()[0] ?? 0, cores: availableParallelism() });
