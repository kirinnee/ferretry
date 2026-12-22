/**
 * THE NAME A KEY COPIED OFF A PAGE IS USUALLY SAVED AS (docs/secure-copy.md › Suggested names).
 *
 * A small table from the site the key was copied from (the daemon's own sighting of the page, never the ferret's words) to
 * the variable name that site's tooling reads. It is a SUGGESTION: it fills the name when the ferret gave none, it never
 * travels with the value, and the machine still checks the name's shape (`SecretNameSchema`) before it is used.
 *
 * Pure: a host in, a name or nothing out. A site is matched by its host or any host under it (`platform.openai.com`
 * and `www.github.com` both match), never by a substring, so `notgithub.com` matches nothing.
 */
const SUGGESTED_NAMES: Readonly<Record<string, string>> = {
  'platform.openai.com': 'OPENAI_API_KEY',
  'vercel.com': 'VERCEL_TOKEN',
  'github.com': 'GITHUB_TOKEN',
  'gitlab.com': 'GITLAB_TOKEN',
  'cloudflare.com': 'CLOUDFLARE_API_TOKEN',
  'supabase.com': 'SUPABASE_ACCESS_TOKEN',
  'stripe.com': 'STRIPE_API_KEY',
  'npmjs.com': 'NPM_TOKEN',
  'netlify.com': 'NETLIFY_AUTH_TOKEN',
  'fly.io': 'FLY_API_TOKEN',
  'huggingface.co': 'HF_TOKEN',
  'replicate.com': 'REPLICATE_API_TOKEN',
  'sentry.io': 'SENTRY_AUTH_TOKEN',
};

/** The host of a copy's origin (`scheme://host[:port]`), or nothing when it is not one. */
export function hostOfOrigin(origin: string | undefined): string | undefined {
  if (origin === undefined) return undefined;
  try {
    return new URL(origin).hostname.toLowerCase() || undefined;
  } catch {
    return undefined;
  }
}

/** The name suggested for a copy from `origin`, or nothing when the table does not know the site (a command copy has none). */
export function suggestedSecretName(origin: string | undefined): string | undefined {
  const host = hostOfOrigin(origin);
  if (host === undefined) return undefined;
  const key = Object.keys(SUGGESTED_NAMES).find(site => host === site || host.endsWith(`.${site}`));
  return key === undefined ? undefined : SUGGESTED_NAMES[key];
}
