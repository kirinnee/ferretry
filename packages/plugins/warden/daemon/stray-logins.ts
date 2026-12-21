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
import { type WardenFleetSession, WatchedDialogSchema } from './lib/index.ts';
import type { FleetCredentialView } from './lib/foreign-pack.ts';
import type { StraySignal, StrayTarget } from './lib/stray-logins.ts';

interface TargetReads {
  readonly ferrets: Pick<FerretsApi, 'get' | 'prompt'>;
  readonly logins: () => Pick<LoginFactsApi, 'list'> | undefined;
  readonly runtimes: () => Pick<RuntimesApi, 'catalog'> | undefined;
}

/** A current live target still showing a login failure; an absent or unreadable prompt cannot authorize renewal. */
export async function currentStrayTarget(deps: TargetReads, id: string): Promise<StrayTarget | undefined> {
  const logins = deps.logins();
  if (logins === undefined) return undefined;
  const catalog = (await deps.runtimes()?.catalog()) ?? [];
  const ferret = await deps.ferrets.get(id as FerretId);
  if (ferret?.id !== id || !['starting', 'working', 'idle'].includes(ferret.state)) return undefined;
  const login = ferret.login ?? catalog.find(runtime => runtime.name === ferret.runtime)?.credential.id;
  if (login === undefined) return undefined;
  const prompt = await deps.ferrets.prompt?.(id as FerretId).catch(() => undefined);
  const screen = WatchedDialogSchema.safeParse(prompt?.dialog);
  if (!screen.success || screen.data.kind !== 'login-ended') return undefined;
  // The prompt read can wait while the lifecycle, login or counter changes. Read facts again after it settles.
  const rows = (await logins.list()).logins as readonly FleetCredentialView[];
  const currentCatalog = (await deps.runtimes()?.catalog()) ?? [];
  const current = await deps.ferrets.get(id as FerretId);
  if (current?.id !== id || !['starting', 'working', 'idle'].includes(current.state)) return undefined;
  const currentLogin = current.login ?? currentCatalog.find(runtime => runtime.name === current.runtime)?.credential.id;
  if (currentLogin !== login) return undefined;
  const row = rows.find(candidate => candidate.id === login);
  return row === undefined
    ? undefined
    : { login: row.id, ...(row.signInCounter === undefined ? {} : { signIn: row.signInCounter }) };
}

/** Only a successful complete Logins list proves removal. An unavailable inventory retains deduplication. */
export async function knownStrayLogins(logins: LoginFactsApi | undefined): Promise<ReadonlySet<string> | undefined> {
  if (logins === undefined) return undefined;
  return await logins
    .list()
    .then(result => new Set((result.logins as readonly FleetCredentialView[]).map(row => row.id)))
    .catch(() => undefined);
}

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
      return row === undefined
        ? []
        : [
            {
              ferret: sessionId,
              login: row.id,
              ...(row.signInCounter === undefined ? {} : { signIn: row.signInCounter }),
            },
          ];
    }),
  );
  return signals.flat();
}
