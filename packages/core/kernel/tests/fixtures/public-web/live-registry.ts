/** Opt-in test-build registry for one server smoke; never part of the shipped registry or offline test tiers. */
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { publicWeb } from '../../../host/public-web/lib/get.ts';
import { publicWebFor } from '../../../host/public-web/index.ts';
import { httpsWebIO } from '../../../host/public-web/adapters/https.ts';
import { systemClock } from '../../../host/adapters/clock.ts';

const manifest = definePlugin({
  id: 'registry',
  title: 'Public web live smoke',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  permissions: { publicWeb: true },
  selftest: ['public-web-live'],
});
export const daemonImplementations = [
  implementDaemon(manifest, {
    build: () => ({}),
    selftest: {
      'public-web-live': {
        label: 'pubweb-live',
        run: async () => {
          const port = publicWebFor(manifest, publicWeb(httpsWebIO(systemClock())));
          const limits = { maxBytes: 1024 * 1024, maxHeaderBytes: 32768, timeoutMs: 10000 };
          const first = await port.get('https://api.github.com/repos/octocat/Hello-World/commits/master', limits);
          const metadata: unknown = JSON.parse(new TextDecoder().decode(first.body));
          const commit =
            typeof metadata === 'object' && metadata !== null && 'sha' in metadata ? metadata.sha : undefined;
          if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/u.test(commit))
            throw new Error('GitHub returned no full commit pin.');
          const urls = [
            `https://codeload.github.com/octocat/Hello-World/zip/${commit}`,
            `https://raw.githubusercontent.com/octocat/Hello-World/${commit}/README`,
            'https://registry.modelcontextprotocol.io/v0.1/servers?limit=1',
          ];
          const results = [`api.github.com: HTTP ${String(first.status)}, ${String(first.body.byteLength)} bytes`];
          for (const url of urls) {
            const response = await port.get(url, limits);
            results.push(
              `${new URL(url).hostname}: HTTP ${String(response.status)}, ${String(response.body.byteLength)} bytes`,
            );
          }
          return results.join('; ');
        },
      },
    },
  }),
];
