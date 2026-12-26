/** THROWAWAY (never merged), for the website: the REAL registry sheets (signed link review, make-a-link) over a scripted machine, MADE-UP data only, ROUND 2. ?theme=studio-light|studio-dark &piece=review-mcp|review-skill|origin-skill|make-link */
import { createRoot } from 'react-dom/client';
import { DownloadLinkSheet } from '../../../../app/features/registries/download-link-sheet.tsx';
import { LinkInstallSheet } from '../../../../app/features/registries/link-install-sheet.tsx';
import { PublicReview } from '../../../../app/features/registries/public-install-sheet.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import {
  OwnedRegistryLinkSchema,
  RegistryInstallPreviewSchema,
  RegistryLinkOpenedSchema,
  registryLinkUrl,
} from '../../../../contract/wire/index.ts';
import { fakeClient } from '../../../unit/app/support/registry-client.ts';
import { downloadPreview } from '../../../unit/app/support/download-links.ts';
import { installPreview } from '../../../unit/app/support/registry-views.ts';

const params = new URLSearchParams(location.search);
const theme = params.get('theme') ?? 'studio-light';
const piece = params.get('piece') ?? 'review-mcp';
const html = document.documentElement;
html.dataset.style = 'studio';
html.dataset.palette = 'studio';
html.dataset.mode = theme.endsWith('dark') ? 'dark' : 'light';
html.dataset.theme = theme;
document.body.style.margin = '0';

// Made-up ids in the real formats (a daemon id is base64url; its first 10 signs the link).
const PUBLISHER = 'fy_daemon_K4pX9mQ2rT6wLn3vB7yC5dH8sJ2fG1eZ4aU0cPbD3iE';
const DIGEST = 'sha256:9f3c7a1e5b2d8046c1d9a7b3e5f0246813c7e9b2a4d6f8013579c2e4b6a8d1f0';
const ITEM = 'itm_7hKp2Mq9Xz4Rb6Nw3Ld1Yc';
const PREVIEW_ID = 'cip_4Tg8Nk1Jw5Zx7Rv2Qm6Pb3';
const LINK_ID = 'lnk_9cWd3Fh6Js1Kp4Mn7Qr2Tx';
const BUNDLE = '5Rw8Kd2Nq7Xz4Jm6Pb3Tva';
const KEY = 'T6wLn3vB7yC5dH8sJ2fG1eZ4aU0cPbD3iEK4pX9mQ2r';

const daysAgo = (d: number): string => new Date(Date.now() - d * 86_400_000).toISOString();
/** Made-up moments on the one story day, Oct 29 (a year ahead, so the link is live at the real clock): the review ends at 18:05, the link at 17:30. */
const REVIEW_ENDS = '2031-10-29T18:05:00.000Z';
const LINK_ENDS = '2031-10-29T17:30:00.000Z';
const LINK_MADE = '2031-10-29T16:00:00.000Z';

const connection = daemonConnection({ daemonId: 'alpha', daemonName: 'Studio' });
// Every field of the unit fixture is replaced below; the spread only keeps the shape the schema accepts.
const { publisher: _p, ...rest } = installPreview();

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
const TRIM_SH = [
  '#!/usr/bin/env sh',
  '# Remove filler words from a transcript.',
  'sed -e "s/\\bum\\b//g" -e "s/\\buh\\b//g" "$1"',
].join('\n');
const FILES = [
  { label: 'Skill file SKILL.md', text: SKILL_MD, document: true },
  { label: 'Skill file trim.sh (executable in source)', text: TRIM_SH, document: true },
];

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
  expiresAt: REVIEW_ENDS,
  provenance: linkProvenance('mcp', 'team-notes'),
  publisher: { daemonId: PUBLISHER, name: 'kai-laptop', firstSeen: false },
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
  mcpUse: { everywhere: true, profiles: [] },
});
const skillPreview = RegistryInstallPreviewSchema.parse({
  ...rest,
  previewId: PREVIEW_ID,
  expiresAt: REVIEW_ENDS,
  provenance: linkProvenance('skill', 'meeting-notes'),
  publisher: { daemonId: PUBLISHER, name: 'kai-laptop', firstSeen: false },
  target: { scope: 'project', projectRoot: '/work/mika-notes', harness: 'claude' },
  destination: 'Mika notes › .claude/skills/meeting-notes',
  review: FILES,
  secrets: [],
  warnings: [],
  publishedAt: daysAgo(12),
});
const opened = (kind: 'skill' | 'mcp', name: string) =>
  RegistryLinkOpenedSchema.parse({
    openedId: PREVIEW_ID,
    expiresAt: REVIEW_ENDS,
    provenance: linkProvenance(kind, name),
    summary: kind === 'mcp' ? 'Search and add to the team notes' : 'Turn a call into short notes',
    kind: 'one-time',
  });

const made = {
  link: OwnedRegistryLinkSchema.parse({
    linkId: LINK_ID,
    itemId: ITEM,
    name: 'meeting-notes',
    itemKind: 'skill',
    version: 3,
    kind: 'one-time',
    state: 'live',
    createdAt: LINK_MADE,
    servedSince: LINK_MADE,
    expiresAt: LINK_ENDS,
    opens: 0,
  }),
  url: registryLinkUrl('https://app.nova-team.example', {
    bundleId: BUNDLE,
    key: KEY,
    publisher: PUBLISHER,
  }),
};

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
  'GET /v1/registry-links/store': () => ({ available: true, sentence: 'Ready' }),
  'POST /v1/registry-links/preview': () =>
    downloadPreview({
      itemId: ITEM,
      name: 'meeting-notes',
      itemKind: 'skill',
      summary: 'Turn a call into short notes',
      version: 3,
      digest: DIGEST,
      review: FILES,
    }),
  'POST /v1/registry-links': () => made,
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
      locator={{ openedId: PREVIEW_ID, expiresAt: REVIEW_ENDS }}
      target={piece === 'review-skill' ? { scope: 'project', projectRoot: '/work/mika-notes', harness: 'claude' } : { scope: 'machine' }}
      name={piece === 'review-skill' ? 'meeting-notes' : 'team-notes'}
      isMcp={piece !== 'review-skill'}
      queryOmitted={false}
      branchNote={undefined}
      onClose={noop}
    />
  );
createRoot(root).render(sheet);
