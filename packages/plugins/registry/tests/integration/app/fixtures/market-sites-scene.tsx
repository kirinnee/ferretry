/** Real site screens and existing public review, with invented answers and a browser-folder port. */
import { createRoot } from 'react-dom/client';
import { DaemonCallError } from '@ferretry/app';
import { AddRegistryEntry } from '../../../../app/features/registries/registry-row-tools.tsx';
import { RegistrySurface } from '../../../../app/features/registries/registries-surface.tsx';
import { PublicInstallSheet } from '../../../../app/features/registries/public-install-sheet.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { RegistryInstallPreviewSchema } from '../../../../contract/wire/index.ts';
import { fakeClient } from '../../../unit/app/support/registry-client.ts';
import { installPreview, ownedRegistry } from '../../../unit/app/support/registry-views.ts';
import { memoryFolder, offersOf, site, sitePreview, SITE_ID } from '../../../unit/app/sites/support.ts';
import { AddressedFind } from '../../../unit/app/support/find-addressed.tsx';
import { findClient, item, list, page } from '../../../unit/app/support/find-fake.ts';
import { fakeMembers } from '../../../unit/app/support/shared-screens.ts';

const params = new URLSearchParams(location.search);
const mode = params.get('mode') === 'dark' ? 'dark' : 'light';
Object.assign(document.documentElement.dataset, { style: 'studio', palette: 'studio', mode, theme: `studio-${mode}` });
const preview = await sitePreview();
const folder = memoryFolder();
const conflict = memoryFolder('my-folder', { 'my-notes.md': 'Keep my notes.' });
const seen = window as unknown as {
  __folderWrites: typeof folder.writes;
  __siteCalls: typeof fake.calls;
  __copied: string[];
  __conflict: boolean;
};
seen.__folderWrites = folder.writes;
seen.__copied = [];
seen.__conflict = false;
Object.defineProperty(window, 'showDirectoryPicker', {
  configurable: true,
  value: params.get('picker') === 'none' ? undefined : async () => (seen.__conflict ? conflict.handle : folder.handle),
});
Object.defineProperty(navigator, 'clipboard', {
  configurable: true,
  value: {
    writeText: async (text: string) => {
      seen.__copied.push(text);
    },
  },
});
let sites = [
  site({ readAt: new Date(Date.now() - 5 * 60_000).toISOString() }),
  site({
    id: 'site:bbbbbbbbbbbb',
    name: 'archive.example.org',
    state: 'failed',
    rows: 8,
    readAt: new Date(Date.now() - 86_400_000).toISOString(),
    note: 'The host did not answer. The last read is still here.',
  }),
];
const { publisher: _publisher, ...base } = installPreview();
const publicReview = RegistryInstallPreviewSchema.parse({
  ...base,
  provenance: {
    source: 'public',
    url: 'https://market.example.org/v0.1/servers',
    namespace: 'io.github.kirin/weather',
    revision: '2.3.4',
    signedByPerson: false,
    sourceKey: SITE_ID,
    kind: 'mcp',
    name: 'weather',
    digest: `sha256:${'a'.repeat(64)}`,
  },
  target: { scope: 'machine' },
  destination: 'the MCP setup weather on this machine',
  review: [{ label: 'Starts', text: 'npx -y @example/weather@2.3.4', document: false }],
  secrets: [],
  warnings: [],
});
const fake = fakeClient({
  'GET /v1/registry-sites': () => ({ sites }),
  'POST /v1/registry-sites/offers': body => {
    const { address } = body as { address: string };
    if (address.includes('refused'))
      throw new DaemonCallError(422, 'site_refused', 'This address is not a public HTTPS site.');
    return offersOf({ id: 'site:cccccccccccc', name: 'new.example.org' });
  },
  'POST /v1/registry-sites': body => {
    const { address } = body as { address: string };
    if (address.includes('refused'))
      throw new DaemonCallError(422, 'site_refused', 'This address is not a public HTTPS site.');
    const added = site({
      id: 'site:cccccccccccc',
      name: 'new.example.org',
      address,
      state: 'reading',
      rows: 0,
      readAt: undefined,
    });
    sites = [...sites, added];
    return added;
  },
  [`DELETE /v1/registry-sites/${encodeURIComponent(SITE_ID)}`]: () => {
    sites = sites.filter(row => row.id !== SITE_ID);
    return { removed: SITE_ID };
  },
  'GET /v1/registries': () => ({ registries: [ownedRegistry({ publisherName: 'Studio' })] }),
  'GET /v1/registries?sourceState=1': () => ({ registries: [ownedRegistry({ publisherName: 'Studio' })] }),
  'GET /v1/registry-links': () => ({ links: [] }),
  'POST /v1/registry-site/preview': () => preview,
  'POST /v1/registry-installs/machine/public-preview': () => publicReview,
});
seen.__siteCalls = fake.calls;
const connection = daemonConnection({ daemonId: 'alpha', daemonName: 'Studio' });
const source = { id: SITE_ID, name: 'market.example.org', type: 'public' as const };
const find = findClient(() =>
  page(
    [
      item(1, {
        kind: 'mcp',
        name: 'weather',
        summary: 'Weather from a public marketplace site.',
        list: source,
        signed: false,
        version: '2.3.4',
      }),
    ],
    { lists: [list(SITE_ID, { ...source, state: 'ready', readAt: site().readAt })] },
  ),
);
createRoot(document.getElementById('root') as HTMLElement).render(
  params.get('screen') === 'find' ? (
    <AddressedFind
      client={find.client}
      members={fakeMembers({ list: async () => [] }).members}
      machines={[]}
      onAddRegistry={() => {}}
    />
  ) : params.get('screen') === 'public' ? (
    <PublicInstallSheet
      connection={connection}
      host={{ createClient: fake.factory, projects: [], runtimes: [] }}
      initial={{
        kind: 'mcp',
        name: 'Weather',
        locator: { type: 'list', list: SITE_ID, key: 'io.github.kirin/weather', version: '2.3.4' },
      }}
      onClose={() => {}}
    />
  ) : (
    <main className="mx-auto flex max-w-2xl flex-col gap-md p-panel">
      <h1 className="m-0 text-row font-semibold text-fg">
        {params.get('screen') === 'make' ? 'My registries' : 'Add a registry'}
      </h1>
      {params.get('screen') === 'make' ? (
        <RegistrySurface connection={connection} createClient={fake.factory} />
      ) : (
        <AddRegistryEntry host={{ connection, createClient: fake.factory }} />
      )}
    </main>
  ),
);
