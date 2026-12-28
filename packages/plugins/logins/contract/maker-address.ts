/**
 * ONE QUESTION for every place that puts a login's key on a request of its own: "does this login stand at its maker's own address?"
 * A login made from a built-in maker may hold an address of its own (a gateway, with the gateway's key). Its key is then asked only
 * at THAT address: never at the maker, which the preset would otherwise name. The maker's own address is read from the preset itself
 * (the hosts its defaults, its detection clues and its literal Test address write), so no maker can be forgotten.
 *
 *   - Every address the login holds is asked, each by itself: each `*_BASE_URL` variable of any half, and the base address of any Codex
 *     provider. An empty one is no address.
 *   - A whole host decides, never a part of the text: `api.deepseek.com.example` is another host.
 *   - An address that cannot be read (a `${secret:…}` reference, text, another scheme) is ANOTHER address: in doubt the key is not sent.
 *
 * Pure. Imports nothing.
 */

/** The host (with a port that is not the default) of an `http(s)` address, lower case; `undefined` for anything that is not one. */
export function hostOfAddress(address: string): string | undefined {
  if (address.includes('$') || address.includes('{')) return undefined;
  try {
    const url = new URL(address);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.host.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/** The hosts a maker is at: its detection hosts, and the host of every address its preset writes out in full. */
export function makerHostsOf(
  detectHosts: readonly string[],
  writtenAddresses: readonly (string | undefined)[],
): ReadonlySet<string> {
  const hosts = new Set(detectHosts.map(host => host.toLowerCase()));
  for (const written of writtenAddresses) {
    const host = written === undefined ? undefined : hostOfAddress(written);
    if (host !== undefined) hosts.add(host);
  }
  return hosts;
}

/** Every address a login holds: each `*_BASE_URL` value of its variables, and the Codex providers' base addresses; empty ones left out. */
export function loginAddressesOf(
  variables: readonly Readonly<Record<string, string>>[],
  codexBases: readonly (string | undefined)[],
): readonly string[] {
  const found = variables.flatMap(env =>
    Object.entries(env)
      .filter(([name]) => name.endsWith('_BASE_URL'))
      .map(([, value]) => value),
  );
  return [...found, ...codexBases.filter(base => base !== undefined)].filter(address => address.length > 0);
}

/** Whether every address of the login is at one of the maker's own hosts (no address at all is the maker's own). */
export function standsAtMakerAddress(own: ReadonlySet<string>, addresses: readonly string[]): boolean {
  return addresses.every(address => {
    const host = hostOfAddress(address);
    return host !== undefined && own.has(host);
  });
}
