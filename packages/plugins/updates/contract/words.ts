import type { Word } from '@ferretry/kernel/contract';
import type { UpdateCheck } from './view.ts';
import { majorOfVersion } from './version.ts';

/** Updates' glossary entries (§2.3). */
export const UPDATES_WORDS = [
  { word: 'update', means: 'moving a daemon to a newer release', insteadOf: ['upgrade'] },
  { word: 'behind', means: 'a daemon older than the app', insteadOf: ['out of date', 'skew'] },
] as const satisfies readonly Word[];

/**
 * The ONE sentence for a release list that was read well and holds releases, none of the running major: a build of a
 * major that has no release yet (a test build). The number comes from the running version; "found" because only the
 * newest releases are read. It is a failed check with this reason, never a new check state.
 */
export const noReleaseYetSentence = (current: string): string =>
  `No ${String(majorOfVersion(current) ?? current)}.x release found yet. This looks like a test build.`;

/** Whether a failed check's `reason` is {@link noReleaseYetSentence} for this running version: the daemon, the app and `fy` all ask this. */
export const isNoReleaseYetReason = (reason: string, current: string): boolean =>
  reason === noReleaseYetSentence(current);

/** Whether a check is "no release yet": that reason and no earlier good answer (with one, the view stays as it was). */
export const isNoReleaseYet = (view: { readonly current: string; readonly check: UpdateCheck }): boolean =>
  view.check.state === 'failed' &&
  view.check.lastKnown === undefined &&
  isNoReleaseYetReason(view.check.reason, view.current);
