import { implementDaemon } from '@ferretry/kernel/manifest';
import { PROXIES_CONFIG, type ProxiesFile, ProxiesFileSchema } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { proxiesRoutes } from './routes.ts';
import { ForwarderHost } from './lib/forwarder-host.ts';
import { machineProxyEnvironment, machineProxyLaunchPart } from './lib/launch-part.ts';
import { ProxyResolver } from './lib/resolver.ts';

/**
 * Proxies (daemon half): the pool and the machine switch from `proxies.yaml`, handed to other plugins through the port,
 * and the machine forwarder the switch points ferrets at. A machine with no file has an empty pool, `via: off` and
 * `onDown: stop`, and opens no port. A broken or held file keeps the last good version in effect (the kernel's rule), so
 * nothing here ever acts on a file the owner has not confirmed.
 */
export default implementDaemon(manifest, {
  build: ({ kernel }) => {
    const fallback = ProxiesFileSchema.parse({});
    const file = (): ProxiesFile => (kernel.config.file(PROXIES_CONFIG) as ProxiesFile | undefined) ?? fallback;
    const proxies = new ProxyResolver(file, kernel.secrets);
    const forwarder = new ForwarderHost(proxies, kernel.state);
    kernel.lifecycle.onStop(() => forwarder.close());
    return {
      routes: proxiesRoutes(proxies),
      provides: {
        proxies: {
          machine: () => proxies.machine(),
          resolve: name => proxies.resolve(name),
          pool: () => proxies.pool(),
          ferretEnvironment: () =>
            machineProxyEnvironment(
              () => proxies.machine(),
              () => forwarder.address(),
            ),
        },
      },
      hooks: {
        'launch.parts': () => [
          {
            id: 'proxies',
            item: machineProxyLaunchPart(
              () => proxies.machine(),
              () => forwarder.address(),
            ),
          },
        ],
      },
    };
  },
});
