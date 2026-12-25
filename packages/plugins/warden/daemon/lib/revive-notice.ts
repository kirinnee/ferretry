import { ferretInTitle } from '@ferretry/core-asks/contract/v2';
import { zonedWords } from '@ferretry/std';
import { REVIVE_HOURLY_CAP, REVIVE_RESTART_CAP } from './revive.ts';
import { instantMs } from './time.ts';

/** The owner's zone: Warden shows every time in Pacific, with the day. */
const OWNER_ZONE = 'America/Los_Angeles';

/** What auto-revive tells the owner about: it paused itself, or it left one ferret stopped. Facts only: the words are {@link reviveNoticeWords}. */
export type WardenReviveFact =
  | {
      readonly kind: 'breaker';
      readonly sessionId: string;
      /** What it saw, as a plain clause (`2 sessions died again within 2 minutes of being revived`). */
      readonly seen: string;
      /** When auto-revive may start again (an ISO instant); unreadable: left out of the sentence. */
      readonly until: string;
    }
  | { readonly kind: 'cap'; readonly sessionId: string; readonly times: number; readonly restart?: true };

/** A notice's words, in the shape a ferret's board takes: the `subject` is the title. */
export interface WardenReviveWords {
  readonly subject: string;
  readonly why: string;
  readonly context: string;
  readonly howToResolve: string;
}

/**
 * The owner's words for an auto-revive notice. The title names the ferret (its callsign, never its id); the first line of `why` says
 * what happened and that nothing is needed; the rest is in `context`, one point per line.
 */
export function reviveNoticeWords(fact: WardenReviveFact, name: string | undefined): WardenReviveWords {
  if (fact.kind === 'cap') {
    return {
      subject: `${ferretInTitle(name)} was left stopped`,
      why:
        fact.restart === true
          ? `Warden brought it back after a computer restart ${fact.times} times in an hour and the computer went down again, so it stays stopped. Resume it yourself once you know why.`
          : `Warden brought it back ${fact.times} times in an hour and it died again, so it stays stopped. Resume it yourself once you know why.`,
      context: [
        fact.restart === true
          ? `Auto-revive brings one ferret back after a computer restart at most ${REVIVE_RESTART_CAP} times an hour, so a ferret that takes the computer down cannot loop.`
          : `Auto-revive brings one ferret back at most ${REVIVE_HOURLY_CAP} times an hour, so a crash cannot loop.`,
        `Resume it with \`fy resume ${fact.sessionId}\`.`,
      ].join('\n'),
      howToResolve: 'Nothing to answer. Look at why it keeps dying, then resume it yourself.',
    };
  }
  const untilMs = instantMs(fact.until);
  const until = untilMs === undefined ? '' : ` until ${zonedWords(untilMs, OWNER_ZONE, true)}`;
  return {
    subject: 'Auto-revive is paused',
    why: `Revived ferrets kept dying, so Warden paused auto-revive${until}. Nothing to do.`,
    context: [
      `What it saw: ${fact.seen}.`,
      `It started with ${ferretInTitle(name) === 'A ferret' ? 'one ferret' : ferretInTitle(name)}.`,
      'To turn auto-revive off for good, set `revive.enabled: false` in `config/warden.yaml`.',
    ].join('\n'),
    howToResolve: 'Nothing to answer. Look at why sessions keep dying; revives resume by themselves after the pause.',
  };
}
