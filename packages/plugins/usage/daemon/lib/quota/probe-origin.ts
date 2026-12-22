const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Where the free usage reads (which carry a login's bearer token) go: the providers, or a fake usage server for the idle
 * bench and CI only. `FY_USAGE_PROBE_ORIGIN` may move them to a bare loopback origin and nowhere else; anything else is
 * ignored, so a token goes to its provider or stays on this host.
 */
export function usageProbeUrls(
  raw: string | undefined,
): { readonly anthropic: string; readonly codex: string } | undefined {
  let url: URL;
  try {
    url = new URL(raw?.trim() ?? '');
  } catch {
    return undefined;
  }
  const bare =
    url.username === '' && url.password === '' && url.search === '' && url.hash === '' && url.pathname === '/';
  if (!(url.protocol === 'http:' || url.protocol === 'https:') || !bare || !LOOPBACK_HOSTS.has(url.hostname)) {
    return undefined;
  }
  return { anthropic: `${url.origin}/api/oauth/usage`, codex: `${url.origin}/backend-api/wham/usage` };
}
