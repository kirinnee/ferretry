/**
 * THE FILES A REGISTRY RUN IS GIVEN (W3-3a), as pure text. None of them ever holds a token:
 * - the npm user config names an ENVIRONMENT VARIABLE (`${NPM_TOKEN_0}`), which only that npm child carries;
 * - the docker config names a credential HELPER and has no `auths`, so a `docker login` has nothing to write into;
 * - the helper is a two-line `sh` file that hands docker's call to `fy account registry-credential`.
 */

/** The variable one registry's npm token travels in. */
export const npmTokenVariable = (index: number): string => `NPM_TOKEN_${String(index)}`;

/** `registry=` is written only for a registry that is not npm's own, so a private one is also where `npm` talks. */
export function npmrcText(registry: string, variable: string): string {
  const own = registry === 'registry.npmjs.org' ? '' : `registry=https://${registry}/\n`;
  return `${own}//${registry}/:_authToken=\${${variable}}\n`;
}

/** docker's `config.json`: this registry is answered by `docker-credential-ferretry`; nothing is stored. */
export function dockerConfigText(registry: string): string {
  return `${JSON.stringify({ credHelpers: { [registry]: 'ferretry' }, credsStore: '' }, null, 2)}\n`;
}

/** The helper's file name: docker looks for `docker-credential-<name>` on its PATH. */
export const HELPER_NAME = 'docker-credential-ferretry';

const word = (text: string): string => (/^[A-Za-z0-9_./-]+$/u.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);

/**
 * The helper. `get` goes to the daemon through the client; `store`, `erase` and `list` are refused here and again by the
 * daemon, so a `docker login` by a ferret never writes a credential. The nonce comes from the run's environment.
 */
export const helperScript = (client: string): string => `#!/bin/sh
case "$1" in
  get) exec ${word(client)} account registry-credential ;;
  *) printf '%s\\n' 'ferretry: this registry login is read-only' >&2; exit 1 ;;
esac
`;

/** The host a registry URL or bare host names: `https://index.docker.io/v1/` → `index.docker.io`. */
export function registryHostOf(text: string): string | undefined {
  const trimmed = text.trim().toLowerCase();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//u.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    return url.host === '' ? undefined : url.host;
  } catch {
    return undefined;
  }
}
