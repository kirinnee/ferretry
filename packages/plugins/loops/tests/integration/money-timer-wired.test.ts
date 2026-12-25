/**
 * The money look has its OWN timer on the wired daemon (MUST 3, point 8). The unit rows prove what the job does; nothing proved that the
 * daemon registers it, so deleting the registration turned no row red. The job is read from the real host, and it runs by itself.
 */
import { expect, setDefaultTimeout, test } from 'bun:test';
import { moneyDaemon } from '../../../../../scripts/test/loop-money/daemon.ts';
import { MONEY_JOB } from '../../daemon/lib/rounds/money-job.ts';

setDefaultTimeout(180_000);

test('the real daemon registers the money job, and the job runs on its own timer', async () => {
  const w = await moneyDaemon();
  try {
    const mine = () => w.daemon.host.jobs.reports().filter(each => each.id === MONEY_JOB);
    expect(mine()).toHaveLength(1);
    const before = mine()[0]?.runs ?? 0;
    let after = before;
    for (let look = 0; look < 120 && after <= before; look += 1) {
      await Bun.sleep(1_000);
      after = mine()[0]?.runs ?? 0;
    }
    expect(after).toBeGreaterThan(before);
    expect(mine()[0]?.failures).toBe(0);
  } finally {
    await w.stop();
  }
});
