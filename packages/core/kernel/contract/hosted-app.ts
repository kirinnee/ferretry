/**
 * THE HOSTED APP'S ORIGIN: where a pairing link, a published catalog, a share link and the daemon's CORS default point.
 *
 * ONE OWNER. This is the only module in the repository that spells the address. Access, Connections and Logins each
 * used to carry their own copy; they now re-export this one, and `scripts/validate/hosted-app-origin.sh` fails the build
 * when a second literal appears.
 *
 * A BUILD-TIME FACT, like the relay directory origin. `__FY_HOSTED_APP_ORIGIN__` is a build define that both the app
 * build (`packages/app/vite.config.ts`) and the daemon compile (`scripts/release/compile.sh`) set from one script,
 * `scripts/ci/hosted-app-origin.sh`. A source run and a test define nothing and read
 * {@link DEFAULT_HOSTED_APP_ORIGIN}; every compiled build is given the same address by the script, and only a try app reads another.
 */

/**
 * Ferretry 5's hosted app, and the one address a 5.x build carries: a passkey and each browser's device key belong to the address, so it
 * stays. Version 4 keeps its own address for itself and no 5.x build names it. The script reads the next line, so it stays one `export const` with an https origin.
 */
export const DEFAULT_HOSTED_APP_ORIGIN = 'https://ferretry-v5.pages.dev';

/** The build define; absent in a source run and a test. */
declare const __FY_HOSTED_APP_ORIGIN__: string | undefined;

/** `origin` as a plain https origin (no path, query, fragment or credentials), or `undefined`. */
function plainOrigin(text: string): string | undefined {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  const plain =
    url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    url.pathname === '/' &&
    url.search === '' &&
    url.hash === '';
  return plain ? url.origin : undefined;
}

/**
 * The origin a build carries: the compiled define when it is a plain https origin, else the default. A define that is
 * not one (a path, a credential, another scheme) is ignored rather than trusted, because a link built on it would be
 * handed to a browser launcher; the build script refuses such a value earlier, with its reason.
 */
export function hostedAppOrigin(compiled: string | undefined): string {
  if (compiled === undefined || compiled.trim() === '') return DEFAULT_HOSTED_APP_ORIGIN;
  return plainOrigin(compiled) ?? DEFAULT_HOSTED_APP_ORIGIN;
}

/** The hosted app's origin for THIS build. */
export const HOSTED_APP_ORIGIN = hostedAppOrigin(
  typeof __FY_HOSTED_APP_ORIGIN__ === 'string' ? __FY_HOSTED_APP_ORIGIN__ : undefined,
);

/**
 * THE ADDRESSES A BUILD ALSO ACCEPTS, beside the main one (lead decision 2026-12-23 (lizzette): accept two; the owner's own words were to use the v5 address for now and migrate later). A BUILD CONSTANT: never read from a
 * setting, from the environment of a running daemon or from the network, because an address that decides who may unlock a machine must
 * not be one a process can be talked into. EMPTY today; a second name goes here, in the first release that carries it, and a daemon
 * knows only the addresses it was built with. The main address above is the only one a link, a notice or a catalog names.
 */
export const ALSO_ACCEPTED_HOSTED_APP_ORIGINS: readonly string[] = [];

/** The main address first, then each plain https address of `also` once. An entry that is not a plain https origin is dropped, never trusted. */
export function acceptedHostedAppOrigins(main: string, also: readonly string[]): readonly string[] {
  const accepted = [main];
  for (const entry of also) {
    const origin = plainOrigin(entry);
    if (origin !== undefined && !accepted.includes(origin)) accepted.push(origin);
  }
  return accepted;
}

/**
 * EVERY address this build ACCEPTS: a passkey and its step-up, the direct and tunnel connection, registry member passkeys, the browsers'
 * pairing-screen guard. Everything that ACCEPTS asks this one list; everything that SAYS an address (a link) uses
 * {@link HOSTED_APP_ORIGIN}. A place that tests against the main address alone refuses the second one.
 */
export const ACCEPTED_HOSTED_APP_ORIGINS: readonly string[] = acceptedHostedAppOrigins(
  HOSTED_APP_ORIGIN,
  ALSO_ACCEPTED_HOSTED_APP_ORIGINS,
);

/** Whether this build accepts a page at `origin`. */
export function isAcceptedHostedAppOrigin(
  origin: string,
  accepted: readonly string[] = ACCEPTED_HOSTED_APP_ORIGINS,
): boolean {
  return accepted.includes(origin);
}

/** "A" for one address, "A or B" for two: the words of "serves only the hosted copy of the app, at ...". */
export function servedAddressWords(accepted: readonly string[] = ACCEPTED_HOSTED_APP_ORIGINS): string {
  return accepted.join(' or ');
}
