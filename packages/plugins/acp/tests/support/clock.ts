import type { Clock } from '@ferretry/kernel/contract';
import { instantFromEpochMs, type Instant } from '@ferretry/std';

/** The ACP test host clock; production always uses the injected kernel clock. */
export const realClock: Clock = {
  now: () => instantFromEpochMs(Date.now()) as Instant,
  nowMs: () => Date.now(),
  after: (delay, fn) => {
    const timer = setTimeout(fn, delay);
    return () => clearTimeout(timer);
  },
  every: (interval, fn) => {
    const timer = setInterval(fn, interval);
    return () => clearInterval(timer);
  },
  sleep: async delay => {
    await new Promise(resolve => setTimeout(resolve, delay));
  },
};
