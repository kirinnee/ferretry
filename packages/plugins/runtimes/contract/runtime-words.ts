/**
 * A RUNTIME IN ITS OWNER'S WORDS, the one set (owner, 2026-12-22: "just let us give name to the runtime ... it should just have the
 * name, and have a badge to say its harness"; 2026-12-25: "why does claude says 'claude . sign in'?"). A runtime is its name, its ONE
 * harness and the login that pays for it, said apart and the same way on every page: the list, New ferret, the chooser, the default,
 * its own page, Warden's choice, a project's defaults.
 *
 *   - **The name is the owner's**: the label of the runtime, else a name they typed. A name nobody typed is its login's, as Logins
 *     says it (`chipNames`: "Claude", "ChatGPT", "Claude · work", a key's provider).
 *   - **It never says HOW one signed in** ("Claude.ai sign-in", "signed in on this machine"): that reads as an order to sign in on a
 *     login that works. A sign-in that is truly missing is a STATE beside the name, never part of it.
 *   - **Two alike get a number** ("Claude", "Claude 2"); the account's email is the extra line (`who`), never inside the name.
 *   - **Worked out over EVERY runtime and login of the computer, then shown in part**, so a second login is "Claude 2" on every
 *     screen, whichever of them a screen shows.
 *   - **With the logins not read** the name comes from the runtime itself (its harness's account word and the login's own label):
 *     "Claude", never "Claude Code login" and never the stored name.
 *
 * Display only: what is stored, sent or compared stays the stored name. Pure: no filesystem, no clock.
 */
import { type NameableLogin, chipNames, LoginStoreSchema } from '@ferretry/plugin-logins/contract';
import { z } from 'zod';
import { suffixedRuntimeName } from './derived-name.ts';
import { harnessWords } from './harness-words.ts';
import { type NamedRuntime, isMachineMadeRuntimeName, runtimeToolName } from './display-name-parts.ts';

/** What the words read of a login: the fields `GET /v1/logins` carries for a name, and nothing else. Never a credential. */
export interface WordsLogin extends NameableLogin {
  readonly id: string;
  readonly email?: string | undefined;
}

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

/** `who` is the account's email, given only when another login has the same name but for its number. */
export interface LoginWordsOf {
  readonly name: string;
  readonly who?: string;
}

/** One row of `GET /v1/logins`, read loosely: what the words need, so one odd login costs only itself and a field Logins adds costs nothing. */
const LoginRowSchema = z.looseObject({
  id: z.string().min(1),
  harness: z.string().min(1),
  store: LoginStoreSchema,
  label: z.string().min(1).optional(),
  email: z.string().min(1).optional(),
  environment: z.looseObject({ preset: z.looseObject({ label: z.string().min(1) }).optional() }).optional(),
});

/** The logins out of a `GET /v1/logins` answer, each read on its own: a row that is not one is left out, the others stand. */
export const loginsFrom = (answer: unknown): readonly WordsLogin[] => {
  const rows = z.looseObject({ logins: z.array(z.unknown()) }).safeParse(answer);
  if (!rows.success) return [];
  return rows.data.logins.flatMap(row => {
    const parsed = LoginRowSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
};

/** The login a runtime spends, as far as the runtime itself says it: for a login the logins' own list does not hold (not read, refused, gone). */
const standIn = (runtime: NamedRuntime, catalog: string | undefined): WordsLogin => ({
  id: runtime.credential.id,
  // A tool Runtimes has no words for is named by its own display name, as its runtime says it.
  harness:
    harnessWords(runtime.harness) === undefined ? (runtime.harnessDisplayName ?? runtime.harness) : runtime.harness,
  store: runtime.credential.store,
  ...(runtime.credential.label === undefined ? {} : { label: runtime.credential.label }),
  ...(catalog === undefined ? {} : { environment: { preset: { label: catalog } } }),
});

/** The words of every login these runtimes spend, by login id; with `all`, of every login there is. */
export const loginWords = (
  runtimes: readonly NamedRuntime[],
  logins: readonly WordsLogin[] | undefined,
  all = false,
): ReadonlyMap<string, LoginWordsOf> => {
  const used = new Set(runtimes.map(runtime => runtime.credential.id));
  // A key whose provider the login itself does not say is still named by its list of models, not "API key".
  const catalogs = new Map(
    runtimes.flatMap(runtime =>
      runtime.models === undefined ? [] : [[runtime.credential.id as string, runtime.models.catalog.label] as const],
    ),
  );
  const listed = (logins ?? []).map(login => {
    const catalog =
      login.store === 'environment' && login.label === undefined && login.environment?.preset === undefined
        ? catalogs.get(login.id)
        : undefined;
    return catalog === undefined ? login : { ...login, environment: { preset: { label: catalog } } };
  });
  const known = new Set(listed.map(login => login.id));
  const stood = new Map<string, WordsLogin>();
  for (const runtime of runtimes)
    if (!known.has(runtime.credential.id) && !stood.has(runtime.credential.id))
      stood.set(runtime.credential.id, standIn(runtime, catalogs.get(runtime.credential.id)));
  // ONE pass over every login there is, so "Claude 2" is the same on every screen.
  // Logins' own list comes sorted by login id, so the ones it does not hold are numbered in that order too: a failed read cannot swap "Claude" and "Claude 2".
  const byId = (left: WordsLogin, right: WordsLogin): number => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  const pool = [...listed, ...[...stood.values()].sort(byId)];
  const names = chipNames(pool);
  const plain = (name: string): string => name.replace(/ \d+$/u, '');
  const entries = pool.map((login, at) => ({ login, name: names[at] ?? login.id }));
  const twin = (login: WordsLogin, name: string): boolean =>
    entries.some(other => other.login.id !== login.id && plain(other.name) === plain(name));
  return new Map(
    entries
      .filter(({ login }) => all || used.has(login.id))
      .map(
        ({ login, name }) =>
          [
            login.id,
            { name, ...(login.email !== undefined && twin(login, name) ? { who: login.email } : {}) },
          ] as const,
      ),
  );
};

/** A runtime Ferretry makes by itself for a login: its name is the login's id, or that id with the suffix made from it alone. */
const madeByFerretry = (runtime: NamedRuntime): boolean =>
  runtime.name === runtime.credential.id || runtime.name === suffixedRuntimeName(runtime.credential.id);

const given = (runtime: NamedRuntime): string | undefined =>
  runtime.label ?? (isMachineMadeRuntimeName(runtime) ? undefined : runtime.name);

/** The name, or the name with the first number that makes it free: "GLM", "GLM 2". */
const freeName = (name: string, taken: (name: string) => boolean): string => {
  if (!taken(name)) return name;
  let number = 2;
  while (taken(`${name} ${String(number)}`)) number += 1;
  return `${name} ${String(number)}`;
};

const fold = (name: string): string => name.trim().toLowerCase();

/**
 * The words of these runtimes, by stored name. `all`: the machine's EVERY runtime (pass it whenever `runtimes` is only the part a screen
 * shows): the numbers come from the whole, so a runtime is called the same on every screen. `logins`: the logins' list, or none read.
 */
export const runtimeWords = (
  runtimes: readonly NamedRuntime[],
  logins: readonly WordsLogin[] | undefined,
  all: readonly NamedRuntime[] = runtimes,
): ReadonlyMap<string, RuntimeWords> => {
  const names = loginWords(all, logins);
  const loginOf = (runtime: NamedRuntime): string => names.get(runtime.credential.id)?.name ?? runtime.credential.id;
  const called = new Map<string, string>();
  const used = new Set<string>();
  const call = (runtime: NamedRuntime, name: string): void => {
    called.set(runtime.name, name);
    used.add(fold(name));
  };
  // Over every runtime, in the machine's own order, then the part that is shown.
  for (const runtime of all) {
    const name = given(runtime);
    if (name !== undefined) call(runtime, name);
  }
  // A name nobody typed is its login's, and gives way to one that is taken: each login's first runtime before any login's second.
  // One Ferretry made by itself (it may be one nobody sees) gives way to another on the same login, so the one a person set up keeps the plain name.
  const unnamed = all
    .filter(runtime => !called.has(runtime.name))
    .sort((left, right) => Number(madeByFerretry(left)) - Number(madeByFerretry(right)));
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
