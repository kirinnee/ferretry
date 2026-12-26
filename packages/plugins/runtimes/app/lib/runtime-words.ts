/**
 * A RUNTIME IN ITS OWNER'S WORDS (owner, 2026-12-22: "just let us give name to the runtime ... it should just have the name, and have a
 * badge to say its harness"). A runtime is its name, its ONE harness and the login that pays for it, said apart and the same way on
 * every page: the list, New ferret, the default, its own page, a profile's.
 */

import type { LoginView } from '@ferretry/plugin-logins/contract';
import { type RuntimeView, isMachineMadeRuntimeName, runtimeToolName } from '../../contract/index.ts';
import { loginWords } from './login-words.ts';

export interface RuntimeWords {
  /** The name its owner gave it, else its login's name. No two runtimes of a machine share one. */
  readonly name: string;
  /** "Claude Code", "OpenCode". */
  readonly harness: string;
  /** The login that pays: "GLM / Z.ai", "Claude 2". */
  readonly login: string;
  /** Whose account it is, given only when another login has the same name but for its number. */
  readonly who?: string;
}

const given = (runtime: RuntimeView): string | undefined =>
  runtime.label ?? (isMachineMadeRuntimeName(runtime) ? undefined : runtime.name);

/** The name, or the name with the first number that makes it free: "GLM", "GLM 2". */
const freeName = (name: string, taken: (name: string) => boolean): string => {
  if (!taken(name)) return name;
  let number = 2;
  while (taken(`${name} ${String(number)}`)) number += 1;
  return `${name} ${String(number)}`;
};

const fold = (name: string): string => name.trim().toLowerCase();

/** The words of these runtimes, by stored name. `all`: the machine's every runtime, when a hidden one still says whose key a login is. */
export const runtimeWords = (
  runtimes: readonly RuntimeView[],
  logins: readonly LoginView[],
  all: readonly RuntimeView[] = runtimes,
): ReadonlyMap<string, RuntimeWords> => {
  const names = loginWords(all, logins);
  const loginOf = (runtime: RuntimeView): string => names.get(runtime.credential.id)?.name ?? runtime.credential.id;
  const called = new Map<string, string>();
  const used = new Set<string>();
  const call = (runtime: RuntimeView, name: string): void => {
    called.set(runtime.name, name);
    used.add(fold(name));
  };
  for (const runtime of runtimes) {
    const name = given(runtime);
    if (name !== undefined) call(runtime, name);
  }
  // A name nobody typed is its login's, and gives way to one that is taken: each login's first runtime before any login's second.
  const unnamed = runtimes.filter(runtime => !called.has(runtime.name));
  for (const runtime of unnamed) if (!used.has(fold(loginOf(runtime)))) call(runtime, loginOf(runtime));
  for (const runtime of unnamed)
    if (!called.has(runtime.name))
      call(
        runtime,
        freeName(loginOf(runtime), name => used.has(fold(name))),
      );
  return new Map(
    runtimes.map(runtime => {
      const who = names.get(runtime.credential.id)?.who;
      return [
        runtime.name,
        {
          name: called.get(runtime.name) ?? runtime.name,
          harness: runtimeToolName(runtime),
          login: loginOf(runtime),
          ...(who === undefined ? {} : { who }),
        },
      ];
    }),
  );
};

/** One runtime's name out of them; its stored name when they do not hold it. */
export const nameIn = (words: ReadonlyMap<string, RuntimeWords>, name: string): string => words.get(name)?.name ?? name;

/** Whether another runtime already shows this name. */
export const nameTaken = (words: ReadonlyMap<string, RuntimeWords>, name: string, except?: string): boolean =>
  [...words].some(([stored, each]) => stored !== except && fold(each.name) === fold(name));

/** The name a new runtime is offered: its login's, with a number when that is taken. The badge says the harness, so the name does not. */
export const freshName = (words: ReadonlyMap<string, RuntimeWords>, login: string): string =>
  freeName(login, name => nameTaken(words, name));
