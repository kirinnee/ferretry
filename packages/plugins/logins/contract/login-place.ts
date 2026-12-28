/**
 * WHERE A LOGIN SENDS ITS KEY BY ITSELF, for a harness that asks whether an address of a profile may count beside it. ONE ADDRESS, ONE
 * KEY: what leaves is one pair, the login's or the profile's, never the key of one at the address of the other.
 *
 *   - `signed-in`: a person's account, a one-year token too. It belongs to its maker.
 *   - `own-address`: a login of variables that names its address.
 *   - `open`: a login of variables that names none. An address of the profile counts beside it: that is how a gateway is set up.
 *
 * Each harness says which of its names are an address or a key (`LoginPlaceRule`). Names and kinds only, never a value.
 */
import type { EnvironmentLoginTemplate } from './wire.ts';

export type LoginPlace = 'signed-in' | 'own-address' | 'open';

/** The place, and the address when a signed-in login names one itself: its harness is sent there. */
export interface LoginStanding {
  readonly place: LoginPlace;
  readonly address?: string | undefined;
}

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
 * What the login `id` is for one harness, from the templates Logins publishes. A login no template names is signed in, and so is a
 * ferret with none: its tool uses the sign-in it finds. A withheld one cannot be read, so nothing counts beside it.
 */
function loginPlace(
  templates: readonly EnvironmentLoginTemplate[],
  id: string | undefined,
  rule: LoginPlaceRule,
): LoginPlace {
  const template = templates.find(candidate => candidate.id === id);
  if (template === undefined) return 'signed-in';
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
): Promise<LoginStanding> {
  if (logins === undefined) return { place: 'signed-in' };
  try {
    const [templates, addresses] = await Promise.all([logins.environmentTemplates(), logins.signInAddresses()]);
    const views = login === undefined && runtime !== undefined ? await runtimes?.catalog() : undefined;
    const id = login ?? views?.find(view => view.id === runtime || view.name === runtime)?.credential.id;
    if (id === undefined && runtime !== undefined) return { place: 'own-address' };
    const address = id === undefined ? undefined : addresses[id];
    return address === undefined ? { place: loginPlace(templates, id, rule) } : { place: 'own-address', address };
  } catch {
    return { place: 'own-address' };
  }
}
