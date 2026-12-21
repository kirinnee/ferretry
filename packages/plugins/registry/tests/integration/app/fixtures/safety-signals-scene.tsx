/** Real review sheet and site list with the safety signals on them; only the daemon answers are scripted. */
import { createRoot } from 'react-dom/client';
import { PublicInstallSheet } from '../../../../app/features/registries/public-install-sheet.tsx';
import { MarketplaceSites } from '../../../../app/features/sites/marketplace-sites.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { RegistryInstallPreviewSchema } from '../../../../contract/wire/index.ts';
import { fakeClient } from '../../../unit/app/support/registry-client.ts';
import { installPreview } from '../../../unit/app/support/registry-views.ts';
import { offersOf, site } from '../../../unit/app/sites/support.ts';

const params = new URLSearchParams(location.search);
const mode = params.get('mode') === 'dark' ? 'dark' : 'light';
const kind = params.get('case') ?? 'new';
Object.assign(document.documentElement.dataset, { style: 'studio', palette: 'studio', mode, theme: `studio-${mode}` });
const day = 86_400_000;
const locator = { type: 'list' as const, list: 'mcp-registry', key: 'io.example/weather', version: '2.3.4' };
const origin = {
  source: 'public',
  url: 'https://registry.modelcontextprotocol.io/v0.1/servers/io.example%2Fweather/versions/2.3.4',
  namespace: 'io.example/weather',
  revision: '2.3.4',
  signedByPerson: false,
  sourceKey: 'public-example',
  kind: 'mcp',
  name: 'weather',
  digest: `sha256:${'a'.repeat(64)}`,
};
const { publisher: _publisher, ...base } = installPreview();
const waiting = kind === 'new';
const preview = RegistryInstallPreviewSchema.parse({
  ...base,
  provenance: origin,
  target: { scope: 'machine' },
  destination: 'the MCP setup weather on this machine',
  review: [
    { label: 'Starts', text: 'npx -y @example/weather@2.3.4 --mode=read-only', document: false },
    { label: 'Network host', text: 'weather.example.org', document: false },
  ],
  secrets: [],
  publishedAt: new Date(Date.now() - (waiting ? day : 20 * day)).toISOString(),
  ...(waiting ? { waitsUntil: new Date(Date.now() + 2 * day + 60_000).toISOString() } : {}),
  warnings: waiting
    ? [
        {
          code: 'brand-new',
          text: 'Published 1 day ago. New items have had little time for anyone to notice a problem. Public items wait 3 days unless you choose Download now.',
        },
        { code: 'looks-like-another', text: 'Looks like weather-tools, which you already have.' },
      ]
    : [
        { code: 'looks-like-another', text: 'Looks like github, a well-known name.' },
        {
          code: 'tells-to-run',
          text: 'This skill’s text asks a ferret to run commands and reach the web: SKILL.md. A ferret follows what a skill says, so read it before installing.',
        },
      ],
});
const fake = fakeClient({
  'POST /v1/registry/public/open': () => ({
    locator,
    source: 'public',
    fetchedFrom: origin.url,
    items: [{ kind: 'mcp', name: 'weather', summary: 'Forecasts without a key.' }],
  }),
  'POST /v1/registry-installs/machine/public-preview': () => preview,
  'GET /v1/registry-sites': () => ({ sites: [site()] }),
  'POST /v1/registry-sites/offers': () =>
    offersOf({
      offers: Array.from({ length: 25 }, (_, index) => ({
        name: index === 0 ? 'io.example/weather' : `io.example/server-${index}`,
        kind: 'mcp' as const,
        version: `1.${index}.0`,
      })),
      more: true,
      total: 40,
    }),
});
const connection = daemonConnection({ daemonId: 'alpha' });
const root = document.getElementById('root');
if (root === null) throw new Error('The safety scene has no root.');
createRoot(root).render(
  kind === 'offers' ? (
    <div className="mx-auto max-w-[640px] p-4">
      <MarketplaceSites connection={connection} createClient={fake.factory} />
    </div>
  ) : (
    <PublicInstallSheet
      connection={connection}
      initial={{ locator, name: 'Weather', kind: 'mcp' }}
      host={{ createClient: fake.factory, readProjects: async () => [] }}
      onClose={() => {}}
    />
  ),
);
