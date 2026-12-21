import { implementDaemon } from '@ferretry/kernel/manifest';
import { milliseconds } from '@ferretry/std';
import manifest from '../manifest.ts';
import { MCP_REGISTRY_LIST_ID } from '../contract/index.ts';
import { cacheStore, loadSwitch, saveSwitch } from './adapters/state.ts';
import { McpRegistryList } from './lib/list.ts';
import { registryMcpRoutes } from './lib/routes.ts';

export default implementDaemon(manifest, {
  build({ kernel }) {
    // Off until the person adds it. Held in memory so Find may ask it at once; read from the file at boot.
    let added = false;
    const ready = loadSwitch(kernel.state).then(value => {
      added = value;
    });
    const list = new McpRegistryList({
      request: async (url, init) => await kernel.fetch.request(url, init),
      now: () => kernel.clock.nowMs(),
      sleep: async (ms, signal) => await kernel.clock.sleep(milliseconds(ms), signal),
      // The thread is given back between two parts of the cache, so reading or writing it never holds the daemon.
      cache: cacheStore(kernel.state, async () => await kernel.clock.sleep(milliseconds(0))),
      added: () => added,
      userAgent: `${kernel.identity.binaries.daemon} (MCP Registry list)`,
    });
    return {
      routes: registryMcpRoutes({
        status: async () => {
          await ready;
          return await list.status();
        },
        offers: async () => await list.offers(),
        set: async value => {
          await ready;
          if (value === added) return;
          await saveSwitch(kernel.state, value);
          added = value;
          // A new activation: what the one before was reading is over. Taking it away is at once: its rows leave Find
          // (`active()` is false), a read in progress is aborted, and what was kept is deleted.
          if (value) list.activate();
          else await list.reset();
        },
      }),
      hooks: { [`registry.find-sources:${MCP_REGISTRY_LIST_ID}`]: list },
    };
  },
});
