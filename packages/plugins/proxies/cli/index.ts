import { implementCli } from '@ferretry/kernel/manifest';
import { ProxiesStatusSchema } from '../contract/index.ts';
import manifest from '../manifest.ts';

/** `fy proxies`: the pool and the machine switch in effect. A thin call on `GET /v1/proxies`; it prints no value because the route has none. */
export default implementCli(manifest, {
  build: ({ client, io }) => ({
    verbs: {
      proxies: async invocation => {
        try {
          const status = ProxiesStatusSchema.parse(await client.call('GET /v1/proxies'));
          if (invocation.options['json'] === true) {
            io.out(`${JSON.stringify(status)}\n`);
            return 0;
          }
          const { via, onDown, scope } = status.machine;
          const lines = [
            via === 'off'
              ? 'Machine: direct (no proxy)'
              : `Machine: via ${via}, if it is down: ${onDown}, covers ${scope.join(', ')}`,
            ...(status.pool.length === 0 ? ['Pool: empty'] : ['Pool:']),
            ...status.pool.map(
              proxy =>
                `  ${proxy.name}  ${proxy.url}${proxy.signsIn ? '  signs in' : ''}${proxy.usable ? '' : `  UNUSABLE: ${proxy.problem ?? 'a secret is missing'}`}`,
            ),
          ];
          io.out(`${lines.join('\n')}\n`);
          return 0;
        } catch (error) {
          io.err(`${error instanceof Error ? error.message : String(error)}\n`);
          return 1;
        }
      },
    },
  }),
});
