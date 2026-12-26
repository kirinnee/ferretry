/** THROWAWAY (never merged), for the website: the REAL registry sheets (signed link review, make-a-link) over a scripted machine, MADE-UP data only. ?theme=studio-light|studio-dark &piece=... */
import { createRoot } from 'react-dom/client';
import { DownloadLinkSheet } from '../../../../app/features/registries/download-link-sheet.tsx';
import { LinkInstallSheet } from '../../../../app/features/registries/link-install-sheet.tsx';
import { PublicReview } from '../../../../app/features/registries/public-install-sheet.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { RegistryInstallPreviewSchema, RegistryLinkOpenedSchema } from '../../../../contract/wire/index.ts';
import { fakeClient } from '../../../unit/app/support/registry-client.ts';
import { downloadPreview, madeDownload } from '../../../unit/app/support/download-links.ts';
import { DIGEST, ITEM, PREVIEW_ID, installPreview } from '../../../unit/app/support/registry-views.ts';

const params = new URLSearchParams(location.search);
const theme = params.get('theme') ?? 'studio-light';
const piece = params.get('piece') ?? 'review-mcp';
const html = document.documentElement;
html.dataset.style = 'studio';
html.dataset.palette = 'studio';
html.dataset.mode = theme.endsWith('dark') ? 'dark' : 'light';
html.dataset.theme = theme;
document.body.style.margin = '0';

const daysAgo = (d: number): string => new Date(Date.now() - d * 86_400_000).toISOString();
const later = (m: number): string => new Date(Date.now() + m * 60_000).toISOString();
const PUBLISHER = `fy_daemon_${'q3Xk'.repeat(10)}Xkq`;
const LINK_ID = `lnk_${'l'.repeat(22)}`;
const connection = daemonConnection({ daemonId: 'alpha', daemonName: 'Studio' });
const base = installPreview();
const { publisher: _p, ...rest } = base;

const SKILL_MD = [
  '# Meeting notes',
  '',
  'Turn a call transcript into short notes.',
  '',
  '1. List who was there.',
  '2. Write the decisions, one line each.',
  '3. List next steps with a name beside each.',
  '',
  'Keep every number exactly as it was said.',
].join('\n');
const CLEAN_SH = ['#!/usr/bin/env sh', '# Remove filler words from a transcript.', 'sed -e "s/\\bum\\b//g" -e "s/\\buh\\b//g" "$1"'].join('\n');

const linkProvenance = (kind: 'skill' | 'mcp', name: string) => ({
  source: 'link' as const,
  publisher: PUBLISHER,
  publisherName: 'kai-laptop',
  linkId: LINK_ID,
  itemId: ITEM,
  kind,
  name,
  version: 3,
  digest: DIGEST,
});

const mcpPreview = RegistryInstallPreviewSchema.parse({
  ...rest,
  previewId: PREVIEW_ID,
  expiresAt: later(10),
  provenance: linkProvenance('mcp', 'team-notes'),
  publisher: { daemonId: PUBLISHER, name: 'kai-laptop', firstSeen: true },
  target: { scope: 'machine' },
  destination: 'the MCP setup team-notes on this machine',
  review: [
    { label: 'Starts', text: 'npx -y @nova-team/notes-mcp@3.0.1 --read-only', document: false },
    { label: 'Network host', text: 'notes.nova-team.example', document: false },
    { label: 'Variable NOTES_REGION', text: 'west', document: false },
  ],
  secrets: [{ placeholder: 'NOTES_TOKEN' }],
  warnings: [],
  publishedAt: daysAgo(12),
});
const skillPreview = RegistryInstallPreviewSchema.parse({
  ...rest,
  previewId: PREVIEW_ID,
  expiresAt: later(10),
  provenance: linkProvenance('skill', 'meeting-notes'),
  publisher: { daemonId: PUBLISHER, name: 'kai-laptop', firstSeen: false },
  target: { scope: 'project', projectRoot: '/work/mika-notes', harness: 'claude' },
  destination: 'Mika notes › .claude/skills/meeting-notes',
  review: [
    { label: 'Skill file SKILL.md', text: SKILL_MD, document: true },
    { label: 'Skill file scripts/clean.sh (executable in source)', text: CLEAN_SH, document: true },
  ],
  secrets: [],
  warnings: [],
  publishedAt: daysAgo(12),
});
const opened = (kind: 'skill' | 'mcp', name: string) =>
  RegistryLinkOpenedSchema.parse({
    openedId: PREVIEW_ID,
    expiresAt: later(10),
    provenance: linkProvenance(kind, name),
    summary: kind === 'mcp' ? 'Search and add to the team notes' : 'Turn a call into short notes',
    kind: 'one-time',
  });

const fake = fakeClient({
  'POST /v1/registry-installs/machine/link-preview': () => mcpPreview,
  'POST /v1/registry-installs/project/link-preview': () => skillPreview,
  'POST /v1/registry-installs/runtime/link-preview': () => skillPreview,
  'GET /v1/secrets': () => ({
    v: 1,
    health: 'ready',
    secrets: [
      { name: 'NOTES_TOKEN', createdAt: daysAgo(30), updatedAt: daysAgo(30) },
      { name: 'DEPLOY_KEY', createdAt: daysAgo(60), updatedAt: daysAgo(60) },
    ],
    references: [],
  }),
  'GET /v1/registry-links/store': () => ({ available: true, origin: 'https://links.team-demo.example', sentence: 'Ready' }),
  'POST /v1/registry-links/preview': () =>
    downloadPreview({
      name: 'meeting-notes',
      itemKind: 'skill',
      summary: 'Turn a call into short notes',
      review: [
        { label: 'Skill file SKILL.md', text: SKILL_MD, document: true },
        { label: 'Skill file scripts/clean.sh (executable in source)', text: CLEAN_SH, document: true },
      ],
    }),
  'POST /v1/registry-links': () => madeDownload({ name: 'meeting-notes' }),
});

const noop = (): void => undefined;
const root = document.getElementById('root');
if (root === null) throw new Error('no root');
const sheet =
  piece === 'make-link' ? (
    <DownloadLinkSheet
      connection={connection}
      createClient={fake.factory}
      selection={{ itemId: ITEM, version: 3 }}
      label="meeting-notes"
      onClose={noop}
      copyText={async () => undefined}
      shareText={async () => undefined}
    />
  ) : piece === 'origin-skill' ? (
    <LinkInstallSheet
      connection={connection}
      host={{
        createClient: fake.factory,
        projects: [{ name: 'Mika notes', path: '/work/mika-notes' }],
        runtimes: [{ runtime: 'kai-claude', profiles: ['work'] }],
      }}
      opened={opened('skill', 'meeting-notes')}
      scopes={['machine', 'project', 'runtime']}
      onClose={noop}
    />
  ) : (
    <PublicReview
      connection={connection}
      createClient={fake.factory}
      locator={{ openedId: PREVIEW_ID, expiresAt: later(10) }}
      target={piece === 'review-skill' ? { scope: 'project', projectRoot: '/work/mika-notes', harness: 'claude' } : { scope: 'machine' }}
      name={piece === 'review-skill' ? 'meeting-notes' : 'team-notes'}
      isMcp={piece !== 'review-skill'}
      queryOmitted={false}
      branchNote={undefined}
      onClose={noop}
    />
  );
createRoot(root).render(sheet);
