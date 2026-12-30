import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A test's seam at the process boundary: the daemon's clock goes as many hours ahead as the file `ahead` beside its home says, so its OWN pass puts
 * away what ended long enough ago (`retention.yaml`, 72 hours). Read before the daemon starts too, so a restart does not set the clock back.
 * When the clock jumps, what the daemon does every minute is due at once and again every ten seconds, so a test waits for no pass. Not faster: the
 * passes share one lane that pays for its time. All other timers run as they do.
 */
const mark = join(process.env.FY_HOME ?? '', '..', 'ahead');
const RealDate = Date;
const realNow = RealDate.now.bind(RealDate);
const [every, clear] = [globalThis.setInterval, globalThis.clearInterval];
const minutely = new Map<unknown, () => void>();
const runMinutely = (): void => {
  for (const run of minutely.values()) run();
};
let ahead = 0;
let soon: ReturnType<typeof every> | undefined;
const look = (): void => {
  try {
    const hours = Number(readFileSync(mark, 'utf8'));
    if (!(hours > 0) || ahead === hours * 3_600_000) return;
    ahead = hours * 3_600_000;
    runMinutely();
    soon ??= every(runMinutely, 10_000).unref();
  } catch {
    // Not written yet: the clock is the real one.
  }
};
look();
every(look, 200).unref();

globalThis.setInterval = ((run: () => void, ms?: number, ...given: []) => {
  const timer = every(run, ms, ...given);
  if (ms === 60_000) minutely.set(timer, run);
  return timer;
}) as typeof setInterval;
globalThis.clearInterval = ((timer?: Parameters<typeof clear>[0]) => {
  minutely.delete(timer);
  clear(timer);
}) as typeof clearInterval;

globalThis.Date = class extends RealDate {
  constructor(...given: []) {
    if (given.length === 0) super(realNow() + ahead);
    else super(...given);
  }
  static override now(): number {
    return realNow() + ahead;
  }
} as DateConstructor;
