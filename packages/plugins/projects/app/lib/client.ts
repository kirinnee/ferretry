import type { PluginClient } from '@ferretry/kernel/manifest';

/** The generated per-daemon client, narrowed to what Projects' views use: calls (the guard is the client's own) and, where the shell gives it, the daemon's events. */
export type ProjectsClient = Pick<PluginClient, 'call'> & Partial<Pick<PluginClient, 'subscribe'>>;

/** A client that has no handler for a call fails with `no route GET /v1/...`: a route name is for developers, not for a person. */
const UNSERVED_ROUTE = /^no route [A-Z]+ \S+$/u;
export const UNSERVED_SENTENCE = 'This machine did not answer that.';

/** The sentence a thrown thing says; a refusal is shown as the daemon worded it, never paraphrased, and a missing route never as a route. */
export const reasonOf = (cause: unknown): string => {
  const said = cause instanceof Error ? cause.message : String(cause);
  return UNSERVED_ROUTE.test(said) ? UNSERVED_SENTENCE : said;
};
