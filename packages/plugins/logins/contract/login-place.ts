/**
 * WHERE A LOGIN SENDS ITS KEY BY ITSELF, for a harness that asks whether an address of a profile may count beside it. ONE ADDRESS, ONE
 * KEY: what leaves is one pair, the login's or the profile's, never the key of one at the address of the other.
 *
 *   - `signed-in`: a person's account, a one-year token too. It belongs to its maker.
 *   - `own-address`: a login of variables that names its address.
 *   - `open`: a key and no address, among variables or in a sign-in's store. An address of the profile counts beside it: that is how a
 *     gateway is set up.
 *   - `nobody`: a sign-in's store with nothing in it. A person may still sign in, so an address counts only with a key of its own.
 *   - `unclear`: a store nobody can read. Where the answer would be another one for a key than for an account, nothing is started.
 *
 * Each harness says which of its names are an address or a key (`LoginPlaceRule`). Names and kinds only, never a value.
 */
import type { EnvironmentLoginTemplate } from './wire.ts';

export type LoginPlace = 'signed-in' | 'own-address' | 'open' | 'nobody' | 'unclear';

/** What a sign-in's store holds. A word and never a value (`LoginsApi.signInKinds`). */
export type StoreKind = 'key' | 'account' | 'none' | 'unclear';

const PLACE_OF: Readonly<Record<StoreKind, LoginPlace>> = {
  key: 'open',
  account: 'signed-in',
  none: 'nobody',
  unclear: 'unclear',
};

/** Where a sign-in with this in its store sends it by itself. A store nobody answered for is one nobody can read. */
export const placeOfStore = (kind: StoreKind | undefined): LoginPlace => PLACE_OF[kind ?? 'unclear'];

/** The place, and the address when a signed-in login names one itself: its harness is sent there. */
export interface LoginStanding {
  readonly place: LoginPlace;
  readonly address?: string | undefined;
}

/** {@link LoginStanding} of a launch: an unclear place names its login, for the refusal. */
export type LaunchStanding =
  | (LoginStanding & { readonly place: Exclude<LoginPlace, 'unclear'> })
  | { readonly place: 'unclear'; readonly address?: undefined; readonly login: string };

/** Why nothing is started where the place is unclear and it matters, with the two ways out. */
export const unclearSentence = (login: string): string =>
  `Ferretry cannot tell what login "${login}" is signed in with, and this profile sends it to another address. Put the address on the login, or, if its sign-in file is damaged, sign in to it again.`;

/** What a login of variables gives one harness: its variables, and whether it brings a provider of its own. */
export interface GivenByLogin {
  readonly env: Readonly<Record<string, string>>;
  readonly hasProvider: boolean;
}

type Templates = Extract<EnvironmentLoginTemplate, { readonly kind: 'templates' }>;

/** How one harness reads a login. */
export interface LoginPlaceRule {
  /** The part of a login that is written for this harness alone. */
  readonly half: (template: Templates) => Templates['claude'];
  /** `signed-in` when the login gives this harness no key of its own. */
  readonly place: (given: GivenByLogin) => LoginPlace;
}

/** The names of the variables that are not blank. */
export const filledNames = (env: Readonly<Record<string, string>>): readonly string[] =>
  Object.keys(env).filter(name => (env[name] as string).trim() !== '');

/**
 * What the login `id` is for one harness, from the templates Logins publishes. A login no template names is signed in, and its store says
 * the rest; a ferret with no login uses the sign-in its tool finds. A withheld one cannot be read, so nothing counts beside it.
 */
function loginPlace(
  templates: readonly EnvironmentLoginTemplate[],
  kinds: Readonly<Record<string, StoreKind>>,
  id: string | undefined,
  rule: LoginPlaceRule,
): LoginPlace {
  if (id === undefined) return 'signed-in';
  const template = templates.find(candidate => candidate.id === id);
  if (template === undefined) return placeOfStore(kinds[id]);
  if (template.kind === 'withheld') return 'own-address';
  const own = rule.half(template);
  return rule.place({
    env: { ...template.env, ...own?.env },
    hasProvider: (own?.codexProvider ?? template.codexProvider) !== undefined,
  });
}

/** What the place is read from: the templates of Logins, and the login of a runtime for a ferret that names none. */
export interface LoginPlaceSources {
  readonly logins:
    | {
        readonly environmentTemplates: () => Promise<readonly EnvironmentLoginTemplate[]>;
        readonly signInAddresses: () => Promise<Readonly<Record<string, string>>>;
        readonly signInKinds: () => Promise<Readonly<Record<string, StoreKind>>>;
      }
    | undefined;
  readonly runtimes:
    | {
        readonly catalog: () => Promise<
          readonly { readonly id: string; readonly name: string; readonly credential: { readonly id: string } }[]
        >;
      }
    | undefined;
}

/**
 * The standing of the login a launch runs on, read now: the one it names, else its runtime's. An answer that fails is `own-address`, the
 * narrowest: nothing of the profile then counts beside a login nobody could read, or beside the login of a runtime nobody finds.
 */
export async function launchStanding(
  { logins, runtimes }: LoginPlaceSources,
  { login, runtime }: { readonly login?: string | undefined; readonly runtime?: string | undefined },
  rule: LoginPlaceRule,
): Promise<LaunchStanding> {
  if (logins === undefined) return { place: 'signed-in' };
  try {
    const [templates, addresses, kinds] = await Promise.all([
      logins.environmentTemplates(),
      logins.signInAddresses(),
      logins.signInKinds(),
    ]);
    const views = login === undefined && runtime !== undefined ? await runtimes?.catalog() : undefined;
    const id = login ?? views?.find(view => view.id === runtime || view.name === runtime)?.credential.id;
    if (id === undefined && runtime !== undefined) return { place: 'own-address' };
    const address = id === undefined ? undefined : addresses[id];
    if (address !== undefined) return { place: 'own-address', address };
    const place = loginPlace(templates, kinds, id, rule);
    return place === 'unclear' ? { place, login: id as string } : { place };
  } catch {
    return { place: 'own-address' };
  }
}
