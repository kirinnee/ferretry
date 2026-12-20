/** Only fixed fake metadata; the shipped page, review and theme rules are real. */
import { createRoot } from 'react-dom/client';
import { OpenDownloadLink } from '../../../../app/features/registries/open-download-link.tsx';
import { LinkInstallSheet } from '../../../../app/features/registries/link-install-sheet.tsx';
import { DownloadLinkTab } from '../../../../app/lib/download-link-tab.ts';
import { DownloadNotSpent } from '../../../../app/lib/download-link-network.ts';
import { useState } from 'react';
import { Button } from '@ferretry/app/ui';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { RegistryLinkOpenedSchema, LINK_GONE_SENTENCE } from '../../../../contract/wire/index.ts';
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
  kind: scene === 'skill-review' ? ('skill' as const) : ('mcp' as const),
  name: scene === 'skill-review' ? 'pdf-tools' : 'weather',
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
    target:
      scene === 'skill-review'
        ? { scope: 'project', projectRoot: '/work/design', harness: 'claude' }
        : { scope: 'machine' },
    secrets: [],
    warnings: [],
    review:
      scene === 'skill-review'
        ? [{ label: 'Skill file SKILL.md', text: '# PDF tools\nSplit, merge and review PDFs.\n', document: true }]
        : [
            { label: 'Starts', text: 'npx -y @example/weather@3.0.0 --read-only', document: false },
            { label: 'Network host', text: 'weather.example.test', document: false },
          ],
  }),
  provenance,
  destination:
    scene === 'skill-review' ? '/work/design/.claude/skills/pdf-tools/' : 'the MCP setup weather on this machine',
  publisher: { daemonId: publisher, name: provenance.publisherName, firstSeen: true },
};
const fake = fakeClient({
  'GET /v1/registry/links/ready': () => ({
    ready: true,
    scopes: scene === 'no-permission' ? [] : ['machine', 'project', 'runtime'],
  }),
  'POST /v1/registry-installs/machine/link-preview': () => preview,
  'POST /v1/registry-installs/project/link-preview': () => preview,
});
const connection = daemonConnection({ daemonId: 'alpha' });
const host = { createClient: fake.factory, projects: [{ path: '/work/design', name: 'Design' }], runtimes: [] };
const tab = new DownloadLinkTab(undefined);
tab.seed({ key: 'A'.repeat(43), bundleId: 'A'.repeat(22), publisher, storeOrigin: 'https://links.example.test' });
const root = document.getElementById('root');
if (root === null) throw Error('scene root missing');
function Scene() {
  const [picking, setPicking] = useState(false);
  const [answer, setAnswer] = useState<
    ((value: { machine: { connection: typeof connection; name: string }; host: typeof host }) => void) | null
  >(null);
  const choose = async () =>
    scene === 'two-machines'
      ? await new Promise<{ machine: { connection: typeof connection; name: string }; host: typeof host }>(resolve => {
          setAnswer(() => resolve);
          setPicking(true);
        })
      : { machine: { connection, name: 'Mira’s laptop' }, host };
  return scene === 'review' || scene === 'review-button' || scene === 'skill-review' ? (
    <LinkInstallSheet
      connection={connection}
      host={host}
      opened={opened}
      scopes={['machine', 'project', 'runtime']}
      onClose={() => {}}
    />
  ) : picking ? (
    <div className="kt-panel mx-auto flex max-w-[680px] flex-col gap-sm p-4">
      <h1 className="m-0 text-row">Install on which machine?</h1>
      {['Mira’s laptop', 'Studio desktop'].map(name => (
        <Button
          key={name}
          className="min-h-11"
          onClick={() => {
            answer?.({ machine: { connection, name }, host });
            setPicking(false);
          }}
        >
          {name}
        </Button>
      ))}
    </div>
  ) : (
    <OpenDownloadLink
      tab={tab}
      defaultStore={undefined}
      pairedCount={scene === 'unpaired' ? 0 : 1}
      choose={choose}
      knownName={async () => undefined}
      onPair={() => {}}
      onClose={() => {}}
      network={{
        peek: async () => {
          if (scene === 'gone') throw Error(LINK_GONE_SENTENCE);
          return { version: 1, kind: 'one-time', expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
        },
        open: async () => {
          if (scene === 'rate-limited') throw new DownloadNotSpent(17);
          throw Error('scene never spends a link');
        },
      }}
    />
  );
}
createRoot(root).render(<Scene />);
