import { milliseconds, seconds } from '@ferretry/std';
import type { LoginsDaemonContext } from '../health/index.ts';
import { StateNoticeMemory } from './memory.ts';
import { LoginNotices, type LoginNoticesDeps } from './service.ts';
import type { LoginNoticeReader } from './types.ts';

export { LoginNotices, endedEntry } from './service.ts';
export { loginNoticeReader } from './reader.ts';
export { StateNoticeMemory } from './memory.ts';
export { autoMoveAnswers } from './moves-allowed.ts';
export type { LoginNoticeReader, LoginNoticeRow, NoticeMemoryStore } from './types.ts';

/** The notice job's id. A hint path may `jobs.kick` it by this id so the item appears in seconds, not at the next tick. */
const LOGIN_NOTICES_JOB = 'logins.notices';
/** A pass is two board reads and a few writes, so a short interval is cheap. */
const NOTICE_PASS_INTERVAL_MS = 5 * 60_000;
/**
 * The Claude subscription reminder switch. OFF: its 27-day life is a guess until measure M-1, and no source gives a
 * sign-in time yet. Turn it on here (one place) once both exist; the reminder code and its tests are live.
 */
const SUBSCRIPTION_REMINDERS_ENABLED = false;

/** How long the plugin that moves ferrets may take to say whether background jobs hold a move: it reads one file. */
const JOBS_HOLD_ANSWER = seconds(5);

/** Its answer, or `false` when it takes too long: a question nobody ever answers holds no notice. */
async function answerInTime(
  clock: LoginsDaemonContext['kernel']['clock'],
  ask: () => Promise<boolean>,
): Promise<boolean> {
  const late = Promise.withResolvers<boolean>();
  const cancel = clock.after(JOBS_HOLD_ANSWER, () => late.resolve(false));
  try {
    return await Promise.race([ask(), late.promise]);
  } finally {
    cancel();
  }
}

/**
 * The "a login ended" notice's registration seam: ONE machine agenda item per login and sign-in, edited and never
 * duplicated, closed when the login is signed in again, plus the once-only token reminder.
 */
export function registerNotices(
  context: LoginsDaemonContext,
  reader: LoginNoticeReader,
  computer: Required<Pick<LoginNoticesDeps, 'noLoginEver' | 'noticesShown'>>,
): { readonly notices: LoginNotices; readonly movesHeldByJobs: (ask: () => Promise<boolean>) => void } {
  const { clock, jobs, log, state } = context.kernel;
  let jobsHold: (() => Promise<boolean>) | undefined;
  const notices = new LoginNotices({
    asks: () => context.uses.asks.current(),
    reader,
    memory: new StateNoticeMemory(state),
    nowMs: () => clock.nowMs(),
    ...computer,
    warn: (message, fields) => log.warn(message, fields),
    subscriptionReminders: SUBSCRIPTION_REMINDERS_ENABLED,
    jobsHold: () => jobsHold,
  });
  jobs.add({
    id: LOGIN_NOTICES_JOB,
    schedule: { every: milliseconds(NOTICE_PASS_INTERVAL_MS) },
    run: async signal => {
      await notices.reconcile(signal);
    },
  });
  return {
    notices,
    // The answer comes after the first pass of a start: look again now, not in five minutes.
    movesHeldByJobs: ask => {
      jobsHold = async () => await answerInTime(clock, ask);
      jobs.kick(LOGIN_NOTICES_JOB);
    },
  };
}
