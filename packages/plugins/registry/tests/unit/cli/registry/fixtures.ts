import {
  type AddRegistryItemRequest,
  type RegistryItemPreview,
  type RegistryItemPreviewRequest,
  type CreateRegistryRequest,
  type DeletedRegistry,
  type ExportRegistryRequest,
  type OwnedRegistry,
  type OwnedRegistryItem,
  type OwnedRegistryList,
  type OwnedSharedItem,
  type OwnedSharedItemList,
  type PublishRegistryVersionRequest,
  type PublishedRegistryItem,
  type SharedRegistryFile,
  SharedRegistryFileSchema,
  type UpdateRegistryRequest,
  type WithdrawnRegistryItem,
} from '../../../../contract/wire/index.ts';
import type {
  IRegistryFileWriter,
  IRegistryGateway,
  IRegistryOutput,
  IRegistryPrompt,
} from '../../../../cli/lib/registry/ports';

const PUBLISHER = `fy_daemon_${'P'.repeat(43)}`;
export const REGISTRY_ID = `cat_${'c'.repeat(22)}`;
export const OTHER_REGISTRY_ID = `cat_${'d'.repeat(22)}`;
export const SKILL_ID = `itm_${'s'.repeat(22)}`;
export const MCP_ID = `itm_${'m'.repeat(22)}`;
export const DIGEST = `sha256:${'0'.repeat(64)}`;
export const NEW_DIGEST = `sha256:${'1'.repeat(64)}`;
export const AT = '2026-10-31T09:00:00.000Z';
export const CWD = '/work/here';

export function skillItem(overrides: Partial<OwnedRegistryItem> = {}): OwnedRegistryItem {
  return {
    itemId: SKILL_ID,
    kind: 'skill',
    name: 'pdf-tools',
    summary: 'Split, merge and OCR PDFs',
    source: { kind: 'skill', path: '/home/u/.claude/skills/pdf-tools/SKILL.md' },
    sourceState: 'unchanged',
    current: 1,
    versions: [{ version: 1, digest: DIGEST, size: 120, publishedAt: AT }],
    ...overrides,
  };
}

export function mcpItem(overrides: Partial<OwnedRegistryItem> = {}): OwnedRegistryItem {
  return {
    itemId: MCP_ID,
    kind: 'mcp',
    name: 'github',
    summary: 'GitHub issues',
    source: { kind: 'mcp', id: 'mcp_1', name: 'github' },
    sourceState: 'unchanged',
    current: 1,
    versions: [{ version: 1, digest: DIGEST, size: 80, publishedAt: AT }],
    ...overrides,
  };
}

export function registry(overrides: Partial<OwnedRegistry> = {}): OwnedRegistry {
  return {
    id: REGISTRY_ID,
    name: 'Team tools',
    description: '',
    publisherName: 'laptop',
    role: 'collection',
    visibility: 'members',
    revision: 3,
    issuedAt: AT,
    createdAt: AT,
    items: [skillItem(), mcpItem()],
    ...overrides,
  };
}

export function sharedItem(overrides: Partial<OwnedSharedItem> = {}): OwnedSharedItem {
  return {
    itemId: SKILL_ID,
    kind: 'skill',
    name: 'pdf-tools',
    summary: 'Split, merge and OCR PDFs',
    source: { kind: 'skill', path: '/home/u/.claude/skills/pdf-tools/SKILL.md' },
    current: 1,
    createdAt: AT,
    registries: [{ registryId: REGISTRY_ID, state: 'live' }],
    versions: [
      {
        version: 1,
        size: 120,
        publishedAt: AT,
        summary: 'Split, merge and OCR PDFs',
        usedBy: { registryIds: [REGISTRY_ID] },
      },
    ],
    ...overrides,
  };
}

export function registryList(registries: readonly OwnedRegistry[] = [registry()]): OwnedRegistryList {
  return { publisher: PUBLISHER, registries };
}

export function preview(overrides: Partial<RegistryItemPreview> = {}): RegistryItemPreview {
  return {
    registryId: REGISTRY_ID,
    kind: 'skill',
    name: 'pdf-tools',
    summary: 'Split, merge and OCR PDFs',
    location: '/home/u/.claude/skills/pdf-tools/SKILL.md',
    version: 1,
    digest: NEW_DIGEST,
    size: 120,
    review: [
      { label: 'Skill file SKILL.md', text: '# pdf\nline two\n\nline four', document: true },
      { label: 'Starts', text: 'npx -y thing', document: false },
    ],
    warnings: [],
    problems: [],
    ...overrides,
  };
}

export function published(overrides: Partial<PublishedRegistryItem> = {}): PublishedRegistryItem {
  return {
    registryId: REGISTRY_ID,
    itemId: SKILL_ID,
    itemVersion: 1,
    digest: NEW_DIGEST,
    revision: 4,
    item: skillItem(),
    ...overrides,
  };
}

export function withdrawn(): WithdrawnRegistryItem {
  return { registryId: REGISTRY_ID, itemId: SKILL_ID, revision: 5, withdrawnAt: AT };
}

export function registryFile(): SharedRegistryFile {
  return SharedRegistryFileSchema.parse({
    format: 'ferretry-catalog-file',
    version: 1,
    exportedAt: AT,
    signedManifest: {
      manifest: {
        format: 'ferretry-catalog-manifest',
        version: 1,
        publisher: PUBLISHER,
        publisherName: 'laptop',
        registryId: REGISTRY_ID,
        name: 'Team tools',
        description: '',
        visibility: 'members',
        revision: 3,
        issuedAt: AT,
        items: [
          {
            itemId: SKILL_ID,
            kind: 'skill',
            name: 'pdf-tools',
            summary: 'Split, merge and OCR PDFs',
            version: 1,
            digest: DIGEST,
            size: 120,
            publishedAt: AT,
          },
        ],
        withdrawn: [],
      },
      spki: 'A'.repeat(59),
      sig: 'B'.repeat(86),
    },
    items: [
      {
        format: 'ferretry-catalog-item',
        version: 1,
        publisher: PUBLISHER,
        registryId: REGISTRY_ID,
        itemId: SKILL_ID,
        itemVersion: 1,
        name: 'pdf-tools',
        summary: 'Split, merge and OCR PDFs',
        kind: 'skill',
        skill: { files: [{ path: 'SKILL.md', content: '# pdf\n' }] },
      },
    ],
  });
}

export class CapturingOutput implements IRegistryOutput {
  readonly lines: string[] = [];
  readonly warnings: string[] = [];
  readonly diagnostics: string[] = [];

  success(message: string): void {
    this.lines.push(message);
  }

  warn(message: string): void {
    this.warnings.push(message);
  }

  diagnostic(message: string): void {
    this.diagnostics.push(message);
  }

  get text(): string {
    return this.lines.join('\n');
  }
}

export class ScriptedPrompt implements IRegistryPrompt {
  readonly asked: string[] = [];
  constructor(private readonly answers: readonly string[]) {}
  ask(message: string): Promise<string> {
    this.asked.push(message);
    return Promise.resolve(this.answers[this.asked.length - 1] ?? '');
  }
}

export class MemoryFiles implements IRegistryFileWriter {
  readonly written = new Map<string, { text: string; overwrite: boolean }>();
  constructor(private readonly present: readonly string[] = []) {}
  exists(path: string): Promise<boolean> {
    return Promise.resolve(this.present.includes(path));
  }
  write(path: string, text: string, overwrite: boolean): Promise<void> {
    this.written.set(path, { text, overwrite });
    return Promise.resolve();
  }
}

export type GatewayCall =
  | { call: 'list'; sourceState: boolean }
  | { call: 'listItems' }
  | { call: 'getItem'; itemId: string }
  | { call: 'create'; request: CreateRegistryRequest }
  | { call: 'update'; registryId: string; request: UpdateRegistryRequest }
  | { call: 'remove'; registryId: string }
  | { call: 'preview'; registryId: string; request: RegistryItemPreviewRequest }
  | { call: 'add'; registryId: string; request: AddRegistryItemRequest }
  | { call: 'publishVersion'; registryId: string; itemId: string; request: PublishRegistryVersionRequest }
  | { call: 'withdraw'; registryId: string; itemId: string }
  | { call: 'export'; registryId: string; request: ExportRegistryRequest };

/** A gateway that records every call and answers from fixtures. */
export class FakeGateway implements IRegistryGateway {
  readonly calls: GatewayCall[] = [];
  /** What the "daemon" signs: the first registry's live items, unless a test says it signed something else. */
  signedDigest: string | undefined;

  constructor(
    private readonly state: {
      registries: readonly OwnedRegistry[];
      preview: RegistryItemPreview;
      shared?: readonly OwnedSharedItem[];
    } = {
      registries: [registry()],
      preview: preview(),
    },
  ) {}

  list(options: { readonly sourceState: boolean } = { sourceState: false }): Promise<OwnedRegistryList> {
    this.calls.push({ call: 'list', sourceState: options.sourceState });
    return Promise.resolve(registryList(this.state.registries));
  }
  listItems(): Promise<OwnedSharedItemList> {
    this.calls.push({ call: 'listItems' });
    return Promise.resolve({ publisher: PUBLISHER, items: this.state.shared ?? [sharedItem()] });
  }
  getItem(itemId: string): Promise<OwnedSharedItem> {
    this.calls.push({ call: 'getItem', itemId });
    return Promise.resolve(
      (this.state.shared ?? [sharedItem()]).find(item => item.itemId === itemId) ?? sharedItem({ itemId }),
    );
  }
  create(request: CreateRegistryRequest): Promise<OwnedRegistry> {
    this.calls.push({ call: 'create', request });
    return Promise.resolve(registry({ name: request.name, items: [], revision: 1 }));
  }
  update(registryId: string, request: UpdateRegistryRequest): Promise<OwnedRegistry> {
    this.calls.push({ call: 'update', registryId, request });
    return Promise.resolve(registry({ revision: 4 }));
  }
  remove(registryId: string): Promise<DeletedRegistry> {
    this.calls.push({ call: 'remove', registryId });
    return Promise.resolve({ registryId });
  }
  preview(registryId: string, request: RegistryItemPreviewRequest): Promise<RegistryItemPreview> {
    this.calls.push({ call: 'preview', registryId, request });
    return Promise.resolve(this.state.preview);
  }
  add(registryId: string, request: AddRegistryItemRequest): Promise<PublishedRegistryItem> {
    this.calls.push({ call: 'add', registryId, request });
    return Promise.resolve(published());
  }
  publishVersion(
    registryId: string,
    itemId: string,
    request: PublishRegistryVersionRequest,
  ): Promise<PublishedRegistryItem> {
    this.calls.push({ call: 'publishVersion', registryId, itemId, request });
    return Promise.resolve(published({ itemVersion: 2 }));
  }
  withdraw(registryId: string, itemId: string): Promise<WithdrawnRegistryItem> {
    this.calls.push({ call: 'withdraw', registryId, itemId });
    return Promise.resolve(withdrawn());
  }
  export(registryId: string, request: ExportRegistryRequest): Promise<SharedRegistryFile> {
    this.calls.push({ call: 'export', registryId, request });
    const file = registryFile();
    const live = (this.state.registries[0]?.items ?? []).filter(item => item.withdrawnAt === undefined);
    const entry = file.signedManifest.manifest.items[0];
    if (entry === undefined) throw new Error('fixture has no manifest entry');
    const items = live.map(item => ({
      ...entry,
      itemId: item.itemId,
      kind: item.kind,
      name: item.name,
      version: item.versions.at(-1)?.version ?? 1,
      digest: this.signedDigest ?? item.versions.at(-1)?.digest ?? DIGEST,
    }));
    return Promise.resolve({
      ...file,
      signedManifest: { ...file.signedManifest, manifest: { ...file.signedManifest.manifest, items } },
    });
  }
}
