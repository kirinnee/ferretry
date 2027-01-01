/**
 * WHERE A KEPT ANSWER MAY REST (docs/security/kept-answers.md). A screen that shows its last answer at the press asks by route, and the route
 * alone decides:
 *
 * - `device`: sealed with the held reads, so it is there after the app was closed;
 * - `page`: in this page's memory and nowhere else. A route the manifest marks `noStore`, and the families whose answers name logins, files
 *   of the configuration or tools with an account behind them;
 * - `never`: what carries or gates a secret, a right or a yes, and what shows a live screen. It is asked for at every press.
 *
 * Only a `GET` is ever kept.
 */
import { parseRouteKey } from '@ferretry/kernel/contract';
import { NEVER_HELD } from '../client/held-routes.ts';

export type KeptPlace = 'device' | 'page' | 'never';

/** Families never written to the device that a page may still hold while it lives, as the screen that shows them does. */
const PAGE_ONLY: ReadonlySet<string> = new Set(['logins', 'accounts', 'git-accounts', 'config', 'mcp']);
/** Which servers are signed in, until when and with what name: a line of the servers' page, as of the logins'. No token is in it. */
const SERVER_SIGN_INS = '/v1/mcp/auth';
/** What a person said yes to: a list of approvals is asked for at every press. */
const APPROVALS: ReadonlySet<string> = new Set(['trust']);

export function keptPlaceOf(route: string, noStore: boolean): KeptPlace {
  let parsed: { readonly method: string; readonly path: string };
  try {
    parsed = parseRouteKey(route);
  } catch {
    return 'never';
  }
  if (parsed.method !== 'GET') return 'never';
  const [version, ...places] = parsed.path.split('/').filter(segment => segment !== '');
  if (version !== 'v1' || places.length === 0) return 'never';
  if (parsed.path === SERVER_SIGN_INS) return 'page';
  // Every part of the address counts, not the first alone: a ferret's own terminals and servers are under `/v1/ferrets/:ferretId/…`.
  if (places.some(place => APPROVALS.has(place))) return 'never';
  const named = places.filter(place => NEVER_HELD.includes(place));
  if (named.some(place => !PAGE_ONLY.has(place))) return 'never';
  return noStore || named.length > 0 ? 'page' : 'device';
}
