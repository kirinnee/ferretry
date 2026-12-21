/**
 * The stray-login catcher's reads: which ferrets show a login failure now, on which login and sign-in, and Logins' renew-now.
 *
 * The failure is the `login-ended` screen Ferrets already recorded (the same read the dialog look makes). GAP(warden): a
 * Codex turn that fails with the transcript code `LOGIN_ENDED_CODE` reaches Logins only (`LoginKind.hintEnded`); no port
 * the Warden reads carries it, so that failure is not caught here.
 */
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { LoginFactsApi } from '../contract/others.ts';
import { ferretInventory } from './dialogs.ts';
import type { WardenFleetSession } from './lib/index.ts';
import type { FleetCredentialView } from './lib/foreign-pack.ts';
import type { StraySignal } from './lib/stray-logins.ts';

/** Logins' renew-now as its outcome word, or `undefined` while Logins is off or offers none. */
export const loginRenewer = (logins: () => LoginFactsApi | undefined) => () => {
  const port = logins();
  if (port?.renewNow === undefined) return undefined;
  return async (login: string, reporter: string): Promise<string> =>
    (await port.renewNow!(login, { reporter })).outcome;
};

/** A stopped ferret, one on no login and one on a login Logins does not list are not failures anything can be done for. */
export async function failingLogins(deps: {
  readonly ferrets: Pick<FerretsApi, 'prompt' | 'get'>;
  readonly fleet: () => Promise<readonly WardenFleetSession[]>;
  readonly logins: () => Pick<LoginFactsApi, 'list'> | undefined;
  readonly runtimes: () => Pick<RuntimesApi, 'catalog'> | undefined;
}): Promise<readonly StraySignal[]> {
  const { dialogs } = await ferretInventory(deps.ferrets, deps.fleet);
  const ended = dialogs.filter(watched => watched.dialog.kind === 'login-ended');
  const logins = deps.logins();
  if (ended.length === 0 || logins === undefined) return [];
  const rows = (await logins.list()).logins as readonly FleetCredentialView[];
  const catalog = (await deps.runtimes()?.catalog()) ?? [];
  const signals = await Promise.all(
    ended.map(async ({ sessionId }): Promise<readonly StraySignal[]> => {
      const ferret = await deps.ferrets.get(sessionId as FerretId);
      if (ferret === undefined || ferret.state === 'stopped') return [];
      const login = ferret.login ?? catalog.find(runtime => runtime.name === ferret.runtime)?.credential.id;
      const row = rows.find(candidate => candidate.id === login);
      return row === undefined ? [] : [{ ferret: sessionId, login: row.id, signIn: row.signInCounter ?? 0 }];
    }),
  );
  return signals.flat();
}
