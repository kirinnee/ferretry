import type { HarnessFacts } from './kinds/harness.ts';

/**
 * The provider API host a harness talks to (`api.anthropic.com`): the harness's OWN fact, so a connectivity test asks the host a
 * cut ferret used and no third service. A harness that names none has no test run for its ferrets.
 */
export interface HarnessApiHost {
  readonly apiHost?: string;
}

/** A harness's facts together with its provider host. */
export type HarnessFactsWithApiHost = HarnessFacts & HarnessApiHost;

/** The provider host a harness's facts name, or `undefined` (no facts, no host, or one that is not a plain host name). */
export function apiHostOf(facts: HarnessFacts | undefined): string | undefined {
  const host = (facts as HarnessApiHost | undefined)?.apiHost;
  return typeof host === 'string' && /^[a-z0-9.-]+$/u.test(host) ? host : undefined;
}
