/**
 * Two passes over the same question, "what does this file import":
 *
 *   importsOf        a real module-record pass (oxc-parser), never a grep: every static import, re-export and literal
 *                    dynamic import of a file, each resolved to the package and AREA it lands in, with line numbers
 *                    and the type-only flag. The import checks (`context-imports`, `contract-graph`,
 *                    `contract-consumes`) are set operations over these edges. oxc-parser is a devDependency, so it
 *                    is loaded on the first call, never when this module loads: the Nix build installs production
 *                    dependencies only and only generates (it never checks).
 *   scannedImportsOf the generator's pass: Bun's own import scanner, which needs no dependency. It carries just what
 *                    contract hashing reads (which package and area a file imports, test files excluded), so its
 *                    edges have no line number and no type-only flag.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, relative, resolve, sep } from 'node:path';
import type { parseSync as ParseSync } from 'oxc-parser';
import { type FileCache, fileCacheFor } from './file-cache.ts';
import type { Workspace, WorkspacePackage } from './workspace.ts';

/**
 * Where inside a package a file sits. `contract-testing` is the contract's fakes and suites; `tests` is the package's
 * own tests; `generated` is generator output; `other` is anything outside the §3 layout.
 */
export type Area =
  | 'contract'
  | 'contract-testing'
  | 'manifest'
  | 'daemon'
  | 'app'
  | 'cli'
  | 'tests'
  | 'generated'
  | 'kernel-contract'
  | 'kernel-manifest'
  | 'kernel-testing'
  | 'kernel-host'
  | 'kernel-plugin'
  | 'kernel-worker'
  | 'root'
  | 'other';

function posix(path: string): string {
  return sep === '/' ? path : path.split(sep).join('/');
}

/** Classifies an absolute file inside `pkg`. */
export function areaOf(pkg: WorkspacePackage, file: string): Area {
  const rel = posix(relative(pkg.dir, file));
  if (/(^|\/)generated\//.test(rel)) return 'generated';
  if (rel.startsWith('tests/')) return 'tests';
  if (pkg.id === 'kernel') {
    if (rel.startsWith('contract/')) return 'kernel-contract';
    if (rel.startsWith('manifest/')) return 'kernel-manifest';
    if (rel.startsWith('testing/')) return 'kernel-testing';
    if (rel.startsWith('host/') || rel.startsWith('src/')) return 'kernel-host';
    if (rel === 'plugin.ts') return 'kernel-plugin';
    if (rel === 'worker.ts' || rel.startsWith('worker-db/')) return 'kernel-worker';
    // The Kernel's own app half (Settings › Files, Doctor, Host checks): browser code like any other app half.
    if (rel.startsWith('app/')) return 'app';
    return 'other';
  }
  if (rel.startsWith('contract/testing/')) return 'contract-testing';
  if (rel.startsWith('contract/')) return 'contract';
  // A manifest may be split into fragments under `manifest/` (generated output is already `generated` above): they
  // are the manifest, so the manifest import rule covers them too.
  if (rel === 'manifest.ts' || rel.startsWith('manifest/')) return 'manifest';
  if (rel.startsWith('daemon/')) return 'daemon';
  if (rel.startsWith('app/')) return 'app';
  if (rel.startsWith('cli/')) return 'cli';
  if (pkg.kind === 'shared' || pkg.kind === 'shell') return 'root';
  return 'other';
}

/** The area a package subpath export lands in (`@ferretry/plugin-board/contract/testing` → `contract-testing`). */
function areaOfSubpath(pkg: WorkspacePackage, subpath: string): Area {
  if (pkg.id === 'kernel') {
    const kernelAreas: Record<string, Area> = {
      contract: 'kernel-contract',
      // The push envelope alone, for the signed service worker: its graph may hold this one file and zod, not the barrel.
      'contract/push-envelope': 'kernel-contract',
      // This device's notification filter document, for the same worker: its graph is this file, the envelope and zod.
      'contract/notification-filter': 'kernel-contract',
      // The hosted app origin alone, for the app's build config: Node's type stripping loads it, and the barrel
      // carries syntax it refuses.
      'contract/hosted-app': 'kernel-contract',
      // The one reader of the port a home's own configuration names (`direct.port`): the daemon binds it and `fy` dials
      // it, so neither keeps a second copy. It parses YAML, so it stays out of the barrel the app bundles.
      'contract/home-port': 'kernel-contract',
      // What a ferret sends to ask past a no (`fy bypass`): only the command and the kernel's own handler read it, so it stays out of the
      // barrel, whose shapes are the number an open page is held by.
      'contract/bypass': 'kernel-contract',
      // The Process bus contract alone (types, the protocol number, limits, sentences): a hosted process and the plugin
      // SDK import it without the barrel's graph.
      'contract/bus': 'kernel-contract',
      // The pure wire and the browser-safe session codec: no IO, so another package may import them as it imports
      // the contract (the files themselves sit outside contract/ because they re-export the host's session wire).
      wire: 'kernel-contract',
      session: 'kernel-contract',
      manifest: 'kernel-manifest',
      testing: 'kernel-testing',
      host: 'kernel-host',
      plugin: 'kernel-plugin',
      // A worker thread's opener for the sqlite files its half granted: daemon-side code only.
      worker: 'kernel-worker',
      // One sqlite per plugin on a worker thread: daemon-side code only, like the opener above.
      'worker-db': 'kernel-worker',
      app: 'app',
    };
    return kernelAreas[subpath] ?? 'other';
  }
  const areas: Record<string, Area> = {
    contract: 'contract',
    'contract/testing': 'contract-testing',
    // One ferret's list as its readers take it (core/asks): out of the barrel, whose shapes are the number an open page is held by.
    'contract/list-read': 'contract',
    // Who hears of a change (core/ferrets): one pure function of the daemon's own lines, out of the barrel, whose shapes are the number an open page is held by.
    'contract/who-hears': 'contract',
    // A second contract version beside the first (core/asks while `train/asks-v2` runs): the same areas as v1's.
    'contract/v2': 'contract',
    'contract/v2/testing': 'contract-testing',
    manifest: 'manifest',
    daemon: 'daemon',
    app: 'app',
    cli: 'cli',
    '': 'root',
  };
  return areas[subpath] ?? 'other';
}

export interface ImportEdge {
  /** Absolute importing file. */
  readonly from: string;
  readonly fromPkg: WorkspacePackage;
  readonly fromArea: Area;
  readonly specifier: string;
  /** 1-based line of the specifier. */
  readonly line: number;
  readonly typeOnly: boolean;
  readonly kind: 'import' | 'export' | 'dynamic';
  /** The workspace package it lands in; undefined for an npm package or a file outside every package. */
  readonly toPkg?: WorkspacePackage;
  readonly toArea?: Area;
  /** The npm package name for an external import (`zod`, `node:fs`). */
  readonly external?: string;
}

function lineAt(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i++) if (source.charCodeAt(i) === 10) line++;
  return line;
}

function externalName(specifier: string): string {
  if (specifier.startsWith('node:')) return specifier;
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] as string);
}

/**
 * The area an IMPORT of `file` lands in. It is `areaOf` except for the types a plugin's contract keeps in its own
 * generated folder (`contract/<folder>/generated/<version>/…`, never `contract/testing/`, written by a script from a pinned release, e.g. the Codex
 * app-server wire): importing those is importing the contract. The files themselves stay generated output for every
 * other check (`areaOf` still says `generated`), so nothing judges the generator's bytes.
 */
function importedAreaOf(pkg: WorkspacePackage, file: string): Area {
  const area = areaOf(pkg, file);
  return area === 'generated' &&
    pkg.id !== 'kernel' &&
    /^contract\/(?!testing\/)[^/]+\/generated\//.test(posix(relative(pkg.dir, file)))
    ? 'contract'
    : area;
}

/** Resolves one specifier as seen from `from`. */
export function resolveSpecifier(
  ws: Workspace,
  from: string,
  specifier: string,
): { readonly toPkg?: WorkspacePackage; readonly toArea?: Area; readonly external?: string } {
  if (specifier.startsWith('.') || specifier.startsWith('/')) {
    const target = resolve(dirname(from), specifier);
    const toPkg = ws.ownerOf(target);
    return toPkg === undefined ? {} : { toPkg, toArea: importedAreaOf(toPkg, target) };
  }
  const byName = [...ws.packages]
    .sort((a, b) => b.name.length - a.name.length)
    .find(pkg => specifier === pkg.name || specifier.startsWith(`${pkg.name}/`));
  if (byName !== undefined) {
    const subpath = specifier === byName.name ? '' : specifier.slice(byName.name.length + 1);
    return { toPkg: byName, toArea: areaOfSubpath(byName, subpath) };
  }
  return { external: externalName(specifier) };
}

let oxcParseSync: typeof ParseSync | undefined;

/** oxc-parser, loaded on first use (see the module comment). */
export function parser(): typeof ParseSync {
  oxcParseSync ??= (createRequire(import.meta.url)('oxc-parser') as { parseSync: typeof ParseSync }).parseSync;
  return oxcParseSync;
}

const transpilers = new Map<string, Bun.Transpiler>();

/**
 * Bun's scanner erases type-only imports, but a type-only import of a contract is still consumption (§9.6), so the
 * `type` markers are removed first: `import type`, `export type {`/`export type *` and inline `{ type X }`.
 */
function withTypeMarkersRemoved(source: string): string {
  return source
    .replace(/^#!.*/, '')
    .replace(/^(\s*)import\s+type\s+/gm, '$1import ')
    .replace(/^(\s*)export\s+type\s*([{*])/gm, '$1export $2')
    .replace(/([{,]\s*)type\s+(?=[A-Za-z_$][\w$]*\s*(?:as\s+[\w$]+\s*)?[,}])/g, '$1');
}

/**
 * The per-file cache of this workspace's import records (file-cache.ts: keyed by the file's bytes, so a stale answer is
 * unreachable; a pass-through in CI and without a `node_modules`). One per root, written when the process exits.
 */
const caches = new Map<string, FileCache>();
function cacheOf(ws: Workspace): FileCache {
  let cache = caches.get(ws.root);
  if (cache === undefined) {
    cache = fileCacheFor(ws.root);
    caches.set(ws.root, cache);
    const own = cache;
    process.once('exit', () => own.flush());
  }
  return cache;
}

/** Every import edge of one file, from Bun's scanner. Throws with the file name on a parse error. */
export function scannedImportsOf(ws: Workspace, file: string): ImportEdge[] {
  const fromPkg = ws.ownerOf(file);
  if (fromPkg === undefined) return [];
  const loader = file.endsWith('.tsx') ? 'tsx' : 'ts';
  // What the scanner finds is a function of the file's bytes alone (cacheable); where each specifier lands depends on
  // other files, so it is resolved fresh below, every run.
  const scan = (): { path: string; kind: string }[] => {
    let transpiler = transpilers.get(loader);
    if (transpiler === undefined) {
      transpiler = new Bun.Transpiler({ loader });
      transpilers.set(loader, transpiler);
    }
    try {
      return transpiler
        .scanImports(withTypeMarkersRemoved(readFileSync(file, 'utf8')))
        .map(entry => ({ path: entry.path, kind: entry.kind }));
    } catch (error) {
      throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const found = cacheOf(ws).get('scan-imports', file, loader, scan);
  const fromArea = areaOf(fromPkg, file);
  return found.map(entry => ({
    from: file,
    fromPkg,
    fromArea,
    specifier: entry.path,
    line: 0,
    typeOnly: false,
    kind: entry.kind === 'dynamic-import' ? ('dynamic' as const) : ('import' as const),
    ...resolveSpecifier(ws, file, entry.path),
  }));
}

/** A dynamic `import(...)` whose specifier is not a plain string literal: the edge it makes cannot be known. */
export interface OpaqueImport {
  /** Absolute importing file. */
  readonly from: string;
  /** 1-based line of the specifier expression. */
  readonly line: number;
  /** The specifier expression as written. */
  readonly text: string;
}

/** Every import edge of one file. Throws with the file name on a parse error. */
export function importsOf(ws: Workspace, file: string): ImportEdge[] {
  return importsAndOpaqueOf(ws, file).edges;
}

/**
 * `importsOf` plus the dynamic imports it cannot resolve (a non-literal specifier). A check that must fail closed
 * (the CI scope) reads the second list; the import checks keep reading edges only.
 */
export function importsAndOpaqueOf(
  ws: Workspace,
  file: string,
): { readonly edges: ImportEdge[]; readonly opaque: OpaqueImport[] } {
  const fromPkg = ws.ownerOf(file);
  if (fromPkg === undefined) return { edges: [], opaque: [] };
  // The module record of a file is a function of its bytes alone (cacheable); resolving each specifier to a package
  // and area depends on other files, so it is done fresh below, every run.
  const record = cacheOf(ws).get('module-record', file, '', () => recordOf(file));
  const fromArea = areaOf(fromPkg, file);
  const edges: ImportEdge[] = record.imports.map(entry => ({
    from: file,
    fromPkg,
    fromArea,
    specifier: entry.specifier,
    line: entry.line,
    typeOnly: entry.typeOnly,
    kind: entry.kind,
    ...resolveSpecifier(ws, file, entry.specifier),
  }));
  const opaque: OpaqueImport[] = record.opaque.map(entry => ({ from: file, line: entry.line, text: entry.text }));
  return { edges, opaque };
}

/** What oxc's module record says one file imports, before any specifier is resolved: JSON-safe, so it can be cached. */
export interface ModuleRecord {
  readonly imports: readonly { specifier: string; line: number; typeOnly: boolean; kind: ImportEdge['kind'] }[];
  readonly opaque: readonly { line: number; text: string }[];
}

/**
 * The records computed by THIS process, by the file's path and a hash of its bytes: a run that asks again (the scope reads a test's
 * imports once for the graph and once more for its helpers) finds the answer instead of parsing the file again, which costs
 * far more than reading it. A changed file has another hash, so an answer is never older than the bytes it was made from; a
 * file that does not parse is not remembered (it throws every time). Nothing is written anywhere.
 */
const recordsOfThisProcess = new Map<string, { readonly hash: string; readonly record: ModuleRecord }>();

export const hashOfSource = (source: string): string => new Bun.CryptoHasher('sha256').update(source).digest('hex');

/** Remembers a record made elsewhere (the scope's parse pool) from the bytes that hash to `hash`. */
export function rememberRecord(file: string, hash: string, record: ModuleRecord): void {
  recordsOfThisProcess.set(file, { hash, record });
}

export const moduleRecordOfSource = (file: string, source: string): ModuleRecord => moduleRecordOf(file, source);

function recordOf(file: string): ModuleRecord {
  const source = readFileSync(file, 'utf8');
  const hash = hashOfSource(source);
  const known = recordsOfThisProcess.get(file);
  if (known?.hash === hash) return known.record;
  const record = moduleRecordOf(file, source);
  recordsOfThisProcess.set(file, { hash, record });
  return record;
}

function moduleRecordOf(file: string, source: string): ModuleRecord {
  const parsed = parser()(file, source, { sourceType: 'module' });
  if (parsed.errors.length > 0) {
    throw new Error(`${file}: ${parsed.errors.map(error => error.message).join('; ')}`);
  }
  const imports: { specifier: string; line: number; typeOnly: boolean; kind: ImportEdge['kind'] }[] = [];
  const push = (specifier: string, offset: number, typeOnly: boolean, kind: ImportEdge['kind']): void => {
    imports.push({ specifier, line: lineAt(source, offset), typeOnly, kind });
  };
  for (const record of parsed.module.staticImports) {
    const typeOnly = record.entries.length > 0 && record.entries.every(entry => entry.isType);
    push(record.moduleRequest.value, record.moduleRequest.start, typeOnly, 'import');
  }
  for (const record of parsed.module.staticExports) {
    for (const entry of record.entries) {
      if (entry.moduleRequest === null || entry.moduleRequest === undefined) continue;
      push(entry.moduleRequest.value, entry.moduleRequest.start, entry.isType, 'export');
      break;
    }
  }
  const opaque: { line: number; text: string }[] = [];
  for (const record of parsed.module.dynamicImports) {
    const raw = source.slice(record.moduleRequest.start, record.moduleRequest.end).trim();
    const literal = /^(['"`])([^'"`$]*)\1$/.exec(raw);
    if (literal !== null) push(literal[2] as string, record.moduleRequest.start, false, 'dynamic');
    else opaque.push({ line: lineAt(source, record.moduleRequest.start), text: raw.replace(/\s+/g, ' ') });
  }
  return { imports, opaque };
}
