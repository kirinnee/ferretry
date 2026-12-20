/** Only fixed fake metadata; the shipped page, review and theme rules are real. */
import { createRoot } from 'react-dom/client';
import { OpenDownloadLink } from '../../../../app/features/registries/open-download-link.tsx';
import { LinkInstallSheet } from '../../../../app/features/registries/link-install-sheet.tsx';
import { DownloadLinkTab } from '../../../../app/lib/download-link-tab.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { RegistryLinkOpenedSchema, formatLinkFragment, LINK_GONE_SENTENCE } from '../../../../contract/wire/index.ts';
import { fakeClient } from '../../../unit/app/support/registry-client.ts';
import { installPreview } from '../../../unit/app/support/registry-views.ts';

const params = new URLSearchParams(location.search);
const mode = params.get('mode') === 'dark' ? 'dark' : 'light';
const scene = params.get('case') ?? 'unpaired';
Object.assign(document.documentElement.dataset, { style: 'studio', palette: 'studio', mode, theme: `studio-${mode}` });
const publisher = `fy_daemon_${'D'.repeat(43)}`;
const provenance = {
  source: 'link' as const,
  publisher,
  publisherName: 'Mira’s studio',
  linkId: `lnk_${'L'.repeat(22)}`,
  itemId: `itm_${'I'.repeat(22)}`,
  kind: 'mcp' as const,
  name: 'weather',
  version: 3,
  digest: `sha256:${'a'.repeat(64)}`,
};
const opened = RegistryLinkOpenedSchema.parse({
  openedId: `cip_${'C'.repeat(22)}`,
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  provenance,
  summary: 'Read local forecasts.',
  kind: 'one-time',
});
const preview = {
  ...installPreview({
    target: { scope: 'machine' },
    secrets: [],
    warnings: [],
    review: [
      { label: 'Starts', text: 'npx -y @example/weather@3.0.0 --read-only', document: false },
      { label: 'Network host', text: 'weather.example.test', document: false },
    ],
  }),
  provenance,
  destination: 'the MCP setup weather on this machine',
  publisher: { daemonId: publisher, name: provenance.publisherName, firstSeen: true },
};
const fake = fakeClient({
  'GET /v1/registry/links/ready': () => ({ ready: true }),
  'POST /v1/registry-installs/machine/link-preview': () => preview,
});
const connection = daemonConnection({ daemonId: 'alpha' });
const host = { createClient: fake.factory, projects: [], runtimes: [] };
const root = document.getElementById('root');
if (root === null) throw Error('scene root missing');
createRoot(root).render(
  scene === 'review' ? (
    <LinkInstallSheet connection={connection} host={host} opened={opened} onClose={() => {}} />
  ) : (
    <OpenDownloadLink
      fragment={formatLinkFragment({
        key: 'A'.repeat(43),
        bundleId: 'A'.repeat(22),
        publisher,
        storeOrigin: 'https://links.example.test',
      })}
      tab={new DownloadLinkTab(undefined)}
      defaultStore={undefined}
      pairedCount={scene === 'unpaired' ? 0 : 1}
      choose={async () => ({ machine: { connection, name: 'Mira’s laptop' }, host })}
      knownName={async () => undefined}
      onPair={() => {}}
      onClose={() => {}}
      network={{
        peek: async () => {
          if (scene === 'gone') throw Error(LINK_GONE_SENTENCE);
          return { version: 1, kind: 'one-time', expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
        },
        open: async () => {
          throw Error('scene never spends a link');
        },
      }}
    />
  ),
);
