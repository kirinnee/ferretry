import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A test's seam at the process boundary: the daemon's clock goes 73 hours ahead once the file `ahead` stands beside its home, so its OWN pass puts
 * away what ended long enough ago (`retention.yaml`, 72 hours). Timers run as they do; only what the clock answers moves.
 */
const AHEAD_MS = 73 * 3_600_000;
const mark = join(process.env.FY_HOME ?? '', '..', 'ahead');
const RealDate = Date;
const realNow = RealDate.now.bind(RealDate);
let ahead = 0;
setInterval(() => {
  if (ahead === 0 && existsSync(mark)) ahead = AHEAD_MS;
}, 200).unref();

globalThis.Date = class extends RealDate {
  constructor(...given: []) {
    if (given.length === 0) super(realNow() + ahead);
    else super(...given);
  }
  static override now(): number {
    return realNow() + ahead;
  }
} as DateConstructor;
