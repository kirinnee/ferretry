#!/usr/bin/env bun
/**
 * The generated Codex app-server wire types (`bun scripts/local/codex-wire.ts generate | check`).
 *
 * `codex app-server generate-ts --experimental` writes the TypeScript types of every message the app server speaks. We keep
 * only the ones our client uses — the import closure of the paths in `roots.txt` — checked in under
 * `packages/plugins/codex/contract/app-server/generated/<version>/`, with one flat `index.ts` and `PINNED_WIRE_VERSION`.
 *
 * The program that generates them is NEVER the one on PATH: it is the release `daemon/lib/release.ts` pins, downloaded from
 * the registry and refused unless its size and SHA-256 equal the pinned ones (the same check the daemon makes) before `tar`
 * runs. `generate` rewrites the folder; `check` builds the same tree into memory and fails on any file that differs, is
 * missing or is stale — CI runs it whenever the pin, the roots or the generated folder change.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';

/** One pinned platform tarball (the shape of `PinnedRelease` in core-ferrets). */
export interface WireRelease {
  readonly target: string;
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** The three things that touch the world; a test answers them from memory. */
export interface WirePorts {
  readonly download: (url: string) => Promise<Uint8Array>;
  /** Unpacks the VERIFIED archive and returns the path of its `codex` program. Never called before `verifyArchive` passed. */
  readonly unpack: (bytes: Uint8Array, target: string) => Promise<string>;
  /** Runs `<bin> app-server generate-ts --experimental` and returns the whole tree it wrote (path below the root → text). */
  readonly generate: (bin: string) => Promise<ReadonlyMap<string, string>>;
}

export interface WireDiff {
  readonly changed: readonly string[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

const ROOT_PATTERN = /^[A-Za-z0-9_]+(\/[A-Za-z0-9_]+)*$/u;
const IMPORT_PATTERN = /\bfrom\s+(["'])(\.{1,2}\/[^"']+)\1/gu;

/** Every relative module a file imports or re-exports from (`./x`, `../x`); bare packages and absolute paths are not ours. */
export function importsOf(source: string): readonly string[] {
  return [...source.matchAll(IMPORT_PATTERN)].map(match => match[2] as string);
}

/**
 * The files reachable from `roots` by relative imports, as paths below the tree without `.ts`, sorted. A cycle ends; a
 * root or an import the tree does not hold is refused by name (a regenerated tree that lost a type must not shrink silently).
 */
export function closureOf(read: (path: string) => string | undefined, roots: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const visit = (name: string, importer: string | undefined, specifier: string | undefined): void => {
    if (seen.has(name)) return;
    const source = read(`${name}.ts`);
    if (source === undefined)
      throw new Error(
        importer === undefined
          ? `the root ${name}.ts is not in the generated tree`
          : `${importer}.ts imports ${specifier}, which is not in the generated tree`,
      );
    seen.add(name);
    for (const specifier of importsOf(source)) {
      const target = posix.normalize(posix.join(posix.dirname(name), specifier)).replace(/\.ts$/u, '');
      if (target.startsWith('..')) throw new Error(`${name}.ts imports ${specifier}, which leaves the tree`);
      visit(target, name, specifier);
    }
  };
  for (const root of roots) visit(root, undefined, undefined);
  return [...seen].sort();
}

/** The roots list: one path (no extension) per line, `#` comments and blank lines allowed, sorted and without duplicates. */
export function parseRoots(text: string): readonly string[] {
  const roots: string[] = [];
  text.split('\n').forEach((raw, index) => {
    const line = raw.replace(/#.*$/u, '').trim();
    if (line === '') return;
    const where = `roots.txt line ${index + 1}`;
    if (!ROOT_PATTERN.test(line)) throw new Error(`${where}: "${line}" is not a plain path without an extension`);
    const previous = roots.at(-1);
    if (previous === line) throw new Error(`${where}: "${line}" is listed twice`);
    if (previous !== undefined && previous > line) throw new Error(`${where}: "${line}" must come after "${previous}"`);
    roots.push(line);
  });
  if (roots.length === 0) throw new Error('roots.txt lists no root');
  return roots;
}

/**
 * The one `index.ts`: every kept type by its file name, and the version the tree was generated from. Codex writes some types
 * twice (`WebSearchAction` and `v2/WebSearchAction` are different shapes): the first, in sorted order (the top level), keeps
 * the name and a later one is exported as `<Folder><Name>` (`V2WebSearchAction`). A clash that survives that is refused.
 */
export function renderIndex(version: string, names: readonly string[]): string {
  const owners = new Map<string, string>();
  const lines = names.map(path => {
    const name = posix.basename(path);
    const folder = posix.dirname(path).replace(/[^A-Za-z0-9]/gu, '');
    const exported = owners.has(name) ? `${folder.charAt(0).toUpperCase()}${folder.slice(1)}${name}` : name;
    const other = owners.get(exported);
    if (other !== undefined) throw new Error(`"${exported}" is exported by both ${other} and ${path}`);
    owners.set(exported, path);
    return exported === name
      ? `export type { ${name} } from './${path}';`
      : `export type { ${name} as ${exported} } from './${path}';`;
  });
  return [
    '// GENERATED by scripts/local/codex-wire.ts — never edit by hand (the drift check fails if you do).',
    '',
    ...lines,
    '',
    `export const PINNED_WIRE_VERSION = '${version}';`,
    '',
  ].join('\n');
}

export function diffTrees(committed: ReadonlyMap<string, string>, built: ReadonlyMap<string, string>): WireDiff {
  const changed = [...committed.keys()].filter(path => built.has(path) && built.get(path) !== committed.get(path));
  const added = [...built.keys()].filter(path => !committed.has(path));
  const removed = [...committed.keys()].filter(path => !built.has(path));
  return { changed: changed.sort(), added: added.sort(), removed: removed.sort() };
}

/** One line per problem, empty when the checked-in tree is exactly what the pin generates. */
export function checkTree(
  committed: ReadonlyMap<string, string>,
  built: ReadonlyMap<string, string>,
): readonly string[] {
  const diff = diffTrees(committed, built);
  return [
    ...diff.changed.map(path => `changed: ${path}`),
    ...diff.added.map(path => `missing: ${path}`),
    ...diff.removed.map(path => `stale: ${path}`),
  ];
}

export function pickRelease(releases: readonly WireRelease[], target: string): WireRelease {
  const release = releases.find(candidate => candidate.target === target);
  if (release === undefined)
    throw new Error(
      `no pinned release for ${target} (pinned: ${releases.map(candidate => candidate.target).join(', ')})`,
    );
  return release;
}

/** Refuses an archive whose size or SHA-256 is not the pinned one. The same two checks the daemon makes before `tar`. */
export function verifyArchive(bytes: Uint8Array, release: WireRelease): void {
  if (bytes.byteLength !== release.bytes)
    throw new Error(`${release.url}: ${bytes.byteLength} bytes, the pin says ${release.bytes}`);
  if (createHash('sha256').update(bytes).digest('hex') !== release.sha256)
    throw new Error(`${release.url}: the SHA-256 is not the pinned one`);
}

/**
 * The tree `generate` writes and `check` compares, as paths below `generated/<version>/`: download the pinned archive,
 * verify it, unpack it, run it, keep the closure of the roots, add the index.
 */
export async function buildWireTree(input: {
  readonly version: string;
  readonly releases: readonly WireRelease[];
  readonly target: string;
  readonly roots: string;
  readonly ports: WirePorts;
}): Promise<ReadonlyMap<string, string>> {
  const roots = parseRoots(input.roots);
  const release = pickRelease(input.releases, input.target);
  const archive = await input.ports.download(release.url);
  verifyArchive(archive, release);
  const bin = await input.ports.unpack(archive, release.target);
  const full = await input.ports.generate(bin);
  const names = closureOf(path => full.get(path), roots);
  const built = new Map<string, string>(names.map(name => [`${name}.ts`, full.get(`${name}.ts`) as string]));
  built.set('index.ts', renderIndex(input.version, names));
  return new Map([...built].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

// ─── the command line (the world; not unit tested, exercised by `check` in CI) ───────────────────────────────────────────────

const HERE = import.meta.dir;
const PLUGIN = join(HERE, '..', '..', 'packages', 'plugins', 'codex');
const GENERATED = join(PLUGIN, 'contract', 'app-server', 'generated');
const ROOTS = join(PLUGIN, 'contract', 'app-server', 'roots.txt');
const REGENERATE = 'bun scripts/local/codex-wire.ts generate';

function hostTarget(): string {
  const os = process.platform === 'darwin' ? 'darwin' : 'linux';
  return `${os}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;
}

function readTree(root: string, prefix = ''): Map<string, string> {
  const tree = new Map<string, string>();
  if (!existsSync(root)) return tree;
  for (const entry of readdirSync(root).sort()) {
    const path = join(root, entry);
    const name = prefix === '' ? entry : `${prefix}/${entry}`;
    if (statSync(path).isDirectory()) for (const [key, value] of readTree(path, name)) tree.set(key, value);
    else tree.set(name, readFileSync(path, 'utf8'));
  }
  return tree;
}

function realPorts(triples: Readonly<Record<string, string>>): WirePorts {
  const work = mkdtempSync(join(tmpdir(), 'codex-wire-'));
  process.on('exit', () => rmSync(work, { recursive: true, force: true }));
  return {
    download: async url => {
      const response = await fetch(url, { redirect: 'error' });
      if (!response.ok) throw new Error(`${url}: the registry answered ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    },
    unpack: async (bytes, target) => {
      const member = `package/vendor/${triples[target]}/bin/codex`;
      const run = Bun.spawnSync(['tar', '-xzf', '-', '-C', work, member], {
        stdin: bytes,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      if (run.exitCode !== 0) throw new Error(`tar could not unpack ${member}: ${run.stderr.toString().trim()}`);
      return join(work, member);
    },
    generate: async bin => {
      const out = join(work, 'ts');
      const home = join(work, 'home');
      mkdirSync(home, { recursive: true });
      const run = Bun.spawnSync([bin, 'app-server', 'generate-ts', '--experimental', '--out', out], {
        env: { PATH: process.env['PATH'] ?? '', HOME: home, CODEX_HOME: home },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      if (run.exitCode !== 0) throw new Error(`generate-ts failed: ${run.stderr.toString().trim()}`);
      return readTree(out);
    },
  };
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command !== 'generate' && command !== 'check') {
    console.error('usage: bun scripts/local/codex-wire.ts <generate|check>');
    process.exit(2);
  }
  const { CODEX_RELEASES, CODEX_TRIPLES, CODEX_VERSION } = await import(join(PLUGIN, 'daemon', 'lib', 'release.ts'));
  const ports = realPorts(CODEX_TRIPLES);
  const wanted = await buildWireTree({
    version: CODEX_VERSION,
    releases: CODEX_RELEASES,
    target: hostTarget(),
    roots: readFileSync(ROOTS, 'utf8'),
    ports,
  });
  const tree = new Map([...wanted].map(([path, text]) => [`${CODEX_VERSION}/${path}`, text]));
  if (command === 'generate') {
    rmSync(GENERATED, { recursive: true, force: true });
    for (const [path, text] of tree) {
      mkdirSync(dirname(join(GENERATED, path)), { recursive: true });
      writeFileSync(join(GENERATED, path), text);
    }
    console.error(`wrote ${tree.size} files for codex ${CODEX_VERSION} under ${GENERATED}`);
    return;
  }
  const problems = checkTree(readTree(GENERATED), tree);
  if (problems.length > 0) {
    console.error(`the checked-in Codex wire types are not what codex ${CODEX_VERSION} generates:`);
    for (const problem of problems) console.error(`  ${problem}`);
    console.error(`run: ${REGENERATE}`);
    process.exit(1);
  }
  console.error(`codex ${CODEX_VERSION} wire types: ${tree.size} files, no drift`);
}

if (import.meta.main) await main();
