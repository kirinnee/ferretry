import { type Place, placeHosts } from './accounts.ts';
import { RECIPE_HOSTS_MAX, RecipeOriginSchema } from './login-recipes.ts';

/**
 * A RECIPE IS BOUND TO ITS EXACT HOSTS (W1-15, design "The recipe, step by step"). Every step of a recipe runs only where
 * the live page's top-level origin AND its frame's origin are one of the recipe's hosts, each an origin (scheme, host,
 * port) compared as the same string: no wildcard, no parent domain, no subdomain, and a redirect is judged where it lands.
 *
 * The hosts are what the owner approved. Adding one is a loosening, so it rides the same road as a ferret-written recipe:
 * a proposal the owner approves, never an auto-apply. A recipe saved before hosts existed carries none, so its hosts are
 * what its place already names ({@link placeHosts}); a place whose hosts cannot be written as exact origins binds nothing
 * and the recipe NEEDS APPROVAL: it stops at its first step, it is never widened to fit.
 */

/** What a sign-in's recipe may run on. `derived`: read off the place of a recipe saved before hosts existed. */
export type RecipeBinding =
  | { readonly kind: 'bound'; readonly hosts: readonly string[]; readonly derived: boolean }
  | { readonly kind: 'needs-approval' };

/** The origin a place host (`host[:port]`) spells over https, exactly as written; nothing when it is not a plain web host. */
export function originOfPlaceHost(host: string): string | undefined {
  try {
    const url = new URL(`https://${host}`);
    // `url.host` drops a default port and lowercases: a spelling that changes is not the host the owner saved.
    return url.host === host && RecipeOriginSchema.safeParse(url.origin).success ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/** The hosts a place names as exact origins; nothing when it names none or any cannot be written as one (fail closed). */
function derivedHosts(place: Place): readonly string[] | undefined {
  if (place.kind !== 'site') return undefined;
  const origins = placeHosts(place).map(originOfPlaceHost);
  if (origins.length === 0 || origins.some(origin => origin === undefined)) return undefined;
  const hosts = [...new Set(origins as string[])];
  return hosts.length > RECIPE_HOSTS_MAX ? undefined : hosts;
}

/** The hosts a sign-in's recipe is bound to: what was approved, else what its place names, else none (needs approval). */
export function recipeBinding(signIn: {
  readonly place: Place;
  readonly recipeHosts?: readonly string[] | undefined;
}): RecipeBinding {
  if (signIn.recipeHosts !== undefined) return { kind: 'bound', hosts: signIn.recipeHosts, derived: false };
  const hosts = derivedHosts(signIn.place);
  return hosts === undefined ? { kind: 'needs-approval' } : { kind: 'bound', hosts, derived: true };
}

/** Whether approving `proposed` would bind a host the recipe is not bound to now: a loosening the owner must approve. */
export function addsHosts(binding: RecipeBinding, proposed: readonly string[] | undefined): boolean {
  if (proposed === undefined) return false;
  return binding.kind === 'needs-approval' || proposed.some(host => !binding.hosts.includes(host));
}
