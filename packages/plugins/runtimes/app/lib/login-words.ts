/**
 * A RUNTIME'S LOGIN BY ITS OWN NAME, with no tool in it. A login and the tools it runs in are two things, and a surface that says both
 * says them apart. The names are Logins' (`chipNames`), so the first page of a computer and these screens call one login one thing.
 */

import { type LoginView, chipNames } from '@ferretry/plugin-logins/contract';
import { type RuntimeView, runtimeToolName } from '../../contract/index.ts';

/** `who` is the account's email, given only when another login has the same name but for its number. */
export interface LoginWords {
  readonly name: string;
  readonly who?: string;
}

/** A login the logins' own list does not hold (not read yet, or gone): its key's list of models says whose it is. */
const unlisted = (runtime: RuntimeView): string =>
  runtime.credential.store === 'environment'
    ? (runtime.models?.catalog.label ?? 'API key')
    : `${runtimeToolName(runtime)} login`;

/** The words of every login these runtimes spend, by login id; with `all`, of every login there is. */
export const loginWords = (
  runtimes: readonly RuntimeView[],
  logins: readonly LoginView[],
  all = false,
): ReadonlyMap<string, LoginWords> => {
  const used = new Set(runtimes.map(runtime => runtime.credential.id));
  // A key whose provider the login itself does not say is still named by its list of models, not "API key".
  const catalogs = new Map(
    runtimes.flatMap(runtime =>
      runtime.models === undefined ? [] : [[runtime.credential.id as string, runtime.models.catalog.label] as const],
    ),
  );
  const names = chipNames(logins);
  const listed = logins.map((login, at) => {
    const catalog =
      login.label === undefined && login.environment?.preset === undefined ? catalogs.get(login.id) : undefined;
    return { login, name: login.store === 'environment' && catalog !== undefined ? catalog : (names[at] ?? login.id) };
  });
  const plain = (name: string): string => name.replace(/ \d+$/u, '');
  const twin = (login: LoginView, name: string): boolean =>
    listed.some(other => other.login.id !== login.id && plain(other.name) === plain(name));
  return new Map([
    ...runtimes.map(runtime => [runtime.credential.id, { name: unlisted(runtime) }] as const),
    ...listed
      .filter(({ login }) => all || used.has(login.id))
      .map(
        ({ login, name }) =>
          [
            login.id as string,
            { name, ...(login.email !== undefined && twin(login, name) ? { who: login.email } : {}) },
          ] as const,
      ),
  ]);
};
