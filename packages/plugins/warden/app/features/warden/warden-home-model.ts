/**
 * What the Warden says on a computer's first page, worked out without a browser: the lines of "Needs you" and the one
 * fact at the foot. Plain words only; a flag's own words come from `warden-vocabulary.ts`.
 */

import type { WardenFlag, WardenStatusView } from '../../wire.ts';
import { displayCallsign } from '../../lib/callsign.ts';
import {
  wardenExhaustionLabel,
  wardenLoginProblem,
  wardenNeedsYouFerrets,
  wardenSelfWatchLine,
  wardenTriageLabel,
  wardenWaitingNotices,
} from './warden-status-model.ts';
import { FLAG_CHIPS } from './warden-vocabulary.ts';

/** At most this many ferrets and notices are drawn; the rest are one line that says how many. */
export const WARDEN_HOME_MAX_LINES = 4;

export type WardenHomeNeed =
  | {
      readonly kind: 'ferret';
      readonly key: string;
      readonly ferret: string;
      readonly tone: 'warn';
      readonly title: string;
      readonly why: string;
    }
  | {
      readonly kind: 'notice' | 'self' | 'more';
      readonly key: string;
      readonly tone: 'warn' | 'quiet';
      readonly title: string;
      readonly why: string;
    };

const nameOf = (flag: WardenFlag | undefined): string =>
  flag === undefined ? 'A ferret' : displayCallsign(flag.name) || flag.label || 'A ferret';

/**
 * Warden's own trouble as ONE line, or nothing. A login that is only signed out is Logins' to say, so it is never said here.
 */
const selfTrouble = (status: WardenStatusView): WardenHomeNeed | undefined => {
  const watch = wardenSelfWatchLine(status);
  if (watch?.alarming === true)
    return {
      kind: 'self',
      key: 'self',
      tone: 'warn',
      title: 'Ferret checks are not running well',
      why: watch.sentence,
    };
  const login = wardenLoginProblem(status.login, status.config.accounts);
  if (login !== null)
    return {
      kind: 'self',
      key: 'self',
      tone: 'warn',
      title: 'The Warden has no login to investigate with',
      why: login,
    };
  // "No warden credentials" is a signed-out login: Logins says it. Only the quota case is the Warden's own.
  if (wardenExhaustionLabel(status.failover) === 'no usable warden account!')
    return {
      kind: 'self',
      key: 'self',
      tone: 'warn',
      title: 'The Warden has no login left to use',
      why: 'Every login it may use is full for now.',
    };
  return undefined;
};

/** The lines of "Needs you": ferrets that wait on the owner, open machine notices, then the Warden's own trouble. */
export const wardenHomeNeeds = (status: WardenStatusView): readonly WardenHomeNeed[] => {
  const items: WardenHomeNeed[] = [];
  for (const ferret of wardenNeedsYouFerrets(status)) {
    const flag = status.flags.find(entry => entry.ferret === ferret);
    const held = status.actions.some(entry => entry.ferret === ferret && entry.outcome === 'held');
    items.push({
      kind: 'ferret',
      key: `ferret:${ferret}`,
      ferret,
      tone: 'warn',
      title: held ? `${nameOf(flag)} waits for your OK` : `${nameOf(flag)} looks stuck`,
      why: held
        ? 'The Warden wants to act on it, and needs you to say yes.'
        : flag === undefined
          ? 'Nothing is looking into it.'
          : `Flagged: ${FLAG_CHIPS[flag.kind].label}. Nothing is looking into it.`,
    });
  }
  for (const notice of wardenWaitingNotices(status))
    items.push({
      kind: 'notice',
      key: `notice:${notice.id}`,
      tone: 'warn',
      title: notice.title,
      why: notice.why === '' ? notice.howToResolve : notice.why,
    });
  const shown = items.slice(0, WARDEN_HOME_MAX_LINES);
  const rest = items.length - shown.length;
  const self = selfTrouble(status);
  return [
    ...shown,
    ...(rest > 0
      ? [
          {
            kind: 'more' as const,
            key: 'more',
            tone: 'quiet' as const,
            title: `${rest} more on the Warden page`,
            why: 'They are listed there, with what to do.',
          },
        ]
      : []),
    ...(self === undefined ? [] : [self]),
  ];
};

/** How long ago, in a few words: "just now", "1 min ago", "3 h ago", "2 days ago". */
export const agoWords = (at: string, now: number): string | undefined => {
  const then = Date.parse(at);
  if (!Number.isFinite(then)) return undefined;
  const minutes = Math.max(0, Math.floor((now - then) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
};

export interface WardenFootFact {
  readonly tone: 'ok' | 'warn';
  readonly words: string;
}

/** The one quiet fact: when the ferrets were last checked, or in plain words why they are not. */
export const wardenFootFact = (status: WardenStatusView, now: number): WardenFootFact => {
  if (!status.config.enabled || wardenTriageLabel(status) === 'Off')
    return { tone: 'warn', words: 'Ferret checks are off' };
  const watch = wardenSelfWatchLine(status);
  if (watch !== undefined)
    return { tone: 'warn', words: watch.alarming ? 'Ferret checks are not running well' : 'Ferret checks are late' };
  const ago = status.lastSweepAt === undefined ? undefined : agoWords(status.lastSweepAt, now);
  if (ago === undefined) return { tone: 'warn', words: 'Ferret checks have not run yet' };
  return { tone: 'ok', words: `Ferrets checked ${ago}` };
};
