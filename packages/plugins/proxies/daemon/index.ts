import { implementDaemon } from '@ferretry/kernel/manifest';
import { PROXIES_CONFIG, type ProxiesFile, ProxiesFileSchema } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { proxiesRoutes } from './routes.ts';
import { ForwarderHost } from './lib/forwarder-host.ts';
import { machineProxyEnvironment, machineProxyLaunchPart } from './lib/launch-part.ts';
import { ProxyResolver } from './lib/resolver.ts';
import { WorkerSwitchPusher } from './lib/worker-switch.ts';
import { workerApprovalRoutes } from './worker-approval.ts';

/**
 * Proxies (daemon half): the pool and the machine switch from `proxies.yaml`, handed to other plugins through the port,
 * and the machine forwarder the switch points ferrets at. A machine with no file has an empty pool, `via: off` and
 * `onDown: stop`, and opens no port. A broken or held file keeps the last good version in effect (the kernel's rule), so
 * nothing here ever acts on a file the owner has not confirmed.
 */
export default implementDaemon(manifest, {
  build: ({ kernel, uses }) => {
    const fallback = ProxiesFileSchema.parse({});
    const file = (): ProxiesFile => (kernel.config.file(PROXIES_CONFIG) as ProxiesFile | undefined) ?? fallback;
    const proxies = new ProxyResolver(file, kernel.secrets);
    const forwarder = new ForwarderHost(proxies, kernel.state);
    kernel.lifecycle.onStop(() => forwarder.close());
    // The machine switch also reaches the worker machines that offer `proxy` (browser profiles there; docs/proxies.md).
    const workers = new WorkerSwitchPusher({
      remotes: () => uses.remotes.current(),
      machine: () => proxies.machine(),
      entry: name => file().pool[name],
      resolve: name => proxies.resolve(name),
      audit: () => {
        const gate = uses.gate.current();
        return gate === undefined ? undefined : async draft => await gate.audit(draft);
      },
      log: kernel.log.child('proxies'),
    });
    kernel.lifecycle.onStop(() => workers.close());
    return {
      routes: {
        ...proxiesRoutes(proxies, async () => (await uses.remotes.current()?.registered?.()) ?? []),
        ...workerApprovalRoutes(kernel.config),
      },
      // Once every port is ready: hear workers link and the file move (the workers already linked are taken up too).
      beforeListen: async () => {
        kernel.lifecycle.onStop(
          uses.remotes.current()?.onLinked(worker => void workers.sync(worker)) ?? (() => undefined),
        );
        kernel.lifecycle.onStop(kernel.config.watch(PROXIES_CONFIG, () => void workers.syncAll()));
        await workers.syncAll();
      },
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
