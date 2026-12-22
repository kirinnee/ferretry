/**
 * What docker is given for a run (W3-3a2). Only references and one helper name go on disk: the config has no `auths`,
 * no `credsStore`, no `currentContext`, no `proxies` and no plugin directories, so docker has exactly one place to ask for
 * a credential — the helper this run's daemon-owned channel answers.
 */

/** The server name docker asks a helper for: Docker Hub's canonical key, or the registry host itself. */
export const dockerServerKey = (registry: string): string =>
  registry === 'index.docker.io' ? 'https://index.docker.io/v1/' : registry;

/** The `config.json` text: this one registry is served by the helper named `client` (`docker-credential-<client>`). */
export function dockerConfigText(registry: string, client: string): string {
  return `${JSON.stringify({ credHelpers: { [dockerServerKey(registry)]: client } })}\n`;
}

/** What a helper `get` writes back to docker. */
export const dockerCredential = (registry: string, username: string, secret: string): string =>
  JSON.stringify({ ServerURL: dockerServerKey(registry), Username: username, Secret: secret });
