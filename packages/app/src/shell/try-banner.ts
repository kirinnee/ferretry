import type { TestInstanceKind } from '@ferretry/kernel/contract';

/** What the preview's banner says: the owner's 5.0 test install, which asks no passkey. */
export const PREVIEW_BANNER_TEXT = 'TEST INSTANCE · PREVIEW · no passkey';

/** What the banner says, or `undefined` for no banner. */
export interface TryBanner {
  /** The pull request of a try instance; `undefined` on the 5.0 preview. */
  readonly pullRequest: number | undefined;
  readonly text: string;
}

/** What the SELECTED daemon says about itself on `GET /v1/health`: the only source, because the app is one build for every machine. */
export interface TestInstanceFacts {
  /** `testInstance`: which kind of test build the daemon is; `undefined` for an ordinary daemon (or one that predates the field). */
  readonly kind: TestInstanceKind | undefined;
  /** `tryInstance`: the pull request a try daemon belongs to. */
  readonly pullRequest: number | undefined;
}

/**
 * THE RED TEST-INSTANCE BANNER'S ONE RULE. The app itself is never a test build (it is one bundle that serves every machine,
 * the owner's preview and a real install alike), so the banner is a fact of the MACHINE on screen: it shows when that daemon says,
 * on `GET /v1/health`, that it is a test instance. Otherwise nothing is drawn, so a normal install never carries it.
 */
export function tryBanner(facts: TestInstanceFacts): TryBanner | undefined {
  if (facts.kind === 'preview') return { pullRequest: undefined, text: PREVIEW_BANNER_TEXT };
  if (facts.pullRequest !== undefined)
    return { pullRequest: facts.pullRequest, text: `TEST INSTANCE · PR ${facts.pullRequest}` };
  // A daemon that says it is a try instance without a pull request still says it is a test instance.
  return facts.kind === 'try' ? { pullRequest: undefined, text: 'TEST INSTANCE' } : undefined;
}
