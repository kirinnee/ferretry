import { ScratchWardenWorkFolders, runtimesWardenAgents } from '../adapters/index.ts';
import { ferretsWardenSpawner } from '../spawner.ts';
import type { WardenAgentInventory, WardenSpawner } from '../lib/sweep.ts';
import { gated } from '../lib/offline-guard.ts';
import type { WardenBindings, WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  host,
  kernel,
  ferrets,
  late,
}: Pick<WardenContext, 'host' | 'kernel' | 'ferrets'> & { readonly late: Pick<WardenBindings, 'outage'> }) {
  // ── investigators ────────────────────────────────────────────────────────────────────────────────────────────────────
  // Each starts through Ferrets as the Warden, in a folder of its own that the kernel's scratch port made outside the
  // Ferretry home (never the home, never a project), and hands its report back with `signal done` (`spawner.ts`).
  const workFolders = new ScratchWardenWorkFolders(kernel.scratch);
  const started = ferretsWardenSpawner({ ferrets, folders: workFolders });
  // Every start goes through the outage gate AT the call to Ferrets: a start while the internet is down is refused, not failed.
  const spawner: WardenSpawner = {
    ...started,
    spawn: async request => await gated(late.outage, async () => await started.spawn(request)),
  };

  // The logins an investigation may run on: this machine's agent runtimes by NAME, and its default runtime for an owner who
  // never chose one (`runtime-agents.ts`). Runtimes not answering is "unreadable": it condemns no account and leaves the login
  // not set. Ferrets resolves the runtime at the start itself and refuses a signed-out one: the sweep then strikes that
  // account and tries the next, which is the check that matters. (The harness keys Ferrets lists are not runtime names.)
  const agents: WardenAgentInventory = runtimesWardenAgents(() => host.runtimes?.());

  return {
    bindings: { spawner, agents },
    stop: () => {
      void workFolders.close().catch(() => undefined);
    },
    lifecycleOrder: 7,
  };
}

export default {
  id: 'investigators',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
