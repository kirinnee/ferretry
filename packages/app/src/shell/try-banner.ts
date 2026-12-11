import { HOSTED_APP_ORIGIN, TRY_INSTANCE, tryPullRequest } from '@ferretry/kernel/contract';

/** What the banner says, or `undefined` for no banner. */
export interface TryBanner {
  readonly pullRequest: number;
  readonly text: string;
}

/**
 * THE RED TEST-INSTANCE BANNER'S ONE RULE. It shows when THIS app is a try build (compiled define, on a try origin), or when the
 * daemon the app is connected to says on `GET /v1/health` that it is a try build. Otherwise nothing is drawn, so a normal install
 * never carries it: both facts are absent from every release and preview build.
 */
export function tryBanner(facts: {
  readonly appIsTry: boolean;
  readonly appOrigin: string;
  readonly daemonPullRequest: number | undefined;
}): TryBanner | undefined {
  const pullRequest = facts.appIsTry ? tryPullRequest(facts.appOrigin) : facts.daemonPullRequest;
  if (pullRequest === undefined) return undefined;
  return { pullRequest, text: `TEST INSTANCE · PR ${pullRequest}` };
}

/** The rule applied to THIS build's own facts. */
export const thisBuildTryBanner = (daemonPullRequest: number | undefined): TryBanner | undefined =>
  tryBanner({ appIsTry: TRY_INSTANCE, appOrigin: HOSTED_APP_ORIGIN, daemonPullRequest });
