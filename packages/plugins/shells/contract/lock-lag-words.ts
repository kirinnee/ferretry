/**
 * The WORDS of a lock that is behind its file: why the newer lock is not there yet, and the sentence that says so. ONE place, so a
 * ferret's start text, `fy shell` and the Shells page can only say the same thing (they are read from here, never copied).
 * Pure: no network, no clock, no nix; the moment is given.
 */
import type { Instant } from '@ferretry/std';
import type { ShellLock } from './wire.ts';

/** Why the newer lock is not there yet: a CLOSED list of ours, never nix's own words (they can hold a path or a token). */
export type LagReason = 'waits-for-you' | 'no-nix' | 'not-made' | 'failed' | 'cannot-build';

/** Whether a reason can heal by itself (network, a nix error): only those are tried again. */
export const healsByItself = (reason: LagReason): boolean =>
  reason === 'not-made' || reason === 'failed' || reason === 'cannot-build';

export const reasonWords = (reason: LagReason, name: string, client: string): string => {
  switch (reason) {
    case 'waits-for-you':
      return `the new content waits for you: run \`${client} shell relock ${name}\``;
    case 'no-nix':
      return 'nix is not installed';
    case 'failed':
      return 'it could not be made, and it is tried again';
    case 'cannot-build':
      return 'it could not be built';
    case 'not-made':
      return 'it has not been made yet';
  }
};

/** A moment in words with its zone, in the machine's own zone unless a zone is given. */
export const momentWords = (at: Instant, zone?: string): string =>
  new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    ...(zone === undefined ? {} : { timeZone: zone }),
  }).format(new Date(at));

/** The line a ferret's start text carries while its shell's lock is behind. */
export const behindSentence = (
  name: string,
  lock: ShellLock,
  reason: LagReason,
  client: string,
  zone?: string,
): string =>
  `The shell "${name}" starts with its version of ${momentWords(lock.resolvedAt, zone)}; the newer one is not ready: ${reasonWords(reason, name, client)}.`;
