import { LINK_CLOSES, type RemotesApi } from '../../contract/index.ts';
import type { RemoteChannels } from './channels.ts';
import type { LiveWorker, WorkerRegistry } from './registry.ts';

const linked = (registry: WorkerRegistry, worker: LiveWorker) => ({
  id: worker.id,
  name: worker.name,
  capabilities: [...worker.capabilities],
  ...(worker.proxyGuard === undefined ? {} : { proxyGuard: worker.proxyGuard }),
  linkToken: worker,
  linkedAt: worker.linkedAt,
  lane: (name: Parameters<LiveWorker['lane']>[0]) => worker.lane(name),
  endBadChannel: () => {
    if (registry.get(worker.id) === worker) registry.end(worker.id, LINK_CLOSES.badChannel);
  },
});

/**
 * The registry as the port another plugin sees: read-only, with the links' lanes and nothing of the registry's own ends, and the
 * processes a plugin may run on a worker (`channels`, which reads the `processes` lane of every link).
 */
export function remotesApi(
  registry: WorkerRegistry,
  channels: Pick<RemoteChannels, 'state' | 'open'> & Partial<Pick<RemoteChannels, 'retireProxy'>>,
): RemotesApi {
  return {
    linked: () => registry.live().map(worker => linked(registry, worker)),
    onLinked: listener => registry.onLinked(worker => listener(linked(registry, worker))),
    offers: id => registry.get(id)?.capabilities,
    state: machine => channels.state(machine),
    open: (machine, kind, launch, options) => channels.open(machine, kind, launch, options),
    retireProxy: (worker, token) => channels.retireProxy?.(worker, token) ?? Promise.resolve(),
  };
}
