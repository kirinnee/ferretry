/**
 * Contract hashes (§9.6). The CANONICAL hash covers a package's own published surface: routes, sockets, member routes,
 * agent tools, events it publishes, hooks it offers, ask sources it registers, renderer keys, and the JSON schema of
 * every zod schema its contract exports (the bodies either side parses). The EFFECTIVE hash folds in the canonical hash of
 * every contract it consumes and of every contract THOSE contract files read ({@link effectiveHashes}), so a change to
 * Board's card payload changes Board's hash AND the hash of every package that renders or calls it.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { CORE_IDS } from '../../../packages/core/kernel/contract/index.ts';
import type { Manifest } from '../../../packages/core/kernel/manifest/index.ts';
import type { StartGraph } from './graph.ts';
import type { ImportEdge } from './imports.ts';
import type { LoadedSubsystem, Workspace } from './workspace.ts';
import { isEndpointTable } from './endpoints.ts';
import { contractPath } from './workspace.ts';

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

/** RFC 8785-style canonical JSON: sorted keys, no whitespace. */
export function canonicalJson(value: Json): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const record = value as { readonly [key: string]: Json };
  return `{${Object.keys(record)
    .sort()
    .map(key => `${JSON.stringify(key)}:${canonicalJson(record[key] as Json)}`)
    .join(',')}}`;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

interface ZodLike {
  readonly _zod?: unknown;
}

const isZod = (value: unknown): value is ZodLike =>
  typeof value === 'object' && value !== null && '_zod' in (value as object);

type ToJsonSchema = (schema: unknown, options: Record<string, unknown>) => unknown;

/** zod's `toJSONSchema`, from the copy the kernel resolves (the workspace uses Bun's isolated linker). */
export async function loadToJsonSchema(): Promise<ToJsonSchema> {
  // The SDK this generator imports is the kernel that owns zod. A fixture workspace has no node_modules, and its
  // stand-in kernel package must not be where zod is looked for; in the real workspace both are the same folder.
  const from = join(import.meta.dir, '..', '..', '..', 'packages', 'core', 'kernel');
  const zodPath = Bun.resolveSync('zod', from);
  const zod = (await import(zodPath)) as { z?: { toJSONSchema: ToJsonSchema }; toJSONSchema?: ToJsonSchema };
  const fn = zod.toJSONSchema ?? zod.z?.toJSONSchema;
  if (fn === undefined) throw new Error(`zod at ${zodPath} has no toJSONSchema`);
  return fn;
}

/** A declaration is a few levels deep; one deeper than this turns in a circle. */
const DECLARATION_DEPTH = 12;

/**
 * Turns declaration data (descriptors, schemas, tokens) into stable JSON. Functions become `true`. NOTHING IS LEFT OUT FOR BEING DEEP: a part
 * that is dropped is a change no hash shows, and the app would open on a build it cannot read. A schema is written out whole (it is a finite
 * tree: zod writes a circle as a `$ref`); a declaration that is too deep fails, and so does a schema zod cannot write.
 */
export function toStableJson(value: unknown, toJsonSchema: ToJsonSchema, depth = 0, limit = DECLARATION_DEPTH): Json {
  if (depth > limit) throw new Error(`a declaration is more than ${limit} levels deep`);
  if (value === null || value === undefined) return null;
  if (typeof value === 'function') return true;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'bigint' || typeof value === 'symbol') return String(value);
  if (value instanceof RegExp) return `/${value.source}/${value.flags}`;
  if (isZod(value)) {
    const written = toJsonSchema(value, { unrepresentable: 'any', io: 'input' });
    return toStableJson(written, toJsonSchema, 0, Number.POSITIVE_INFINITY);
  }
  if (Array.isArray(value)) return value.map(item => toStableJson(item, toJsonSchema, depth + 1, limit));
  const out: Record<string, Json> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (item === undefined || key.startsWith('__')) continue;
    out[key] = toStableJson(item, toJsonSchema, depth + 1, limit);
  }
  return out;
}

/** The published surface of one package, as stable JSON (the canonical hash input). */
export async function surfaceOf(_ws: Workspace, subsystem: LoadedSubsystem, toJsonSchema: ToJsonSchema): Promise<Json> {
  const m: Manifest = subsystem.manifest;
  const stable = (value: unknown): Json => toStableJson(value, toJsonSchema);
  const contractFile = contractPath(subsystem.pkg);
  const schemas: Record<string, Json> = {};
  if (contractFile !== undefined) {
    const module = (await import(contractFile)) as Record<string, unknown>;
    for (const name of Object.keys(module).sort()) {
      const value = module[name];
      if (isZod(value)) schemas[name] = stable(value);
      else if (typeof value === 'object' && value !== null && 'kind' in value) {
        const kind = (value as { kind: unknown }).kind;
        if (kind === 'event' || kind === 'hook' || kind === 'port') schemas[name] = stable(value);
      } else if (isEndpointTable(value)) schemas[name] = stable(value); // its rows count as a member route's schemas do
    }
  }
  return {
    id: m.id,
    api: m.api,
    // A route that only a ferret calls is none of a page's: it closes no open page (`RouteDescriptor.ferretOnly`).
    routes: stable((m.actions?.routes ?? []).filter(route => route.ferretOnly === undefined)),
    sockets: stable(m.actions?.sockets ?? []),
    memberRoutes: stable(m.actions?.memberRoutes ?? []),
    tools: stable(m.actions?.agentTools ?? []),
    publishes: stable(m.data?.publishes ?? []),
    offers: stable((m.hooks?.offers ?? []).map(offer => offer.hook)),
    askSources: stable(
      (m.hooks?.takes ?? [])
        .filter(take => take.hook.name === 'ask.sources')
        .map(take => ({ key: take.key ?? null, schema: take.schema ?? null })),
    ),
    renderers: stable((m.ui?.renderers ?? []).map(entry => entry.key)),
    contract: schemas,
  };
}

/**
 * The member surface of one package (§9.6): its member-table routes only, each with the JSON schema of the bodies it
 * parses and answers. Undefined for a package with no member routes. Sorted by route key, so reordering declarations
 * is not a change; nothing from the owner routes, the contract's other schemas or any consumed contract enters it.
 */
export function memberSurfaceOf(subsystem: LoadedSubsystem, toJsonSchema: ToJsonSchema): Json | undefined {
  const routes = subsystem.manifest.actions?.memberRoutes ?? [];
  if (routes.length === 0) return undefined;
  const sorted = [...routes].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { id: subsystem.manifest.id, memberRoutes: toStableJson(sorted, toJsonSchema) };
}

/**
 * Which packages each package consumes (§9.6): providers of its needs and uses, offerers of hooks it takes, the
 * registrar of each ask source it renders, and every contract its own files import.
 */
export function consumedBy(graph: StartGraph, edges: readonly ImportEdge[]): ReadonlyMap<string, ReadonlySet<string>> {
  const consumed = new Map<string, Set<string>>(graph.ids.map(id => [id, new Set<string>()]));
  const askRegistrar = new Map<string, string>();
  for (const id of graph.ids)
    for (const take of graph.manifests.get(id)?.hooks?.takes ?? [])
      if (take.hook.name === 'ask.sources' && take.key !== undefined) askRegistrar.set(take.key, id);
  // A reference prefix is registered by the first package (start order) that declares a renderer for it; a package
  // that renders the same prefix consumes that registrar (§9.6: "a reference prefix it renders").
  const prefixRegistrar = new Map<string, string>();
  for (const id of graph.ids)
    for (const entry of graph.manifests.get(id)?.ui?.renderers ?? [])
      if (entry.kind === 'reference' && !prefixRegistrar.has(entry.prefix)) prefixRegistrar.set(entry.prefix, id);
  for (const id of graph.ids) {
    const m = graph.manifests.get(id) as Manifest;
    const add = (other: string | undefined): void => {
      if (other !== undefined && other !== id && graph.manifests.has(other)) consumed.get(id)?.add(other);
    };
    for (const token of [...Object.values(m.needs ?? {}), ...Object.values(m.uses ?? {})])
      for (const provider of graph.providers.get(token.name) ?? []) add(provider);
    for (const take of m.hooks?.takes ?? [])
      for (const offerer of graph.offerers.get(take.hook.name) ?? []) add(offerer);
    for (const entry of m.ui?.renderers ?? []) {
      if (entry.kind === 'ask') add(askRegistrar.get(entry.source));
      else add(prefixRegistrar.get(entry.prefix));
    }
    // §9.6: "an `input.targets` kind it drives". A package that offers `input.targets` drives every kind a taker
    // registers under it (a terminal, a page), so a change to a taker's contract changes the offerer's hash.
    if ((m.hooks?.offers ?? []).some(offer => offer.hook.name === INPUT_TARGETS))
      for (const other of graph.ids)
        if ((graph.manifests.get(other)?.hooks?.takes ?? []).some(take => take.hook.name === INPUT_TARGETS)) add(other);
  }
  for (const edge of edges) {
    const from = edge.fromPkg.id;
    const to = edge.toPkg?.id;
    if (from === undefined || to === undefined || edge.fromArea === 'tests') continue;
    if (edge.toArea === 'contract' || edge.toArea === 'kernel-contract') consumed.get(from)?.add(to);
  }
  for (const [id, set] of consumed) set.delete(id);
  return consumed;
}

/** The Vault hook whose keys are target kinds (`terminal`, `page`, …). */
const INPUT_TARGETS = 'input.targets';

export interface ContractHashes {
  readonly canonical: string;
  readonly effective: string;
  /** Over the member-table routes only (§9.6); absent for a package with no member routes. */
  readonly member?: string;
}

const isContract = (area: string | undefined): boolean => area === 'contract' || area === 'kernel-contract';

/** Which contracts the CONTRACT FILES of each package import: a schema, or a function that reads with one, can only come from there. */
export function contractsReadBy(edges: readonly ImportEdge[]): ReadonlyMap<string, ReadonlySet<string>> {
  const read = new Map<string, Set<string>>();
  for (const edge of edges) {
    const from = edge.fromPkg.id;
    const to = edge.toPkg?.id;
    if (from === undefined || to === undefined || from === to) continue;
    if (!isContract(edge.fromArea) || !isContract(edge.toArea)) continue;
    read.set(from, (read.get(from) ?? new Set<string>()).add(to));
  }
  return read;
}

const CORE: ReadonlySet<string> = new Set(CORE_IDS);

/**
 * Folds canonical hashes into effective ones: a package's own, that of every contract it consumes, and that of every contract those contracts'
 * files import, however far.
 *
 * NOT what a consumed package consumes for its own pages: Agenda uses Conversation, Conversation draws a card of Board, and Agenda never sees one.
 * Folding that in closed forty packages for one new field of Board. What does reach Agenda through Conversation's contract is imported by it.
 *
 * A CORE PIECE FOLDS IN NO PLUGIN IT ONLY MEETS THROUGH A HOOK: what crosses there has the hook's own shape, which is the core's, and a core hash
 * that moves closes the whole app.
 */
export function effectiveHashes(
  canonical: ReadonlyMap<string, string>,
  consumed: ReadonlyMap<string, ReadonlySet<string>>,
  read: ReadonlyMap<string, ReadonlySet<string>>,
  member: ReadonlyMap<string, string> = new Map(),
): ReadonlyMap<string, ContractHashes> {
  const result = new Map<string, ContractHashes>();
  for (const [id, own] of canonical) {
    const folded = new Set<string>();
    const add = (other: string): void => {
      if (folded.has(other)) return;
      folded.add(other);
      for (const next of read.get(other) ?? []) add(next);
    };
    add(id);
    for (const other of consumed.get(id) ?? []) if (!CORE.has(id) || CORE.has(other)) add(other);
    const lines = [...folded].filter(other => canonical.has(other)).map(other => `${other}=${canonical.get(other)}`);
    const surface = member.get(id);
    result.set(id, {
      canonical: own,
      effective: sha256([id, ...lines.sort()].join('\n')),
      ...(surface === undefined ? {} : { member: surface }),
    });
  }
  return result;
}

/** The release hash compare (§9.6): which packages' effective hashes changed between two `contract-hashes.json`. */
export function compareHashes(
  previous: Readonly<Record<string, ContractHashes>>,
  next: Readonly<Record<string, ContractHashes>>,
): { readonly changed: string[]; readonly added: string[]; readonly removed: string[] } {
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  for (const id of Object.keys(next).sort()) {
    const before = previous[id];
    if (before === undefined) added.push(id);
    else if (before.effective !== next[id]?.effective) changed.push(id);
  }
  for (const id of Object.keys(previous).sort()) if (next[id] === undefined) removed.push(id);
  return { changed, added, removed };
}
