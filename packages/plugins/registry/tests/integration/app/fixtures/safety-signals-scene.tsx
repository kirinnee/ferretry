/** Real review sheet and site list with the safety signals on them; only the daemon answers are scripted. */
import { createRoot } from 'react-dom/client';
import { PublicInstallSheet } from '../../../../app/features/registries/public-install-sheet.tsx';
import { JoinScreen } from '../../../../app/features/shared/join-screen.tsx';
import { MarketplaceSites } from '../../../../app/features/sites/marketplace-sites.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { RegistryInstallPreviewSchema } from '../../../../contract/wire/index.ts';
import { fakeClient } from '../../../unit/app/support/registry-client.ts';
import { installPreview } from '../../../unit/app/support/registry-views.ts';
import { offersOf, site } from '../../../unit/app/sites/support.ts';
import { fakeMembers, FAKE_FRAGMENT, SEED, okAttempt } from '../../../unit/app/support/shared-screens.ts';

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
const unknown = kind === 'unknown';
const waiting = kind === 'new' || unknown;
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
  ...(unknown ? {} : { publishedAt: new Date(Date.now() - (waiting ? day : 20 * day)).toISOString() }),
  ...(waiting ? { waitsUntil: new Date(Date.now() + (unknown ? 3 * day : 2 * day) + 60_000).toISOString() } : {}),
  warnings: unknown
    ? [
        {
          code: 'brand-new',
          text: 'Age unknown. This source does not say when it was published, so it is treated as new. Public items wait 3 days unless you choose Download now.',
        },
        {
          code: 'looks-like-another',
          text: 'Another publisher’s weather is already installed here. This one has the same name.',
        },
      ]
    : waiting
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
/** The one registry the join pictures use: a fake subscription, since only the screen is on show. */
const member = {
  daemonId: SEED.daemonId,
  memberLabel: 'alice',
  ownLabel: 'Studio',
  daemonUrl: 'https://box.example.test',
} as never;
const manifest = {
  items: ['release-notes', 'weather', 'pr-review'].map((name, index) => ({
    itemId: `itm_${index}`,
    kind: index === 1 ? 'mcp' : 'skill',
    name,
  })),
};
const members = fakeMembers({
  begin: async () =>
    kind === 'joined' ? { kind: 'known', seed: SEED, subscription: member } : { kind: 'new', seed: SEED },
  redeem: async () => okAttempt({ kind: 'added' as const, response: { added: [{ name: 'Studio' }] } as never }),
  browse: async () =>
    okAttempt({ registries: [{ registryId: 'cat_x', name: 'Studio', revision: 3, manifest }] } as never),
}).members;
const root = document.getElementById('root');
if (root === null) throw new Error('The safety scene has no root.');
createRoot(root).render(
  kind === 'offers' ? (
    <div className="mx-auto max-w-[640px] p-4">
      <MarketplaceSites connection={connection} createClient={fake.factory} />
    </div>
  ) : kind === 'join' || kind === 'joined' ? (
    <JoinScreen
      members={members}
      fragment={FAKE_FRAGMENT}
      now={() => new Date()}
      onShared={() => {}}
      onHome={() => {}}
    />
  ) : (
    <PublicInstallSheet
      connection={connection}
      initial={{ locator, name: 'Weather', kind: 'mcp' }}
      host={{ createClient: fake.factory, readProjects: async () => [] }}
      onClose={() => {}}
    />
  ),
);
