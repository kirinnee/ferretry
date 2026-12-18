import type { BrowserProxySetting, BrowserProxyStatus } from '../../contract/index.ts';
import { secretReferencePattern, secretReferencesIn } from '@ferretry/core-vault/contract';
import { BrowserControlError } from '../worker/control/policy.ts';

type ProxyScheme = 'http' | 'https' | 'socks5';

/** Where a proxy listens, read from its configured address. */
export interface ProxyEndpoint {
  readonly scheme: ProxyScheme;
  readonly host: string;
  readonly port: number;
}

const DEFAULT_PORTS: Readonly<Record<ProxyScheme, number>> = { http: 80, https: 443, socks5: 1080 };

/** Reads an address the setting's schema already accepted. */
export function proxyEndpoint(url: string): ProxyEndpoint {
  const parsed = new URL(url);
  const scheme = parsed.protocol.slice(0, -1) as ProxyScheme;
  const host = parsed.hostname.replace(/^\[(.*)\]$/u, '$1');
  return { scheme, host, port: parsed.port === '' ? DEFAULT_PORTS[scheme] : Number(parsed.port) };
}

/** What the browser pane shows about a running browser's proxy: the address and whether it signs in, never a credential. */
export function browserProxyStatus(setting: BrowserProxySetting): BrowserProxyStatus {
  return {
    url: setting.url,
    authenticated: setting.username !== undefined,
    bypassCount: setting.bypass.length,
  };
}

/** The proxy a launch uses: the setting, and the credentials its `${secret:NAME}` references name, resolved. */
export interface ResolvedBrowserProxy {
  readonly setting: BrowserProxySetting;
  readonly credentials?: { readonly username: string; readonly password: string };
}

/** Why the kernel would not hand over a secret, as `kernel.secrets.resolve` words it. */
export type ProxySecretRefusal = 'not_declared' | 'not_configured' | 'unknown';
/** The one way a proxy secret is read: the kernel's own-secret resolve, narrowed to what this file needs. */
export type ProxySecretReader = (
  name: string,
) => Promise<{ readonly reveal: () => string } | { readonly refused: ProxySecretRefusal }>;

const notAllowed = (name: string, allowed: readonly string[]): BrowserControlError =>
  new BrowserControlError(
    'launch_failed',
    `The browser proxy names the secret ${name}, which Browsers may not read. Use ${allowed.join(' and ')}, or turn the browser proxy off.`,
  );

/** The kernel's own-secret resolve as the one reader {@link readProxySecrets} takes: the value stays behind `reveal`. */
export function kernelProxyReader(secrets: {
  readonly resolve: (
    name: string,
  ) => Promise<{ readonly reveal: () => string } | { readonly refused: ProxySecretRefusal }>;
}): ProxySecretReader {
  return async name => {
    const found = await secrets.resolve(name);
    return 'refused' in found ? found : { reveal: () => found.reveal() };
  };
}

/**
 * Reads the values of the secrets a proxy setting names, through the kernel's own-secret resolve, so a launch can
 * answer the proxy's sign-in. The values go straight into {@link resolveBrowserProxy} and nowhere else; every refusal
 * names the SECRET, never a value. A secret the store simply does not hold is left out of the map, and
 * {@link resolveBrowserProxy} then refuses naming it with the `fy secret set` fix.
 */
export async function readProxySecrets(
  setting: BrowserProxySetting,
  read: ProxySecretReader,
  allowed: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const values = new Map<string, string>();
  if (setting.username === undefined || setting.password === undefined) return values;
  const names = [...new Set([...secretReferencesIn(setting.username), ...secretReferencesIn(setting.password)])];
  // The proxy path may read ONLY the proxy's own names. The kernel would also serve this plugin its other declared secrets
  // (the captcha solver's key), so the allowlist is enforced BEFORE any name is resolved: a name outside it is refused unread.
  const refusedName = names.find(name => !allowed.includes(name));
  if (refusedName !== undefined) throw notAllowed(refusedName, allowed);
  for (const name of names) {
    const found = await read(name);
    if (!('refused' in found)) {
      values.set(name, found.reveal());
      continue;
    }
    if (found.refused === 'not_declared') throw notAllowed(name, allowed);
    if (found.refused === 'not_configured')
      throw new BrowserControlError(
        'launch_failed',
        `The browser proxy names the secret ${name}, but the saved browser settings do not name it yet. Save the proxy (a new or changed one waits for the owner to confirm it), then try again.`,
      );
  }
  return values;
}

/**
 * Puts the secrets a proxy setting names behind it, at the moment a browser starts. A secret the store does not
 * hold REFUSES the launch, naming it: a browser that started without the proxy's credentials would either fail
 * every page with an opaque tunnel error or, worse, go direct around a proxy its owner asked for.
 */
export function resolveBrowserProxy(
  setting: BrowserProxySetting,
  values: ReadonlyMap<string, string>,
): ResolvedBrowserProxy {
  if (setting.username === undefined || setting.password === undefined) return { setting };
  const names = [...new Set([...secretReferencesIn(setting.username), ...secretReferencesIn(setting.password)])];
  const missing = names.filter(name => !values.has(name));
  if (missing.length > 0) {
    throw new BrowserControlError(
      'launch_failed',
      `The browser proxy needs ${missing.length === 1 ? 'a secret' : 'secrets'} this machine does not hold: ${missing.join(', ')}. Store ${missing.length === 1 ? 'it' : 'each'} with \`fy secret set ${missing[0]}\`, or turn the browser proxy off.`,
    );
  }
  const read = (reference: string): string =>
    reference.replace(secretReferencePattern(), (_match, name: string) => values.get(name) ?? '');
  return { setting, credentials: { username: read(setting.username), password: read(setting.password) } };
}
