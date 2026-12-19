import { definePlugin, route, socket } from '@ferretry/kernel/manifest';
import { DevicesChanged } from '@ferretry/plugin-access/contract';
import { RemotesPort, USE_FLEET } from './contract/index.ts';

/**
 * Remotes: the machines that DIAL IN to this one. A worker is a paired record of its own kind (`platform: 'worker'`,
 * every grant off, registered once with the owner's passkey); it opens `GET /v1/remotes/link` as a stream session through
 * the relay and stays. The link carries a hello (what the worker can run: android, ios, watchos, browser, proxy) and then
 * the process bus's bytes. This plugin owns the link and the registry of live workers; what runs over a link (a phone
 * screen, a remote browser, a proxy switch) belongs to the pieces that use it.
 */
export default definePlugin({
  id: 'remotes',
  title: 'Remote machines',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command'],

  actions: {
    routes: [
      route('GET /v1/remotes', {
        minimum: 'operator',
        // A worker is refused here by Gate (its one door is the link), and a ferret by `caller`.
        caller: 'person',
        capability: USE_FLEET,
        noStore: true,
        audit: { skip: 'a read of which workers are linked right now; changes nothing' },
        guard: {
          none: 'worker ids, the names they call themselves and the capabilities they offered; no secret, no key',
        },
      }),
    ],
    sockets: [
      socket('GET /v1/remotes/link', {
        // THE WORKER GATE: admitted for a registered worker only, with no passkey unlock (it holds none), and refused to
        // everyone else. No `capability`: a worker's grants are all off by construction.
        minimum: 'authenticated',
        caller: 'person',
        principal: 'worker',
        audit: {
          skip: 'a worker already has its worker.registered and worker.revoked lines; a reconnect is not a new event and would flood the log',
        },
        guard: { none: 'bus bytes between this daemon and a registered worker; nothing is read out of a ferret' },
      }),
    ],
  },

  // Who else may reach a worker machine: a plugin that runs something on one (a remote browser) asks this port, never the link.
  provides: { remotes: RemotesPort },

  data: { subscribes: [DevicesChanged] },
});
