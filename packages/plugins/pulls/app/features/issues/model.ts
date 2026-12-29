/**
 * Issues, the pure half: how an age reads, what a reason says, how a list folds. No React and no clock of its own: the
 * caller hands in `now` (the app's one clock).
 */
import { PULLS_CODES, refusedWords, type PullsCode } from '../../../contract/index.ts';

/** A check older than this reads grey: the watcher's slowest pace (5 minutes), so grey means "it missed a beat". */
export const OLD_AFTER_MS = 5 * 60_000;

/** How many issues a repository lists before it asks to show more (every one stays one press away). */
export const ISSUES_SHOWN = 5;
export const ISSUES_MORE = 20;
/** Comments drawn at first on an issue page, and added by each "Show more". */
export const COMMENT_STEP = 20;

/** "3d" style age: minutes, hours, then days. */
export function ageLabel(now: number, instant: string): string {
  const at = Date.parse(instant);
  if (Number.isNaN(at)) return instant;
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

/** "checked 40 s ago": the second is the point here. */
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

export const NO_ISSUES = 'No open issues.';
export const notListedWords = (count: number): string =>
  `${String(count)} more ${count === 1 ? 'repository is' : 'repositories are'} not listed here.`;
export const MORE_ON_GITHUB = 'More open issues are on GitHub.';

/** What each phase of "Make a task" says. Nothing claims a card exists until the daemon says so. */
export const MAKING_WORDS = 'Making the task…';
export const UNSURE_WORDS = 'Not sure the task was made. Check the board, or press again: it will not make two.';
