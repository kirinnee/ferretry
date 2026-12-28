import { milliseconds } from '@ferretry/std';
import { jsonResponse } from '@ferretry/kernel/contract';
import { LoginBurnSchema } from '../../contract/index.ts';
import { StateQuotaHistory } from '../adapters/credentials/state-quota-history.ts';
import { burnRowsOf } from '../../contract/quota-together.ts';
import { burnOf, recordWeeks, type WeekRow } from '../lib/credentials/quota-history.ts';
import { type LoginsFeature, built } from './types.ts';

/** How often the weeks are looked at: a reading that did not change adds nothing and writes nothing. */
const QUOTA_HISTORY_INTERVAL_MS = 5 * 60_000;
/** The kernel job that keeps the readings. */
export const QUOTA_HISTORY_JOB = 'logins.quota-history';

/**
 * HOW FAST A WEEK IS SPENT: the daemon keeps each login's week readings (only when one changed, bounded, ids and numbers
 * only) and `GET /v1/logins/burn` answers the climbs the Status page draws its hour and day bars from.
 */
export default {
  id: 'quota-burn',
  register: f => {
    const { kernel, late } = f;
    const { clock, jobs } = kernel;
    const credentials = built(late.credentials, 'credentials service');
    const history = new StateQuotaHistory(kernel.state);
    const weeks = async (): Promise<readonly WeekRow[]> =>
      (await credentials.list({ settled: true })).logins.map(login => ({
        id: login.id,
        ...(login.usage.weekly.usedPercent === undefined ? {} : { usedPercent: login.usage.weekly.usedPercent }),
        ...(login.usage.weekly.resetsAt === undefined ? {} : { resetsAt: login.usage.weekly.resetsAt }),
        ...(login.usage.at === undefined ? {} : { at: login.usage.at }),
      }));
    jobs.add({
      id: QUOTA_HISTORY_JOB,
      schedule: { every: milliseconds(QUOTA_HISTORY_INTERVAL_MS) },
      lane: 'worker',
      run: async () => {
        const next = recordWeeks(await history.read(), await weeks(), clock.nowMs());
        if (next !== undefined) await history.write(next);
      },
    });
    return {
      routes: {
        'GET /v1/logins/burn': async () =>
          jsonResponse(
            LoginBurnSchema.parse(
              burnOf(
                await history.read(),
                burnRowsOf((await credentials.list({ settled: true })).logins, clock.nowMs()),
                clock.nowMs(),
              ),
            ),
          ),
      },
    };
  },
} satisfies LoginsFeature;
