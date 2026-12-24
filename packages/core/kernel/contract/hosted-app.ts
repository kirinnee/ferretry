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

/**
 * The origin a build carries: the compiled define when it is a plain https origin, else the default. A define that is
 * not one (a path, a credential, another scheme) is ignored rather than trusted, because a link built on it would be
 * handed to a browser launcher; the build script refuses such a value earlier, with its reason.
 */
export function hostedAppOrigin(compiled: string | undefined): string {
  if (compiled === undefined || compiled.trim() === '') return DEFAULT_HOSTED_APP_ORIGIN;
  let url: URL;
  try {
    url = new URL(compiled);
  } catch {
    return DEFAULT_HOSTED_APP_ORIGIN;
  }
  const plain =
    url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    url.pathname === '/' &&
    url.search === '' &&
    url.hash === '';
  return plain ? url.origin : DEFAULT_HOSTED_APP_ORIGIN;
}

/** The hosted app's origin for THIS build. */
export const HOSTED_APP_ORIGIN = hostedAppOrigin(
  typeof __FY_HOSTED_APP_ORIGIN__ === 'string' ? __FY_HOSTED_APP_ORIGIN__ : undefined,
);
