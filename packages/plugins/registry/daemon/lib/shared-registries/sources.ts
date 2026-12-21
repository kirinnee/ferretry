/** Resolve inventories and read sources. Inline tool bytes live only for one review/write, then in the existing blob. */
import { basename, dirname } from 'node:path';
import type { RegistryPartProvider } from '../../../contract/index.ts';
import {
  RegistryItemNameSchema,
  SharedRegistryItemSchema,
  type RegistryItemSource,
  type RegistrySourceReference,
  type RegistryItemPreviewRequest,
  type SharedItemPreview,
} from '../boundary.ts';
import type { RelayCrypto } from '../relay-wire/index.ts';
import { canonicalCopy, skillOf, skillSummary, type FrozenBody } from './freeze.ts';
import { describeMcpServer, lookupMcpServer, mcpSetupOf } from './mcp-source.ts';
import type { McpDirectory, RegistryBlobStore, SkillDirectory, RegistryIdentitySource } from './ports.ts';
import { readPluginSource } from './plugin-source.ts';
import { RegistryRefusal } from './refusal.ts';
import { readSkillFolder, type SkillTreePort } from './skill-source.ts';
import { checkToolSource } from './tool-source.ts';
import {
  currentVersion,
  itemOf,
  type RegistryDocument,
  type RegistryEntry,
  type StoredRegistry,
  type StoredSharedItem,
} from './document.ts';

/** A request can carry new bytes. A stored reference never does. */
export type ResolvedSource = RegistrySourceReference | Extract<RegistryItemSource, { kind: 'tool' }>;

export type SourcePreparation =
  | { readonly source: RegistryItemSource; readonly summary?: string | undefined }
  | { readonly reference: ResolvedSource; readonly summary?: string | undefined }
  | {
      readonly item: StoredSharedItem;
      readonly entry?: RegistryEntry;
      readonly source?: RegistryItemSource;
      readonly summary?: string | undefined;
    };

/** A freshly reviewed tool file with this registry's existing name is its next version. */
export function sourcePreparation(
  document: RegistryDocument,
  registry: StoredRegistry,
  request: { readonly source: RegistryItemSource; readonly summary?: string | undefined },
): SourcePreparation {
  if (request.source.kind !== 'tool' && request.source.kind !== 'plugin') return request;
  const name = request.source.kind === 'plugin' ? request.source.plugin : request.source.name;
  const matches = registry.entries.filter(entry => itemOf(document, entry.itemId).name === name);
  const clash = matches.map(entry => itemOf(document, entry.itemId)).find(item => item.kind !== request.source.kind);
  if (clash !== undefined)
    throw new RegistryRefusal(
      'name_taken',
      `${name} is already in ${registry.name} as ${clash.kind === 'skill' ? 'a skill' : 'an MCP setup'}. Choose another name for this tool bundle.`,
    );
  const entry = matches[0];
  return entry === undefined ? request : { ...request, item: itemOf(document, entry.itemId), entry };
}

/** The owner sees the existing item and the exact next-version action before confirming. */
export function toolUpdateNotice(
  registry: StoredRegistry,
  request: RegistryItemPreviewRequest,
  item: StoredSharedItem | undefined,
  preview: SharedItemPreview,
): { readonly updateNotice?: string; readonly sameAsCurrent?: true } {
  if (
    !('source' in request) ||
    (request.source.kind !== 'tool' && request.source.kind !== 'plugin') ||
    item === undefined
  )
    return {};
  const same = preview.sameAsVersion === currentVersion(item).version;
  const action = same ? 'Nothing changed.' : `This publishes version ${preview.version}.`;
  return {
    updateNotice: `${preview.name} is already in ${registry.name}. ${action}`,
    ...(same ? { sameAsCurrent: true as const } : {}),
  };
}

interface SourceDeps {
  readonly identity: RegistryIdentitySource;
  readonly skills: SkillDirectory;
  readonly mcp: McpDirectory;
  readonly skillTree: SkillTreePort;
  readonly blobs: RegistryBlobStore;
  readonly crypto: RelayCrypto;
  readonly parts?: (kind: string) => RegistryPartProvider | undefined;
}

/** The compact reference points to the same frozen item blob the version already stores. */
export const storedSource = (source: ResolvedSource, digest: string): RegistrySourceReference =>
  source.kind === 'tool' ? { kind: 'tool', name: source.name, digest } : source;

export async function resolveSource(deps: SourceDeps, source: RegistryItemSource): Promise<ResolvedSource> {
  if (source.kind === 'plugin') return { kind: 'plugin', name: source.plugin };
  if (source.kind === 'tool') return source;
  if (source.kind === 'skill') {
    const skills = await deps.skills.list();
    const exact = skills.find(skill => skill.path === source.skill);
    if (exact !== undefined) return { kind: 'skill', path: exact.path };
    const named = skills.filter(skill => skill.name === source.skill || basename(dirname(skill.path)) === source.skill);
    const paths = [...new Set(named.map(skill => skill.path))];
    const only = paths[0];
    if (only === undefined)
      throw new RegistryRefusal(
        'source_unknown',
        `This machine lists no skill ${JSON.stringify(source.skill)}. Name a SKILL.md path from the skills inventory, or the skill's name.`,
      );
    if (paths.length > 1)
      throw new RegistryRefusal(
        'source_ambiguous',
        `More than one skill is called ${JSON.stringify(source.skill)}. Name one by its SKILL.md path: ${paths.join(', ')}`,
      );
    return { kind: 'skill', path: only };
  }
  const lookup = lookupMcpServer(await deps.mcp.servers(), source.mcp);
  if (lookup.kind === 'unknown')
    throw new RegistryRefusal(
      'source_unknown',
      `This machine declares no MCP server ${JSON.stringify(source.mcp)}. Name an id or a name from the MCP inventory.`,
    );
  if (lookup.kind === 'ambiguous')
    throw new RegistryRefusal(
      'source_ambiguous',
      `More than one MCP server is called ${JSON.stringify(source.mcp)}. Name one by its id: ${lookup.candidates.map(server => `${server.id} = ${describeMcpServer(server)}`).join('; ')}`,
    );
  return { kind: 'mcp', id: lookup.server.id, name: lookup.server.name };
}

/** Read and check a compact tool reference from the existing content-addressed frozen item. */
async function toolPackage(deps: SourceDeps, source: Extract<ResolvedSource, { kind: 'tool' }>) {
  if ('package' in source) return source.package;
  const text = await deps.blobs.get(source.digest);
  if (text === undefined)
    throw new RegistryRefusal('store_damaged', `${source.name}: the frozen tool source is missing.`);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new RegistryRefusal('store_damaged', `${source.name}: the frozen tool source is not JSON.`);
  }
  const item = SharedRegistryItemSchema.safeParse(value);
  if (!item.success || item.data.kind !== 'tool' || item.data.name !== source.name)
    throw new RegistryRefusal('store_damaged', `${source.name}: the frozen tool source is not this tool item.`);
  if ((await canonicalCopy(deps.crypto, item.data))?.digest !== source.digest)
    throw new RegistryRefusal('store_damaged', `${source.name}: the frozen tool source no longer matches its digest.`);
  return item.data.package;
}

export async function readSource(deps: SourceDeps, reference: ResolvedSource) {
  if (reference.kind === 'plugin') return await readPluginSource(deps, reference.name);
  if (reference.kind === 'tool') {
    const pkg = await toolPackage(deps, reference);
    await checkToolSource(pkg, deps.parts);
    return {
      reference,
      location: reference.name,
      name: reference.name,
      harness: undefined,
      body: { kind: 'tool', package: pkg } as FrozenBody,
      derived: { problem: 'Give this tool bundle a summary.' } as { problem: string } | { summary: string },
      problems: [],
    };
  }
  if (reference.kind === 'skill') {
    const listed = (await deps.skills.list()).some(skill => skill.path === reference.path);
    if (!listed)
      throw new RegistryRefusal('source_unknown', `${reference.path} is not a skill this machine lists any more.`);
    const name = basename(dirname(reference.path));
    if (!RegistryItemNameSchema.safeParse(name).success)
      throw new RegistryRefusal(
        'source_refused',
        `${JSON.stringify(name)} is not a name a registry item can have: use letters, digits, - and _.`,
      );
    const folder = await readSkillFolder(deps.skillTree, reference.path);
    if (folder.refusal !== undefined) throw new RegistryRefusal('source_refused', folder.refusal);
    const skill = skillOf(folder.files);
    if (typeof skill === 'string') throw new RegistryRefusal('source_refused', `${name} cannot be shared: ${skill}.`);
    return {
      reference,
      location: reference.path,
      name,
      harness: undefined,
      body: { kind: 'skill', skill } as FrozenBody,
      derived: skillSummary(skill),
      problems: folder.problems,
    };
  }
  const server = (await deps.mcp.servers()).find(candidate => candidate.id === reference.id);
  if (server === undefined)
    throw new RegistryRefusal(
      'source_unknown',
      `${reference.name} is not an MCP server this machine declares any more.`,
    );
  const converted = mcpSetupOf(server);
  if (!converted.ok) throw new RegistryRefusal('source_refused', converted.reason);
  return {
    reference,
    location: describeMcpServer(server),
    name: server.name,
    harness: converted.harness,
    body: { kind: 'mcp', mcp: converted.setup } as FrozenBody,
    derived: { problem: 'An MCP setup has no description of its own.' } as { problem: string } | { summary: string },
    problems: converted.problems,
  };
}
