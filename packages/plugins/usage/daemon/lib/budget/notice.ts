/**
 * The one notice a hard limit sends the owner (docs/budgets.md): which login, what it spent against which limit, which
 * ferrets were stopped, and the way forward. Ferretry never moves a ferret itself. Pure.
 *
 * It is said as text plus a stable reference: Usage raises it as ONE Asks notice under that reference (a ping) and publishes
 * it as an event (`usage.budget-reached`), which the Warden hears to tell each stopped ferret's lead.
 */
import { budgetAmountWords, budgetIsFloor, budgetResetWords, usdWords } from '../../../contract/index.ts';
import type { BudgetNotice } from './service.ts';

/** A hard limit as a whole number of cents: the part of a notice's key that tells one limit from another. */
export const hardCents = (hardUsd: number): number => Math.round(hardUsd * 100);

/**
 * One reference per login per period start PER HARD LIMIT: told once for a limit, never twice for the same one (a retry, a restart),
 * and told again when a second, different limit is hit in the same period (the owner raised it and it was reached again). The limit
 * is the last part, `:h<cents>`; a reference from before it existed has none (`notice-standing.ts` reads both).
 */
export const budgetNoticeRef = (notice: Pick<BudgetNotice, 'login' | 'period' | 'resetsAtMs' | 'hardUsd'>): string =>
  `budget:${notice.login}:${notice.period}:${new Date(notice.resetsAtMs).toISOString()}:h${String(hardCents(notice.hardUsd))}`;

export interface BudgetNoticeText {
  readonly ref: string;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  /** The hard limit and the reset in words, for the lead's line. */
  readonly limit: string;
  readonly resets: string;
}

/**
 * The notice for `notice`, in the words of `cli` (the binary's name) on `machine`. The reset is worded in `zone` (the zone the owner's
 * device last reported); absent, in the budget's own zone. Display only: the period is already decided.
 */
export function budgetNoticeText(notice: BudgetNotice, cli: string, machine: string, zone?: string): BudgetNoticeText {
  const span = notice.period === 'daily' ? 'today' : 'this week';
  const floor = budgetIsFloor(notice);
  const lateWords = floor ? ' Some use is not counted, so the hard limit may have acted late.' : '';
  const spent = `${budgetAmountWords(usdWords(notice.spentUsd), floor)} ${span} on ${machine}, past its ${usdWords(notice.hardUsd)} hard limit`;
  const relocated = notice.relocated ?? [];
  const ran = [
    ...(notice.stopped.length === 0
      ? []
      : [`Stopped, with their turns saved: ${notice.stopped.map(session => `:${session.name}`).join(', ')}.`]),
    ...(relocated.length === 0
      ? []
      : [`Moved to another login by the Warden: ${relocated.map(session => `:${session.name}`).join(', ')}.`]),
  ];
  // "No ferret was running" only when none was stopped, moved or left running (a ferret that could not be stopped was running).
  const stoppedWords =
    ran.length > 0 ? ran.join(' ') : notice.failed.length === 0 ? 'No ferret was running on it.' : '';
  const failedWords =
    notice.failed.length === 0
      ? []
      : [
          `Could not stop yet (tried again every minute): ${notice.failed.map(session => `:${session.name}`).join(', ')}.`,
        ];
  const reset = budgetResetWords(notice.resetsAtMs, zone ?? notice.timeZone, notice.period);
  // The way on is the FIRST sentence: Agenda › Updates shows only the first 160 characters of the body, folded to one line (core
  // Asks' `summaryOf`). It is whole for an alternative login id up to 33 characters in the worst zone (39 weekly, 48 daily in Pacific
  // time); a longer id cuts only the reset, the way on stays readable. The numbers, ferrets and commands follow; the reset is said once.
  const other = `another login${notice.alternative === undefined ? '' : `, such as ${notice.alternative}`}`;
  const ferretsAffected = notice.stopped.length + notice.failed.length > 0;
  const wayOn = ferretsAffected
    ? `To carry on now, start the same work on ${other}, or raise the limit. It resets ${reset}.`
    : `Start new work on ${other}, or raise the limit. It resets ${reset}.`;
  return {
    ref: budgetNoticeRef(notice),
    title: `${notice.login} hit its ${usdWords(notice.hardUsd)} ${notice.period} spend limit`,
    limit: usdWords(notice.hardUsd),
    resets: reset,
    summary: `${notice.login} spent ${spent}.`,
    body: [
      wayOn,
      `Login "${notice.login}" spent ${spent}.${lateWords}${stoppedWords === '' ? '' : ` ${stoppedWords}`}`,
      ...failedWords,
      ...(ferretsAffected ? ['Ferretry does not move them for you.'] : []),
      `Or wait for the reset and resume them with \`${cli} resume <id>\`.`,
      `Or raise the limit: \`${cli} login budget ${notice.login} --${notice.period}-hard <amount>\` (a raise waits for your confirmation).`,
    ].join('\n'),
  };
}
