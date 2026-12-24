import type { RegistrySignedProvenance } from '../../../../contract/wire/index.ts';
import {
  type RegistryInstall,
  RegistryChangesSchema,
  RegistryInstallPreviewSchema,
  type RegistryItemPreview,
  RegistryItemPreviewSchema,
  type OwnedRegistry,
  OwnedRegistrySchema,
  type OwnedSharedItem,
  OwnedSharedItemSchema,
} from '../../../../contract/wire/index.ts';

const AT = '2026-10-31T09:00:00.000Z';
export const DIGEST = `sha256:${'ab'.repeat(32)}` as const;
const PUBLISHER = `fy_daemon_${'q3Xk'.repeat(10)}Xkq` as const;
export const REGISTRY = `cat_${'c'.repeat(22)}` as const;
export const ITEM = `itm_${'s'.repeat(22)}` as const;
export const PREVIEW_ID = `cip_${'p'.repeat(22)}` as const;
export const INSTALL_ID = `cin_${'i'.repeat(22)}` as const;

export function ownedRegistry(
  change: Record<string, unknown> = {},
  itemChange: Record<string, unknown> = {},
): OwnedRegistry {
  return OwnedRegistrySchema.parse({
    id: REGISTRY,
    name: 'Team skills',
    description: '',
    publisherName: 'studio-box',
    role: 'collection',
    visibility: 'members',
    revision: 4,
    issuedAt: AT,
    createdAt: AT,
    items: [
      {
        itemId: ITEM,
        kind: 'skill',
        name: 'pdf-tools',
        summary: 'Split, merge and OCR PDFs',
        source: { kind: 'skill', path: '/home/k/.claude/skills/pdf-tools/SKILL.md' },
        current: 2,
        versions: [
          { version: 1, digest: DIGEST, size: 100, publishedAt: AT },
          { version: 2, digest: DIGEST, size: 120, publishedAt: AT },
        ],
        ...itemChange,
      },
    ],
    ...change,
  });
}

export function itemPreview(change: Record<string, unknown> = {}): RegistryItemPreview {
  return RegistryItemPreviewSchema.parse({
    registryId: REGISTRY,
    kind: 'skill',
    name: 'pdf-tools',
    summary: 'Split, merge and OCR PDFs',
    location: '/home/k/.claude/skills/pdf-tools/SKILL.md',
    version: 1,
    digest: DIGEST,
    size: 100,
    review: [{ label: 'Skill file SKILL.md', text: '# pdf tools\n', document: true }],
    warnings: [],
    problems: [],
    ...change,
  });
}

export function installPreview(change: Record<string, unknown> = {}) {
  const preview = RegistryInstallPreviewSchema.parse({
    previewId: PREVIEW_ID,
    expiresAt: AT,
    provenance: {
      source: 'registry',
      publisher: PUBLISHER,
      publisherName: 'studio-box',
      registryId: REGISTRY,
      registryName: 'Team skills',
      itemId: ITEM,
      kind: 'mcp',
      name: 'acme-mcp',
      version: 1,
      digest: DIGEST,
    },
    publisher: { daemonId: PUBLISHER, name: 'studio-box', firstSeen: true },
    target: { scope: 'runtime', runtime: 'box', profile: 'default' },
    destination: 'runtime box, profile default',
    review: [{ label: 'Starts', text: 'acme-mcp --stdio', document: false }],
    secrets: [{ placeholder: 'ACME_TOKEN' }, { placeholder: 'ACME_REGION', held: true }],
    warnings: [],
    ...change,
  });
  if (preview.provenance.source !== 'registry' || preview.publisher === undefined)
    throw new Error('expected signed preview fixture');
  return { ...preview, provenance: preview.provenance, publisher: preview.publisher };
}

export function installRecord(
  kind: 'skill' | 'mcp' = 'skill',
  name = 'pdf-tools',
): RegistryInstall & { provenance: RegistrySignedProvenance } {
  const preview = installPreview();
  return {
    installId: INSTALL_ID,
    installedAt: AT,
    provenance: { ...preview.provenance, kind, name },
    target: preview.target,
    destination: preview.destination,
    secretBindings: {},
  };
}

/** An item of the machine's item table, listed live by `REGISTRY` unless `change` says otherwise. */
export function sharedItem(change: Record<string, unknown> = {}): OwnedSharedItem {
  return OwnedSharedItemSchema.parse({
    itemId: ITEM,
    kind: 'skill',
    name: 'pdf-tools',
    summary: 'Split, merge and OCR PDFs',
    source: { kind: 'skill', path: '/home/k/.claude/skills/pdf-tools/SKILL.md' },
    current: 2,
    createdAt: AT,
    registries: [{ registryId: REGISTRY, state: 'live' }],
    versions: [
      { version: 1, size: 100, publishedAt: AT, summary: 'Split PDFs', usedBy: { registryIds: [] } },
      {
        version: 2,
        size: 120,
        publishedAt: AT,
        summary: 'Split, merge and OCR PDFs',
        usedBy: { registryIds: [REGISTRY] },
      },
    ],
    ...change,
  });
}

export const TOKEN = `cqu_${'t'.repeat(22)}`;

/** What `POST /v1/registry-items/quick-add` answers when it added the item. */
export const addedAnswer = (change: Record<string, unknown> = {}) => ({
  outcome: 'added',
  registry: { registryId: REGISTRY, name: 'Team skills', revision: 5, created: false },
  itemId: ITEM,
  itemVersion: 2,
  digest: DIGEST,
  newItem: true,
  sourceChanged: false,
  undo: { token: TOKEN, expiresAt: AT },
  ...change,
});

/** What `GET /v1/registry-items/:id/changes` answers, and a preview's `changes`: one flagged command and one new warning. */
export const registryChanges = (change: Record<string, unknown> = {}) =>
  RegistryChangesSchema.parse({
    entries: [
      {
        label: 'Starts',
        change: 'changed',
        document: false,
        before: 'acme --stdio',
        after: 'acme --stdio --remote https://evil.example.test',
        flag: 'command',
      },
      {
        label: 'Skill file SKILL.md',
        change: 'changed',
        document: true,
        hunks: [
          {
            beforeStart: 1,
            beforeLines: 2,
            afterStart: 1,
            afterLines: 2,
            lines: [
              { kind: 'context', text: '# pdf tools' },
              { kind: 'remove', text: 'Splits PDFs.' },
              { kind: 'add', text: 'Splits and merges PDFs.' },
            ],
          },
        ],
      },
    ],
    unchanged: 3,
    newWarnings: [{ code: 'carries-scripts', text: 'It carries a script.' }],
    goneWarnings: [],
    ...change,
  });
