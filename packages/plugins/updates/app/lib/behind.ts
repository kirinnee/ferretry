/**
 * What the app says of a daemon that is behind, and the request each button sends. Pure: the views draw it.
 * The daemon decides what is behind (`available`); the app compares only its own build with the machine's.
 */
import type { BuildStanding } from '@ferretry/app';
import type { LosingFerret } from '@ferretry/std';
import {
  type DaemonUpdateStartRequest,
  type DaemonUpdateView,
  DAEMON_UPDATE_CODES,
  compareVersions,
  isNoReleaseYet,
  knownLatestRelease,
  noReleaseYetSentence,
} from '../../contract/index.ts';

/** The one line the notice shows, or `undefined` when there is nothing to say. */
export function behindSentence(view: DaemonUpdateView): string | undefined {
  if (view.previewBehind === true) return 'A newer version of the preview is there.';
  const latest = knownLatestRelease(view.check);
  if (!view.available || latest === undefined) return undefined;
  return `This daemon is behind: ${view.current} runs, ${latest.version} is out.`;
}

/** What the update buttons offer for this view. */
export type UpdateOffer =
  | { readonly kind: 'none' }
  | { readonly kind: 'busy'; readonly sentence: string }
  | {
      readonly kind: 'steps';
      readonly explanation: string;
      readonly steps: readonly { command: string; note?: string }[];
    }
  | {
      readonly kind: 'update';
      readonly target: string;
      readonly midTurn: number;
      /** The running ferrets a restart would cut in their answer; absent when this computer does not say. */
      readonly losing?: readonly LosingFerret[];
    };

export function updateOffer(view: DaemonUpdateView): UpdateOffer {
  const latest = knownLatestRelease(view.check);
  if (view.job?.state === 'running') return { kind: 'busy', sentence: `Updating to ${view.job.target}.` };
  if (view.job?.state === 'waiting-for-idle')
    return { kind: 'busy', sentence: `Waiting for no ferret to be mid-turn, then updating to ${view.job.target}.` };
  if (!view.available || latest === undefined) return { kind: 'none' };
  if (view.plan.kind !== 'self') return { kind: 'steps', explanation: view.plan.explanation, steps: view.plan.steps };
  return {
    kind: 'update',
    target: latest.version,
    midTurn: view.midTurn,
    ...(view.losing === undefined ? {} : { losing: view.losing }),
  };
}

export const updateRequest = (target: string, when: DaemonUpdateStartRequest['when']): DaemonUpdateStartRequest => ({
  target,
  when,
});

/** The sentence for a refusal code the update routes answer with. */
export function refusalSentence(code: string | undefined, fallback: string): string {
  switch (code) {
    case DAEMON_UPDATE_CODES.inProgress:
      return 'An update is already on its way.';
    case DAEMON_UPDATE_CODES.notAvailable:
      return 'There is no newer release to update to.';
    case DAEMON_UPDATE_CODES.notSelfUpdatable:
      return 'This daemon cannot update itself; follow the steps shown.';
    case DAEMON_UPDATE_CODES.staleTarget:
      return 'A newer release came out while you were looking; refresh and try again.';
    default:
      return fallback;
  }
}

/**
 * The sentence under "Running …": behind, up to date, or — honestly — that nobody could say. "Up to date" is a claim
 * about the newest release, so it is made only when a check (this one or the last good one) actually knew the latest;
 * a daemon that has never checked, or whose only check failed, says that instead.
 */
export function headlineSentence(view: DaemonUpdateView): string {
  const behind = behindSentence(view);
  if (behind !== undefined) return behind;
  // On the preview only the preview is asked about: what the list of releases says is about other builds.
  if (view.previewBehind === false) return 'This computer has the newest version of the preview.';
  if (view.previewBehind === null) return 'Could not see yet whether a newer version of the preview is there.';
  const { check } = view;
  if (check.state === 'never') return 'This computer has not looked for a newer version yet.';
  if (isNoReleaseYet(view)) return noReleaseYetSentence(view.current);
  if (check.state === 'failed') {
    return check.lastKnown === undefined
      ? `The last check for a newer release failed (${check.reason}), so this daemon may not be up to date.`
      : `This daemon is up to date as of the last good check; the newest check failed (${check.reason}).`;
  }
  return 'This daemon is up to date.';
}

/** How the build running in this browser stands against the installed machine. */
export type AppStanding =
  | { readonly kind: 'matches' }
  | { readonly kind: 'newer' }
  | { readonly kind: 'older' }
  | { readonly kind: 'unknown'; readonly why: 'no-build' | 'unreadable' };

/**
 * How the build in this browser stands against the machine. The direction is the stop page's own compare
 * (`BuildStanding.remedy`, from the app's `remedyFor`), never a rule of this plugin's: same version, newer stamp is
 * "newer", and an app and a machine that are the very same build "match". Only when neither side carries a stamp and
 * the versions are equal can nothing say which is older, so that case reads as the same version, as it always did.
 */
export function appStanding(
  appVersion: string | undefined,
  machineVersion: string,
  standing: BuildStanding | undefined,
): AppStanding {
  if (appVersion === undefined) return { kind: 'unknown', why: 'no-build' };
  if (standing === undefined || compareVersions(appVersion, machineVersion) === undefined)
    return { kind: 'unknown', why: 'unreadable' };
  if (standing.unstamped && compareVersions(appVersion, machineVersion) === 0) return { kind: 'matches' };
  switch (standing.remedy) {
    case 'same-build':
      return { kind: 'matches' };
    case 'update-daemon':
      return { kind: 'newer' };
    case 'reload-app':
      return { kind: 'older' };
  }
}

/** The badge and the sentence for one standing: what to do when the two differ. */
export function appStandingWords(standing: AppStanding): {
  readonly tone: 'ok' | 'warn' | 'pend';
  readonly text: string;
  readonly hint: string;
} {
  switch (standing.kind) {
    case 'matches':
      return { tone: 'ok', text: 'Matches this machine', hint: 'This app and the machine run the same version.' };
    case 'newer':
      return {
        tone: 'warn',
        text: 'Newer than this machine',
        hint: 'Update the machine so it matches this app.',
      };
    case 'older':
      return {
        tone: 'warn',
        text: 'Older than this machine',
        hint: 'Reload to get the app that matches this machine.',
      };
    case 'unknown':
      return standing.why === 'no-build'
        ? { tone: 'pend', text: 'Unknown', hint: 'This page did not say which build it runs.' }
        : {
            tone: 'pend',
            text: 'Cannot compare',
            hint: 'This build’s version is not one the machine’s can be compared with.',
          };
  }
}
