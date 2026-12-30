import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A test's seam at the process boundary: the daemon's clock goes as many hours ahead as the file `ahead` beside its home says, so its OWN pass puts
 * away what ended long enough ago (`retention.yaml`, 72 hours). Read before the daemon starts too, so a restart does not set the clock back.
 * A daemon that STARTS with the file there looks every second at what it else looks at every minute, so a test waits for no pass. All other timers
 * run as they do.
 */
const mark = join(process.env.FY_HOME ?? '', '..', 'ahead');
const RealDate = Date;
const realNow = RealDate.now.bind(RealDate);
let ahead = 0;
const look = (): void => {
  try {
    const hours = Number(readFileSync(mark, 'utf8'));
    if (hours > 0) ahead = hours * 3_600_000;
  } catch {
    // Not written yet: the clock is the real one.
  }
};
look();
setInterval(look, 200).unref();

const everyRun = globalThis.setInterval;
if (ahead > 0)
  globalThis.setInterval = ((run: () => void, ms?: number, ...given: []) =>
    everyRun(run, ms === 60_000 ? 1_000 : ms, ...given)) as typeof setInterval;

globalThis.Date = class extends RealDate {
  constructor(...given: []) {
    if (given.length === 0) super(realNow() + ahead);
    else super(...given);
  }
  static override now(): number {
    return realNow() + ahead;
  }
} as DateConstructor;
