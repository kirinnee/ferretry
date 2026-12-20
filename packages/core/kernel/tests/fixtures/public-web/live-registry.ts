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
          const commit = '7fd1a60b01f91b314f59951f9f967c57ef6ee7cfb';
          const urls = [
            'https://api.github.com/',
            `https://codeload.github.com/octocat/Hello-World/zip/${commit}`,
            `https://raw.githubusercontent.com/octocat/Hello-World/${commit}/README`,
            'https://registry.modelcontextprotocol.io/v0.1/servers?limit=1',
          ];
          const results: string[] = [];
          for (const url of urls) {
            const response = await port.get(url, { maxBytes: 1024 * 1024, maxHeaderBytes: 32768, timeoutMs: 10000 });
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
