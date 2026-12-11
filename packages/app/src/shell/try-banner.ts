import { HOSTED_APP_ORIGIN, TRY_INSTANCE, testInstanceKind, tryPullRequest } from '@ferretry/kernel/contract';

/** What the preview's banner says: the owner's 5.0 test install, which asks no passkey. */
export const PREVIEW_BANNER_TEXT = 'TEST INSTANCE · PREVIEW · no passkey';

/** What the banner says, or `undefined` for no banner. */
export interface TryBanner {
  /** The pull request of a try instance; `undefined` on the 5.0 preview. */
  readonly pullRequest: number | undefined;
  readonly text: string;
}

/**
 * THE RED TEST-INSTANCE BANNER'S ONE RULE. It shows when THIS app is a try build (compiled define, on a try origin), or when the
 * daemon the app is connected to says on `GET /v1/health` that it is a try build. Otherwise nothing is drawn, so a normal install
 * never carries it: both facts are absent from every release build.
 */
export function tryBanner(facts: {
  readonly appIsTry: boolean;
  readonly appOrigin: string;
  readonly daemonPullRequest: number | undefined;
}): TryBanner | undefined {
  if (facts.appIsTry && testInstanceKind(facts.appOrigin) === 'preview')
    return { pullRequest: undefined, text: PREVIEW_BANNER_TEXT };
  const pullRequest = facts.appIsTry ? tryPullRequest(facts.appOrigin) : facts.daemonPullRequest;
  if (pullRequest === undefined) return undefined;
  return { pullRequest, text: `TEST INSTANCE · PR ${pullRequest}` };
}

/** The rule applied to THIS build's own facts. */
export const thisBuildTryBanner = (daemonPullRequest: number | undefined): TryBanner | undefined =>
  tryBanner({ appIsTry: TRY_INSTANCE, appOrigin: HOSTED_APP_ORIGIN, daemonPullRequest });
