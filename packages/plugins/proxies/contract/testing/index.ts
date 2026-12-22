/** `@ferretry/plugin-proxies/contract/testing`: a `ProxiesApi` over fixed entries. */
import { OwnSecret } from '@ferretry/kernel/contract';
import { type ProxiesApi, type ProxyResolution, type ResolvedProxy } from '../port.ts';
import { MachineSwitchSchema, type MachineSwitch } from '../wire.ts';

/** A resolved proxy with credentials when `password` is given. */
export function fakeProxy(name: string, url: string, password?: string): ResolvedProxy {
  return {
    name,
    scheme: url.startsWith('socks5') ? 'socks5' : 'http',
    url,
    ...(password === undefined
      ? {}
      : {
          credentials: {
            username: new OwnSecret('PROXY_POOL_USER', 'user'),
            password: new OwnSecret('PROXY_POOL_PASS', password),
          },
        }),
  };
}

export function fakeProxies(
  proxies: readonly ResolvedProxy[],
  machine: Partial<MachineSwitch> = {},
  environment: Readonly<Record<string, string>> = {},
): ProxiesApi {
  const all: ProxyResolution[] = [...proxies]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(proxy => ({ ok: true, proxy }));
  const fixed = MachineSwitchSchema.parse(machine);
  return {
    machine: () => fixed,
    resolve: async name => all.find(found => found.ok && found.proxy.name === name),
    pool: async () => all,
    ferretEnvironment: async () => environment,
  };
}
