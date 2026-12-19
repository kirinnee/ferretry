import type { ClockPort } from '../ports.ts';
import type { Sleeper } from './api.ts';

export const systemClock: ClockPort = { now: () => new Date() };

/** `Sleeper.now` is epoch milliseconds, which the pacing arithmetic wants. */
export const sleeper: Sleeper = { now: () => Date.now(), sleep: ms => Bun.sleep(ms) };
