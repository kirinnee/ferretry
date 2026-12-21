import { implementDaemon } from '@ferretry/kernel/manifest';
import { ApiError } from '@ferretry/kernel/contract';
import { workerApprovalRoutes } from './worker-approval.ts';
import { WorkerProxyApprovals } from './lib/worker-approvals.ts';
import { PROXIES_CONFIG, WORKER_PROXY_APPROVALS, type ProxiesFile, ProxiesFileSchema } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { proxiesRoutes } from './routes.ts';
import { ForwarderHost } from './lib/forwarder-host.ts';
import { machineProxyEnvironment, machineProxyLaunchPart } from './lib/launch-part.ts';
import { ProxyResolver } from './lib/resolver.ts';
import { ProxySignIns } from './lib/sign-ins.ts';

/**
 * Proxies (daemon half): the pool and the machine switch from `proxies.yaml`, handed to other plugins through the port,
 * and the machine forwarder the switch points ferrets at. A machine with no file has an empty pool, `via: off` and
 * `onDown: stop`, and opens no port. A broken or held file keeps the last good version in effect (the kernel's rule), so
 * nothing here ever acts on a file the owner has not confirmed.
 */
export default implementDaemon(manifest, {
  build: ({ kernel, uses, needs }) => {
    const fallback = ProxiesFileSchema.parse({});
    const file = (): ProxiesFile => (kernel.config.file(PROXIES_CONFIG) as ProxiesFile | undefined) ?? fallback;
    const proxies = new ProxyResolver(file, kernel.secrets);
    const approvals = new WorkerProxyApprovals({
      file,
      workers: () => uses.access.current()?.devices() ?? Promise.resolve([]),
      document: needs.sealed.open(kernel.state, WORKER_PROXY_APPROVALS),
      now: () => kernel.clock.now(),
    });
    const unwatch = kernel.config.watch(PROXIES_CONFIG, () => approvals.changed());
    const unwatchState = kernel.config.watchState(PROXIES_CONFIG, change => {
      if (change.state !== 'valid') approvals.changed(true);
    });
    kernel.lifecycle.onStop(async () => {
      unwatch();
      unwatchState();
      await approvals.stop();
    });
    const forwarder = new ForwarderHost(proxies, kernel.state);
    kernel.lifecycle.onStop(() => forwarder.close());
    const signIns = new ProxySignIns(kernel.config, needs.vault, kernel.state, kernel.log);
    // A file that never checked is damage, not an empty pool: nothing is taken back until some version is in effect (or the file is gone).
    const sweep = (): void => {
      const standing = kernel.config.fileState(PROXIES_CONFIG);
      if (standing.inEffect || standing.state === 'absent') void signIns.sweep();
    };
    const unwatchSignIns = kernel.config.watch(PROXIES_CONFIG, sweep);
    kernel.lifecycle.onStop(unwatchSignIns);
    return {
      routes: {
        ...proxiesRoutes(
          proxies,
          signIns,
          () => approvals.view(),
          () => approvals.sentence(),
        ),
        ...workerApprovalRoutes(approvals),
      },
      subscribers: {
        'access.devices-changed': async ({ device, change }) => {
          if (change === 'revoked' || change === 'expired') void approvals.removedWorker(String(device));
        },
      },
      beforeListen: async () => {
        const standing = kernel.config.fileState(PROXIES_CONFIG);
        if (standing.inEffect || standing.state === 'absent') await signIns.sweep();
      },
      provides: {
        proxies: {
          machine: () => proxies.machine(),
          onWorkerProxyChange: listener => approvals.onChange(listener),
          workerProxy: async worker => {
            const machine = proxies.machine();
            const unchanged = approvals.stamp();
            if (machine.via === 'off') return { onDown: machine.onDown, valid: unchanged };
            // Without a sign-in nothing secret crosses the link and no placement consent is needed.
            const pair =
              file().pool[machine.via]?.username === undefined ? undefined : await approvals.pair(worker, machine.via);
            if (pair !== undefined && !pair.approved)
              throw new ApiError(
                403,
                'This worker is not approved for this proxy sign-in. Approve it with your passkey in Settings › Proxies.',
                'proxy_not_approved',
              );
            const found = await proxies.resolve(machine.via);
            if (found === undefined || !found.ok)
              throw new ApiError(
                409,
                'The selected machine proxy cannot be resolved. Check Settings › Proxies; this browser will not go direct.',
                'proxy_unresolved',
              );
            const valid = () => unchanged() && (pair?.valid() ?? true);
            if (!valid())
              throw new ApiError(
                409,
                'The proxy changed while it was being resolved. Start the browser again.',
                'proxy_changed',
              );
            return { proxy: found.proxy, onDown: machine.onDown, valid };
          },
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
