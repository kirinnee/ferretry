import { definePlugin, route, settingsTab, socket, verb } from '@ferretry/kernel/manifest';
import { AccessPort, DevicesChanged } from '@ferretry/plugin-access/contract';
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
  kinds: ['view', 'command'],

  // The app and cli halves read and revoke the registered workers (Access's records) and mint their code through Access's own routes.
  uses: { access: AccessPort },
  /** What a phone screen (or any later user of a link) needs: who is linked, and each link's bytes. */
  provides: { remotes: RemotesPort },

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
    cli: [
      verb('remote', { summary: 'the remote machines that dial this one', args: [] }),
      verb('remote list', {
        default: true,
        summary: 'list the remote machines: online or not, and what each can run',
        args: [],
        options: [{ flag: '--json', help: 'print the machines as JSON instead of a table' }],
      }),
      verb('remote revoke', {
        summary: 'take a remote machine away: its link ends and it cannot dial back in',
        args: [{ name: 'machine', help: 'a machine id, or its name when exactly one machine has that name' }],
        options: [{ flag: '-y, --yes', help: 'skip the question; required when not on a terminal' }],
      }),
    ],
  },

  ui: {
    settings: [settingsTab('machines', { icon: 'server', group: 'devices-access', label: 'Machines', order: 24 })],
  },

  data: { subscribes: [DevicesChanged] },
});
