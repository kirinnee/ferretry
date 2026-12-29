/**
 * The Releases section, the pure half: how a check's age reads, when it turns grey, and what each reason says. No React
 * and no clock of its own: the caller hands in `now` (the app's one clock).
 */
import { PULLS_CODES, refusedWords, type PullsCode, type ReleaseEntry } from '../../../contract/index.ts';

/** What the section says when the project holds more repositories than one answer lists. */
export const notListedWords = (count: number): string =>
  `${String(count)} more ${count === 1 ? 'repository is' : 'repositories are'} not listed here.`;

/** A check older than this reads grey: the watcher's slowest pace (5 minutes), so grey means "it missed a beat". */
export const OLD_AFTER_MS = 5 * 60_000;

/** "checked 40 s ago": seconds under a minute (the list says "just now" there; here the second is the point). */
export function checkedLabel(now: number, instant: string): string {
  const at = Date.parse(instant);
  if (Number.isNaN(at)) return `checked ${instant}`;
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return `checked ${seconds} s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `checked ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `checked ${hours} h ago` : `checked ${Math.floor(hours / 24)} d ago`;
}

export const isOld = (now: number, instant: string): boolean => {
  const at = Date.parse(instant);
  return !Number.isNaN(at) && now - at > OLD_AFTER_MS;
};

/** "3d ago" for a published time (a release is days old, so no seconds). */
export function publishedLabel(now: number, instant: string): string {
  const at = Date.parse(instant);
  if (Number.isNaN(at)) return instant;
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

/** Why a repository could not be read, in plain words. One sentence each, no GitHub text. */
export const CODE_WORDS: Readonly<Record<PullsCode, string>> = {
  [PULLS_CODES.noAccount]: 'No GitHub account is linked to this repository.',
  [PULLS_CODES.paused]: 'Paused to stay inside GitHub’s limit. It will read again soon.',
  [PULLS_CODES.notFound]: refusedWords(PULLS_CODES.notFound)?.text ?? '',
  [PULLS_CODES.denied]: refusedWords(PULLS_CODES.denied)?.text ?? '',
  [PULLS_CODES.signedOut]: refusedWords(PULLS_CODES.signedOut)?.text ?? '',
  [PULLS_CODES.orgBlocked]: refusedWords(PULLS_CODES.orgBlocked)?.text ?? '',
  [PULLS_CODES.ssoNeeded]: refusedWords(PULLS_CODES.ssoNeeded)?.text ?? '',
  [PULLS_CODES.github]: 'GitHub could not answer.',
  [PULLS_CODES.refused]: 'That GitHub read could not be made.',
};

/** How many waiting PRs a repository lists before it asks to show more (every one stays one press away). */
export const READY_SHOWN = 5;

/** "No releases yet" and the one-line answer to "is anything waiting?". */
export const NO_RELEASES = 'No releases yet.';

export function waitingWords(ready: NonNullable<Extract<ReleaseEntry, { state: 'read' }>['ready']>): string {
  if (ready.commits === 0) return `Nothing new on ${ready.branch} since this release.`;
  const commits = `${ready.commits} commit${ready.commits === 1 ? '' : 's'}`;
  return `${commits} on ${ready.branch} since this release`;
}

/** The sentence under a capped list: the count above is GitHub's whole; the names are the newest commits' only. */
export const CAPPED_WORDS = 'Only the newest commits are listed here.';
