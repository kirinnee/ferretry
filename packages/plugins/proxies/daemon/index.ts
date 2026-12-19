import { implementDaemon } from '@ferretry/kernel/manifest';
import { PROXIES_CONFIG, type ProxiesFile, ProxiesFileSchema } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { proxiesRoutes } from './routes.ts';
import { ProxyResolver } from './lib/resolver.ts';

/**
 * Proxies (daemon half): the pool and the machine switch from `proxies.yaml`, handed to other plugins through the port.
 * A machine with no file has an empty pool, `via: off` and `onDown: stop`. A broken or held file keeps the last good
 * version in effect (the kernel's rule), so the port never answers from a file the owner has not confirmed.
 */
export default implementDaemon(manifest, {
  build: ({ kernel }) => {
    const fallback = ProxiesFileSchema.parse({});
    const file = (): ProxiesFile => (kernel.config.file(PROXIES_CONFIG) as ProxiesFile | undefined) ?? fallback;
    const proxies = new ProxyResolver(file, kernel.secrets);
    return { routes: proxiesRoutes(proxies), provides: { proxies } };
  },
});
