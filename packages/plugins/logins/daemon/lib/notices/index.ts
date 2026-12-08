import { milliseconds } from '@ferretry/std';
import type { LoginsDaemonContext } from '../health/index.ts';
import { LoginNotices } from './service.ts';
import type { LoginNoticeReader } from './types.ts';

export { LoginNotices, endedEntry } from './service.ts';
export type { LoginNoticeReader, LoginNoticeRow } from './types.ts';

/** The notice job's id. A hint path may `jobs.kick` it by this id so the item appears in seconds, not at the next tick. */
const LOGIN_NOTICES_JOB = 'logins.notices';
/** A pass is a few board reads, so a short interval is cheap. */
const NOTICE_PASS_INTERVAL_MS = 5 * 60_000;

/**
 * The "a login ended" notice's registration seam (P5): ONE machine agenda item per login and sign-in, edited and never
 * duplicated, closed when the login is signed in again, plus the two once-only reminders. Without a `reader` (the call
 * site does not hand one yet) it registers nothing, so no board is touched.
 */
export function registerNotices(context: LoginsDaemonContext, reader?: LoginNoticeReader): LoginNotices | undefined {
  if (reader === undefined) return undefined;
  const { clock, jobs, log } = context.kernel;
  const notices = new LoginNotices({
    asks: () => context.uses.asks.current(),
    reader,
    nowMs: () => clock.nowMs(),
    warn: (message, fields) => log.warn(message, fields),
  });
  jobs.add({
    id: LOGIN_NOTICES_JOB,
    schedule: { every: milliseconds(NOTICE_PASS_INTERVAL_MS) },
    run: async signal => {
      await notices.reconcile(signal);
    },
  });
  return notices;
}
