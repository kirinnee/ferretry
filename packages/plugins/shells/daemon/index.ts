import { implementDaemon } from '@ferretry/kernel/manifest';
import type { LaunchPartSource } from '@ferretry/core-ferrets/contract';
import manifest from '../manifest.ts';
import { nixTool } from './adapters/nix.ts';
import { lockKeeper } from './lib/lock-keeper.ts';
import { lockMaker } from './lib/lock-maker.ts';
import { nixLocator } from './lib/nix-locator.ts';
import { shellsRoutes } from './lib/routes.ts';
import { createShellsService } from './lib/service.ts';

/**
 * Shells (daemon half, §4.9): resolves, pins and builds shell items with nix, and contributes the shell a runtime
 * names to that ferret's launch through `launch.parts`. Without nix every ferret keeps the machine's tools.
 */
export default implementDaemon(manifest, {
  build: ({ kernel }) => {
    const service = createShellsService({
      config: kernel.config,
      state: kernel.state,
      nix: nixTool(kernel.spawn, nixLocator(kernel)),
      clock: kernel.clock,
      events: kernel.events,
      log: kernel.log,
      client: {
        name: kernel.identity.binaries.client,
        find: async (name, directories) => await kernel.paths.which(name, { directories }),
      },
    });
    const source: LaunchPartSource = { parts: async spec => await service.launchParts(spec.runtime) };
    // A lock goes with its file, however the file goes (a removal allowed later, a delete by hand, a daemon that was off).
    const locks = lockKeeper({ config: kernel.config, state: kernel.state, log: kernel.log });
    kernel.lifecycle.onStop(locks.watch());
    // ... and a lock is made by itself when its file is edited and allowed (or was added and allowed): never inside a start.
    kernel.lifecycle.onStop(
      lockMaker({ config: kernel.config, clock: kernel.clock, service, log: kernel.log }).start(),
    );
    return {
      routes: shellsRoutes(service),
      provides: {
        shells: {
          list: () => service.list(),
          get: async name => {
            const detail = await service.get(name);
            return detail === undefined ? undefined : { item: detail.item, lock: detail.lock };
          },
          nix: () => service.nix(),
        },
      },
      hooks: { 'launch.parts': () => [{ id: 'shells', order: 40, item: source }] },
      // A file deleted while the daemon was off is seen here, at boot: its lock goes too.
      beforeListen: async () => await locks.sweep(),
    };
  },
});
