import { LINK_CLOSES, type RemotesApi } from '../../contract/index.ts';
import type { LiveWorker, WorkerRegistry } from './registry.ts';

const linked = (registry: WorkerRegistry, worker: LiveWorker) => ({
  id: worker.id,
  name: worker.name,
  capabilities: [...worker.capabilities],
  linkedAt: worker.linkedAt,
  bytes: worker.bytes,
  endBadChannel: () => {
    if (registry.get(worker.id) === worker) registry.end(worker.id, LINK_CLOSES.badChannel);
  },
});

/** The registry as the port another plugin sees: read-only, with the links' bytes and nothing of the registry's own ends. */
export function remotesApi(registry: WorkerRegistry): RemotesApi {
  return {
    linked: () => registry.live().map(worker => linked(registry, worker)),
    onLinked: listener => registry.onLinked(worker => listener(linked(registry, worker))),
    offers: id => registry.get(id)?.capabilities,
  };
}
