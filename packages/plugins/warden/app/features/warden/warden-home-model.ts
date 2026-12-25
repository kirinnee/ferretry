/**
 * What the Warden says on a computer's first page, worked out without a browser: the lines of "Needs you" and the one
 * fact at the foot. Plain words only; a flag's own words come from `warden-vocabulary.ts`.
 */

import type { WardenAnomalyKind, WardenFlag, WardenStatusView } from '../../wire.ts';
import { displayCallsign } from '../../lib/callsign.ts';
import {
  wardenExhaustionLabel,
  wardenLoginProblem,
  wardenNeedsYouFerrets,
  wardenSelfWatchLine,
  wardenWaitingNotices,
} from './warden-status-model.ts';

/** At most this many ferrets and notices are drawn; the rest are one line that says how many. */
const WARDEN_HOME_MAX_LINES = 4;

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
      /** A notice about a ferret: it opens that ferret, and "Dismiss" closes the notice (nothing else may, with Agenda off). */
      readonly kind: 'ferret-notice';
      readonly key: string;
      readonly ferret: string;
      readonly notice: string;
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

/** "3 hours", "20 minutes": how long, from what the flag carries (minutes idle, else when it began). */
const spanOf = (flag: WardenFlag, now: number): string | undefined => {
  const minutes =
    flag.idleMinutes ?? (flag.since === undefined ? undefined : Math.floor((now - Date.parse(flag.since)) / 60_000));
  if (minutes === undefined || !Number.isFinite(minutes) || minutes < 1) return undefined;
  const count = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (minutes < 60) return count(Math.round(minutes), 'minute');
  const hours = Math.round(minutes / 60);
  return hours < 48 ? count(hours, 'hour') : count(Math.round(hours / 24), 'day');
};

/** What is wrong with a ferret, in one plain sentence per kind, with the time where the flag has it. */
const FLAG_SENTENCES: Readonly<Record<WardenAnomalyKind, (span: string | undefined) => string>> = {
  sus_thinking: span =>
    span === undefined ? 'It has been thinking for a very long time.' : `It has been thinking for ${span}.`,
  sus_subprocess: span =>
    span === undefined ? 'A command of it has run for a very long time.' : `A command of it has run for ${span}.`,
  agent_frozen: span => (span === undefined ? 'It has stopped responding.' : `It has not moved for ${span}.`),
  unattended_question: () => 'It asked a question nobody has answered.',
  dead_monitor: () => 'Its terminal is gone.',
  quota_reset_passed: () => 'Its login has room again, but it has not started.',
  provider_unavailable: () => 'The service it runs on is not answering.',
  abandoned_wreckage: () => 'It stopped and left its work half done.',
  declared_wait_overdue: () => 'It said it would wait, and the wait has run out.',
  peer_wait_unanswerable: () => 'It waits for a ferret that cannot answer.',
  bootstrap_degraded: () => 'It did not start up properly.',
  owner_request: () => 'You asked the Warden to look at it.',
  orphaned_card: () => 'Its task has no ferret working on it.',
  report_overdue: span =>
    span === undefined ? 'It has not answered its lead.' : `It has not answered its lead for ${span}.`,
  input_stuck: () => 'A message to it was never sent.',
  inbox_stuck: () => 'Messages to it are not being read.',
};

/** A sentence for the flag; for a kind the table does not know, the flag's own detail when it reads as a plain sentence. */
const flagWords = (flag: WardenFlag | undefined, now: number): string => {
  if (flag === undefined) return 'Nothing is looking into it.';
  const say = FLAG_SENTENCES[flag.kind] as ((span: string | undefined) => string) | undefined;
  if (say !== undefined) return say(spanOf(flag, now));
  return /^[A-Z][^_]{8,}[.!]$/u.test(flag.detail) ? flag.detail : 'Nothing is looking into it.';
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

/** A notice's why without the sentence its title already is ("Zoe is waiting …" / "Zoe is waiting …; open its terminal"): never said twice. */
const withoutTitle = (title: string, why: string): string => {
  if (title === '' || !why.startsWith(title)) return why;
  const rest = why.slice(title.length).replace(/^[\s.,;:–—-]+/u, '');
  return `${rest.charAt(0).toUpperCase()}${rest.slice(1)}`;
};

/** The lines of "Needs you": ferrets that wait on the owner, open machine notices, then the Warden's own trouble. */
export const wardenHomeNeeds = (status: WardenStatusView, now: number = Date.now()): readonly WardenHomeNeed[] => {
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
      why: held ? 'The Warden wants to act on it, and needs you to say yes.' : flagWords(flag, now),
    });
  }
  // One line per ferret: a notice about a ferret that already has its line above is not a second one.
  const said = new Set(wardenNeedsYouFerrets(status));
  const about: WardenHomeNeed[] = [];
  for (const notice of status.ferretNotices ?? [])
    if (!said.has(notice.ferret))
      about.push({
        kind: 'ferret-notice',
        key: `ferret-notice:${notice.id}`,
        ferret: notice.ferret,
        notice: notice.id,
        tone: 'warn',
        title: notice.title,
        why: withoutTitle(notice.title, notice.why),
      });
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
  // The daemon carries only the newest notices about ferrets and says how many more it left out: none goes missing without a word.
  const leftOut = status.ferretNoticesMore ?? 0;
  return [
    // Never cut: the Warden page does not list these, and the page itself folds a long list.
    ...about,
    ...(leftOut > 0
      ? [
          {
            kind: 'more' as const,
            key: 'ferret-notices-more',
            tone: 'quiet' as const,
            title: `${leftOut} more ${leftOut === 1 ? 'notice' : 'notices'} about ferrets`,
            why: 'The Agenda lists every one of them.',
          },
        ]
      : []),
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

/** What the ferret list calls a ferret: its title, and the callsign the Warden writes. */
export interface FerretHomeName {
  readonly title: string;
  readonly callsign?: string;
}

/**
 * A line about a ferret as the page's other lines say it: the title the ferret list shows on top (so the person finds it there), the
 * Warden's sentence under it. The sentence starts with the callsign, a second name nothing else on the page says, so it says "It".
 * Without a title, or when the title is the callsign itself, the line stays as it is.
 */
export const titledNeed = (need: WardenHomeNeed, names: ReadonlyMap<string, FerretHomeName>): WardenHomeNeed => {
  if (need.kind !== 'ferret' && need.kind !== 'ferret-notice') return need;
  const { title, callsign = '' } = names.get(need.ferret) ?? {};
  if (title === undefined || need.title.toLowerCase().startsWith(title.toLowerCase())) return need;
  const name = need.title.replace(/^:/u, '');
  const named = callsign !== '' && name.toLowerCase().startsWith(`${callsign.toLowerCase()} `);
  const sentence = named ? `It${name.slice(callsign.length)}` : need.title;
  const said = /[.!?]$/u.test(sentence) ? sentence : `${sentence}.`;
  return { ...need, title, why: `${said} ${need.why}`.trim() };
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
  readonly tone: 'ok' | 'warn' | 'off';
  readonly words: string;
}

/** The one quiet fact: when the ferrets were last checked, or in plain words why they are not. */
export const wardenFootFact = (status: WardenStatusView, now: number): WardenFootFact => {
  // The owner switched the checks off (`triage` says "Off" only for this switch, never for one layer): their choice, so not amber.
  if (!status.config.enabled) return { tone: 'off', words: 'Ferret checks are off' };
  const watch = wardenSelfWatchLine(status);
  if (watch !== undefined)
    return { tone: 'warn', words: watch.alarming ? 'Ferret checks are not running well' : 'Ferret checks are late' };
  const ago = status.lastSweepAt === undefined ? undefined : agoWords(status.lastSweepAt, now);
  if (ago === undefined) return { tone: 'warn', words: 'Ferret checks have not run yet' };
  return { tone: 'ok', words: `Ferrets checked ${ago}` };
};
