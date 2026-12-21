/**
 * How many ferrets may be spending a login, for the one question the idle Codex renewal asks: "is it SAFE to run a second
 * Codex on this `auth.json`?" Two processes on one file spend the same single-use refresh token (MEASURED in the P1 notes),
 * so every doubt answers "maybe" (`undefined`) and a "maybe" never renews.
 */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';

/**
 * Ferrets that are not stopped on `login`, plus those that STOPPED WITHOUT A RECORDED END (`cause` absent): such a record is
 * what a stop nobody confirmed (`kill_failed`: "its old pane may still be running") or a crash mid-write leaves behind.
 * `undefined` when the roster is not known whole (`rosterComplete` is not `true`, or the provider does not say).
 * `except` leaves ONE ferret out of the count: the renew-now door's reporter, the one ferret that may be on a Codex login whose
 * refresh it asks for (it already failed on it, and its own refresh is not running). A starting reporter still counts:
 * starting can outlive the credential hook's launch lease.
 *
 * GAP (declared): `FerretSummary` carries no `kill_failed` flag (that is the session document's), so a `kill_failed` record
 * that DOES carry an end `cause` is not seen here; closing it needs a core Ferrets field and is not done by this PR.
 */
export async function liveFerretsOn(
  api: Pick<FerretsApi, 'list' | 'rosterComplete'>,
  login: string,
  except?: string,
): Promise<number | undefined> {
  if ((await api.rosterComplete?.()) !== true) return undefined;
  const roster = await api.list();
  return roster.filter(
    ferret =>
      ferret.login === login &&
      (ferret.id !== except || ferret.state === 'starting') &&
      (ferret.state !== 'stopped' || ferret.cause === undefined),
  ).length;
}
