/**
 * WHICH RUNTIMES NOBODY CHOSE (owner, 2026-12-22: "i didn't configure claude for GLM at all, why would it come up??"). Ferretry makes a
 * runtime by itself for a login that has none. Beside one the person added on the same login it is noise, so no surface lists it.
 */

import type { LoginView } from '@ferretry/plugin-logins/contract';
import type { RuntimeView } from '../../contract/index.ts';

type LoginRuntimes = Pick<LoginView, 'usedByDerived'>;

/** The names of the runtimes Ferretry made from a login by itself, as the logins say it. */
export const madeByFerretry = (logins: readonly LoginRuntimes[]): ReadonlySet<string> =>
  new Set(logins.flatMap(login => login.usedByDerived ?? []));

/** The made runtimes whose login also has one the person set up. `keep` is the machine's default: that one is in use. */
export const notChosen = (
  runtimes: readonly RuntimeView[],
  logins: readonly LoginRuntimes[],
  keep?: string | null,
): ReadonlySet<string> => {
  const made = madeByFerretry(logins);
  const setUp = new Set(runtimes.filter(runtime => !made.has(runtime.name)).map(runtime => runtime.credential.id));
  return new Set(
    runtimes
      .filter(runtime => made.has(runtime.name) && runtime.name !== keep && setUp.has(runtime.credential.id))
      .map(runtime => runtime.name),
  );
};
