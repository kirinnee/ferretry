import { jsonResponse } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { LINK_CLOSES, RemotesAnswerSchema } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { acceptLink } from './lib/accept.ts';
import { RemoteChannels } from './lib/channels.ts';
import { WorkerRegistry } from './lib/registry.ts';
import { remotesApi } from './lib/port.ts';

/**
 * Remotes (daemon half): the registry of worker machines whose links are up, and the one socket they dial.
 *
 * WHO MAY CALL IS GATE'S, TWICE OVER. The link route declares `principal: 'worker'`, so Gate admits a registered worker
 * there and nobody else, and refuses that worker everywhere else (docs/grants.md); the accept asks again. The list is a
 * person's read of fleet state; a worker never reaches it.
 */
export default implementDaemon(manifest, {
  build({ kernel, uses }) {
    const registry = new WorkerRegistry();
    const channels = new RemoteChannels(registry, kernel.clock, kernel.log.child('remotes'));
    return {
      routes: {
        'GET /v1/remotes': async () => jsonResponse(RemotesAnswerSchema.parse({ workers: registry.list() })),
      },
      sockets: {
        'GET /v1/remotes/link': acceptLink({ registry, clock: kernel.clock, log: kernel.log.child('remotes') }),
      },
      provides: {
        remotes: {
          ...remotesApi(registry, channels),
          registered: async () => {
            const access = uses.access.current();
            if (access === undefined)
              throw new Error('Registered workers are unavailable. Enable Access before approving workers.');
            return (await access.devices())
              .filter(device => device.platform === 'worker')
              .map(device => ({ id: String(device.id), name: device.name }));
          },
        },
      },
      subscribers: {
        // The session layer ends a revoked device's sessions itself; this is the plugin's own end of it, so a link
        // (and, later, its tabs) is gone the moment the record is, whatever order the two hear it in.
        'access.devices-changed': async ({ device, change }) => {
          if (change === 'revoked' || change === 'expired') registry.end(String(device), LINK_CLOSES.revoked);
        },
      },
    };
  },
});
