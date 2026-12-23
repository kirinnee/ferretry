/**
 * WHICH RUNTIMES NOBODY CHOSE (owner, 2026-12-22: "i didn't configure claude for GLM at all, why would it come up??"). Ferretry makes a
 * runtime by itself for a login that can run ferrets. That is a help while the login has no other; beside a tool the person set up
 * on the same login it is noise, so a surface leaves it out and offers it behind "Add another way".
 */

import type { LoginView } from '@ferretry/plugin-logins/contract';
import type { RuntimeView } from '../../contract/index.ts';

type LoginRuntimes = Pick<LoginView, 'usedByDerived'>;

/** The names of the runtimes Ferretry made from a login by itself, as the logins say it. */
export const madeByFerretry = (logins: readonly LoginRuntimes[]): ReadonlySet<string> =>
  new Set(logins.flatMap(login => login.usedByDerived ?? []));

/** The made runtimes whose login also has one the person set up. `keep` is a default that was saved: somebody chose that one. */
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
