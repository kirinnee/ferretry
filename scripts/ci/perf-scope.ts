/**
 * THE PERF SCOPE: which perf test files a pull request has to run (docs/standards/ci-cd, "Performance Tests").
 *
 * The perf tier is ~10.5 min on a 4x8 (~42 unit-minutes) and it used to start on EVERY pull request push. It now
 * starts only when the push reaches a perf test, decided on a free GitHub runner BEFORE the Namespace runner is
 * requested, and a push that reaches some perf files runs just those. A perf test is only ever skipped on a pull request
 * (perf there is report-only), and `main`, a dispatch, another base and the `full-ci` label run it whole.
 *
 * It reuses the Quick scope (`scope.ts`): the gate, the allowlist of plugin paths, the manifest rules and the
 * plugin dependency graph. A WRONG FILTER SKIPS TESTS SILENTLY, so every doubt RUNS the file:
 *
 *   1. The Quick gate is closed (a push to main, another base, the `full-ci` label), or the changed files cannot be
 *      computed or are empty: the whole tier runs.
 *   2. Every changed path is one of three kinds, and a path of NO kind runs the whole tier (the allowlist is the only list):
 *        - a PLUGIN path (`packages/plugins/<one>/...`): Quick's own rules decide it (a `package.json`, a manifest or a
 *          ports-pending record is FULL), and the selection is the changed plugins plus everything that depends on them.
 *        - a platform path under `packages/` (core, app, cli, std, the worker packages): not a package.json (FULL). It
 *          matters to exactly the perf files that import it, found by reading their imports file by file (below).
 *        - an INERT path (`docs/`, a markdown file at the root, `Casks/`, the changelogs, `VERSION`, a workflow other
 *          than ci.yaml): it reaches no perf test by itself.
 *   3. A perf file runs when its plugin is selected, when it reaches a selected plugin, or when it imports a changed
 *      platform file. What it imports is read from the file: every import and re-export and every literal dynamic
 *      import, followed through each file that is not a plugin's (its helpers, a platform package's own code, scripts) and,
 *      through a package's `exports`, a package import. A plugin an import lands in is taken at PACKAGE level: what that
 *      plugin reaches is Quick's graph. A computed `import()` with a relative literal prefix lands on every file under it.
 *   4. A perf file with any other computed `import()`, an import that resolves to no file, an undeclared read of the source
 *      tree (`scope-readers.ts`, Quick's rule, helpers included), a `// scope-deps: all` or a declaration naming a
 *      platform package ALWAYS runs. A checked `// scope-deps:` list of plugins adds those plugins to what it reaches.
 *   5. A perf file this module never saw is not skipped: the scope outputs the files to SKIP, and `test.sh perf` runs
 *      everything it enumerates that is not in that list.
 *
 * Quick's "hub" rule is NOT used (a plugin that a platform package depends on): it exists because a platform package's unit tests
 * always run and may reach any plugin; here the platform perf files' reach is read, not assumed.
 *
 * DECLARED GAPS (accepted because perf is report-only on a pull request and `main` runs it whole and blocking): a perf test
 * that SPAWNS a process which loads code the test never imports, and a perf test that reads a file by a path built
 * from plain strings, reach code the import graph cannot see. Quick's scope has the same two.
 *
 * `selectPerf` is pure; the git and file-system reads are below it, and every failure there ends in a whole-tier run.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { importsAndOpaqueOf } from '../gen/lib/imports.ts';
import type { Workspace, WorkspacePackage } from '../gen/lib/workspace.ts';
import { changedFiles } from './changed-files.ts';
import { declarationAbove, declarationOf, readersOf, repoFiles, resolveDeclaration } from './scope-readers.ts';
import { cleanPath, gate, isPlugin, type PackageNode, readGraph, type ScopeInput, selectScope } from './scope.ts';

/** What the scope knows about one perf test file. */
export interface PerfFile {
  /** Repo-relative path, `/`-separated, as `test.sh perf` enumerates it. */
  readonly file: string;
  /** The workspace package that owns it. */
  readonly owner: string;
  /** Names of the plugin packages a checked `// scope-deps:` declaration says it reads (taken at package level). */
  readonly declared: ReadonlySet<string>;
  /** Every repo-relative file it imports, transitively, in any package (itself included). */
  readonly visited: ReadonlySet<string>;
  /** Why it always runs, when it does (a doubt). */
  readonly always?: string;
}

export type PerfDecision =
  | { readonly mode: 'full'; readonly reason: string }
  | {
      readonly mode: 'scoped';
      readonly run: readonly { readonly file: string; readonly why: string }[];
      readonly skip: readonly string[];
    }
  | { readonly mode: 'none'; readonly reason: string; readonly skip: readonly string[] };

const full = (reason: string): PerfDecision => ({ mode: 'full', reason });

export interface PerfInput extends ScopeInput {
  readonly files: readonly PerfFile[];
}

/** Paths that reach no perf test by themselves (rule 2). A workflow other than ci.yaml is not a step of the perf job. */
const INERT = [
  /^docs\//,
  /^[^/]+\.md$/,
  /^Casks\//,
  /^Changelog(\.old)?\.md$/,
  /^VERSION$/,
  /^LICENSE[^/]*$/,
  /^\.github\/workflows\/(?!ci\.yaml$)[^/]+\.ya?ml$/,
];
export const isInert = (path: string): boolean => INERT.some(pattern => pattern.test(path));

/**
 * Quick's graph with the platform packages' own dependencies removed. Quick calls a plugin that a platform package depends
 * on a HUB and runs everything, because that package's unit tests always run and may reach any plugin. Perf has no such
 * rule: what a platform perf file reaches is read from the file (`reachOf`).
 */
export function withoutPlatformEdges(
  packages: readonly PackageNode[],
  dependsOn: ReadonlyMap<string, ReadonlySet<string>>,
): Map<string, ReadonlySet<string>> {
  const platform = new Set(packages.filter(pkg => !isPlugin(pkg)).map(pkg => pkg.name));
  return new Map([...dependsOn].map(([name, deps]) => [name, platform.has(name) ? new Set<string>() : deps] as const));
}

/** Rules 1-5, from the Quick inputs and the facts of every perf file. */
export function selectPerf(input: PerfInput): PerfDecision {
  const closed = gate(input);
  if (closed !== undefined)
    return full(`the Quick scope is FULL: ${closed.mode === 'full' ? closed.reason : 'closed'}`);
  if (input.changed === undefined)
    return full(`the changed files could not be computed (${input.changedError ?? 'no reason given'})`);
  if (input.changed.length === 0)
    return full('the diff against the merge-base is empty, which no scope can be proved from');
  if (input.files.length === 0) return full('no perf test file was found, which no scope can be proved from');

  const pluginPaths: string[] = [];
  const platformPaths: string[] = [];
  for (const path of input.changed) {
    if (!cleanPath(path)) return full(`the changed path ${JSON.stringify(path)} is not a plain repository path`);
    if (path.startsWith('packages/plugins/')) pluginPaths.push(path);
    else if (isInert(path)) continue;
    else if (path.startsWith('packages/')) {
      if (path.split('/').at(-1) === 'package.json')
        return full(`${path} changes a package's dependency declaration, which every test can reach`);
      if (path.split('/').some(segment => segment === 'ports-pending' || segment.startsWith('ports-pending.')))
        return full(`${path} is a ports-pending record, which the cross-plugin validation reads`);
      platformPaths.push(path);
    } else return full(`${path} is outside the packages and is not known to be inert for perf`);
  }

  // The plugin half is Quick's own selection over just the plugin paths (it answers FULL for a manifest, a package.json
  // and a selection that covers every plugin), with the hub rule off.
  // A plugin's own tests and markdown never select the plugin (they reach a perf test only by being imported: the file-level
  // check below); a plugin path that can change what the plugin DOES does.
  const selecting = pluginPaths.filter(path => !path.includes('/tests/') && !path.endsWith('.md'));
  const selected = new Map<string, string>();
  if (selecting.length > 0) {
    const scope = selectScope({
      ...input,
      changed: selecting,
      dependsOn: withoutPlatformEdges(input.packages, input.dependsOn),
    });
    if (scope.mode === 'full') return full(`the Quick scope is FULL for the plugin paths: ${scope.reason}`);
    for (const pkg of scope.selected) selected.set(pkg.name, pkg.why);
  }

  // Inert paths reach nothing, so a change of nothing else leaves even the files that always run alone: the doubts they carry
  // (a computed import, a read of the source tree) are about SOURCE, and no perf test reads a document.
  const inertOnly = pluginPaths.length === 0 && platformPaths.length === 0;
  const run: { file: string; why: string }[] = [];
  const skip: string[] = [];
  for (const perf of input.files) {
    const declared = [...perf.declared].sort().find(name => selected.has(name));
    const touched = [...pluginPaths, ...platformPaths].find(path => perf.visited.has(path));
    const why =
      perf.always !== undefined && !inertOnly
        ? `always runs: ${perf.always}`
        : selected.has(perf.owner)
          ? `its plugin ${perf.owner} is selected (${selected.get(perf.owner)})`
          : declared !== undefined
            ? `it declares scope-deps on ${declared} (${selected.get(declared)})`
            : touched !== undefined
              ? `it imports the changed ${touched}`
              : undefined;
    if (why === undefined) skip.push(perf.file);
    else run.push({ file: perf.file, why });
  }
  if (skip.length === 0)
    return full(`the change reaches all ${input.files.length} perf test files, so nothing could be skipped`);
  const kinds = [
    pluginPaths.length > 0
      ? `${pluginPaths.length} plugin file(s)${selected.size > 0 ? ` (${[...selected.keys()].map(name => name.replace('@ferretry/plugin-', '')).join(', ')} selected)` : ''}`
      : '',
    platformPaths.length > 0 ? `${platformPaths.length} platform file(s)` : '',
    input.changed.length - pluginPaths.length - platformPaths.length > 0
      ? `${input.changed.length - pluginPaths.length - platformPaths.length} inert file(s)`
      : '',
  ].filter(kind => kind !== '');
  if (run.length === 0)
    return {
      mode: 'none',
      reason: `the change (${kinds.join(', ')}) reaches no perf test: none imports a changed file, none belongs to or reaches a selected plugin, and none always runs`,
      skip: [...skip].sort(),
    };
  return { mode: 'scoped', run, skip: [...skip].sort() };
}

/** The decision as the lines printed at the top of the job and in the step summary. */
export function describePerf(decision: PerfDecision, total: number): string[] {
  if (decision.mode === 'full') return [`Perf scope: FULL - ${decision.reason}. Every perf test runs.`];
  if (decision.mode === 'none')
    return [`Perf skipped: ${decision.reason}. All ${decision.skip.length} perf test files skipped.`];
  const lines = [
    `Perf scope: SCOPED - ${decision.run.length} of ${total} perf test files run, ${decision.skip.length} skipped. This is NOT the full perf tier.`,
  ];
  for (const item of decision.run) lines.push(`  run  ${item.file} (${item.why})`);
  for (const file of decision.skip) lines.push(`  skip ${file}`);
  return lines;
}

// ─── reading the repository ───────────────────────────────────────────────────────────────────────────────────────

const CODE = /\.[cm]?[jt]sx?$/;
/** `// scope-deps: manifests` above a computed `import()`, exactly as scope.ts reads it. */
const MANIFESTS_MARKER = /^\s*\/\/\s*scope-deps:\s*manifests\s*$/;

/** The file a relative specifier lands on (extension and index resolution as Bun does it), or undefined. */
function resolveFile(from: string, specifier: string): string | undefined {
  // A Vite suffix (`./worker.ts?worker&url`, `?raw`) names the same file; a declaration file (`./x` -> `x.d.ts`) is the one
  // TypeScript picks for a module that has no source of its own.
  const base = resolve(dirname(from), specifier.replace(/\?.*$/, ''));
  const stripped = base.replace(/\.[cm]?js$/, '');
  for (const candidate of [
    base,
    ...['.ts', '.tsx', '.d.ts', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json'].map(ext => base + ext),
    ...(stripped === base ? [] : ['.ts', '.tsx', '.mts', '.cts'].map(ext => stripped + ext)),
    ...['index.ts', 'index.tsx', 'index.js'].map(name => join(base, name)),
  ])
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  return undefined;
}

/** The file a package import (`@ferretry/kernel/contract`) lands on through the package's `exports`, or undefined. */
function exportFile(pkg: WorkspacePackage, specifier: string): string | undefined {
  const sub = specifier === pkg.name ? '.' : `./${specifier.slice(pkg.name.length + 1)}`;
  const exports = pkg.exports as Record<string, unknown>;
  const pick = (value: unknown): string | undefined => {
    if (typeof value === 'string') return value;
    if (typeof value !== 'object' || value === null) return undefined;
    for (const key of ['bun', 'import', 'default', 'types'] as const) {
      const found = pick((value as Record<string, unknown>)[key]);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  let target = pick(exports[sub]);
  if (target === undefined)
    for (const [key, value] of Object.entries(exports)) {
      const star = key.indexOf('*');
      if (star < 0 || !sub.startsWith(key.slice(0, star)) || !sub.endsWith(key.slice(star + 1))) continue;
      target = pick(value)?.replaceAll('*', sub.slice(star, sub.length - (key.length - star - 1)));
      break;
    }
  if (target === undefined) return undefined;
  const file = resolve(pkg.dir, target);
  return existsSync(file) && statSync(file).isFile() ? file : undefined;
}

const lines = new Map<string, string[]>();
const sourceLines = (file: string): string[] => {
  let text = lines.get(file);
  if (text === undefined) lines.set(file, (text = readFileSync(file, 'utf8').split('\n')));
  return text;
};

/** Every file under a folder, without entering `node_modules`. */
function filesUnder(folder: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(path));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

const repoFileCache = new Map<string, readonly string[]>();
/** The repository's files, listed once per root (a declaration resolves paths and globs against them). */
const repoFilesOf = (root: string): readonly string[] => {
  let listed = repoFileCache.get(root);
  if (listed === undefined) repoFileCache.set(root, (listed = repoFiles(root)));
  return listed;
};

/** What one file imports, before anything is followed. */
interface Direct {
  /** The files it imports, in any package (code is followed; anything else is a leaf). */
  readonly files: readonly string[];
  /** The first reason it cannot be sure what the file imports. */
  readonly always?: string;
}

function directOf(ws: Workspace, file: string, memo: Map<string, Direct>): Direct {
  const known = memo.get(file);
  if (known !== undefined) return known;
  const where = relative(ws.root, file);
  const found = importsAndOpaqueOf(ws, file);
  const files = new Set<string>();
  let always: string | undefined;
  for (const op of found.opaque) {
    // A computed import that reaches only plugin manifests says so on the line above it (scope.ts's marker); a change to
    // a manifest is FULL already, and what a manifest imports is Quick's graph.
    if (
      sourceLines(file)
        .slice(Math.max(0, op.line - 3), op.line - 1)
        .some(line => MANIFESTS_MARKER.test(line))
    )
      continue;
    // A computed import that names its inputs (`// scope-deps: <item>, ...` above it, scope.ts's declaration): a path or glob
    // item lands on the files it matches, a package item on every file of that package, `self` on nothing. `all`, or a
    // declaration that names nothing that exists, leaves it a doubt.
    const declaration = declarationAbove(sourceLines(file), op.line);
    if (declaration !== undefined) {
      const resolved = resolveDeclaration(ws, repoFilesOf(ws.root), declaration);
      if (resolved.problems.length > 0) always ??= `${where}:${declaration.line}: scope-deps ${resolved.problems[0]}`;
      else if (resolved.all) always ??= `${where}:${declaration.line}: declares scope-deps: all`;
      else {
        for (const match of resolved.files) files.add(join(ws.root, match));
        // Only an item that IS a package name takes the whole package; a path item takes the files it matched.
        for (const item of declaration.items) {
          const pkg = ws.byName(item);
          if (pkg !== undefined) for (const under of filesUnder(pkg.dir)) files.add(under);
        }
        continue;
      }
    }
    // `./views/${name}.tsx`: everything before the first hole is a relative folder, so the import lands under it.
    const prefix = /^`(\.{1,2}\/[^`$]*)\$\{/.exec(op.text)?.[1];
    const folder =
      prefix === undefined ? undefined : resolve(dirname(file), prefix.slice(0, prefix.lastIndexOf('/') + 1));
    if (folder !== undefined && !relative(ws.root, folder).startsWith('..') && existsSync(folder)) {
      for (const under of filesUnder(folder)) files.add(under);
    } else always ??= `${where}:${op.line}: import(${op.text}) has no literal specifier`;
  }
  for (const edge of found.edges) {
    const relativeSpecifier = edge.specifier.startsWith('.') || edge.specifier.startsWith('/');
    if (edge.toPkg === undefined && !relativeSpecifier) continue; // an npm package or a node builtin
    const target = relativeSpecifier
      ? resolveFile(file, edge.specifier)
      : edge.toPkg === undefined
        ? undefined
        : exportFile(edge.toPkg, edge.specifier);
    if (target === undefined) always ??= `${where}:${edge.line}: ${JSON.stringify(edge.specifier)} resolves to no file`;
    else files.add(target);
  }
  const direct: Direct = { files: [...files], ...(always === undefined ? {} : { always }) };
  memo.set(file, direct);
  return direct;
}

/**
 * The plugin packages one perf test file reaches through its imports, the files it imports file by file through
 * everything that is not a plugin, and the first reason it cannot be sure (an `always`). Throws on a file that does not
 * parse; the caller turns that into FULL.
 */
export function reachOf(
  ws: Workspace,
  file: string,
  memo = new Map<string, Direct>(),
): { visited: Set<string>; always?: string } {
  const visited = new Set<string>();
  let always: string | undefined;
  const queue = [file];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head] as string;
    const rel = relative(ws.root, current).split('\\').join('/');
    if (visited.has(rel)) continue;
    visited.add(rel);
    if (!CODE.test(current)) continue; // a json or css import is a leaf
    const direct = directOf(ws, current, memo);
    always ??= direct.always;
    queue.push(...direct.files);
  }
  return { visited, ...(always === undefined ? {} : { always }) };
}

/** Every perf test file, as `scripts/ci/test.sh perf` enumerates them. */
export function perfFilesOf(root: string): string[] {
  return repoFiles(root)
    .filter(
      file =>
        file.startsWith('packages/') &&
        !file.includes('/node_modules/') &&
        /\.test\.tsx?$/.test(file) &&
        file.includes('/tests/perf/'),
    )
    .sort();
}

/** The facts of every perf file. */
export function readPerfFiles(ws: Workspace, root: string): PerfFile[] {
  const files = repoFiles(root);
  const cache = new Map();
  const memo = new Map<string, Direct>();
  return perfFilesOf(root).map(file => {
    const abs = join(root, file);
    const owner = ws.ownerOf(abs);
    if (owner === undefined)
      return {
        file,
        owner: '',
        declared: new Set<string>(),
        visited: new Set([file]),
        always: 'it belongs to no workspace package',
      };
    const reach = reachOf(ws, abs, memo);
    const declared = new Set<string>();
    let always = reach.always;
    const declaration = declarationOf(readFileSync(abs, 'utf8'));
    if (declaration === undefined) {
      const why = readersOf(ws, abs, cache);
      if (why.length > 0) always ??= `reads the source tree: ${why[0]}`;
    } else {
      const resolved = resolveDeclaration(ws, files, declaration);
      if (resolved.problems.length > 0) always ??= `its scope-deps declaration is wrong: ${resolved.problems[0]}`;
      if (resolved.all) always ??= 'declares scope-deps: all';
      for (const name of resolved.packages) {
        const pkg = ws.byName(name);
        if (pkg !== undefined && isPlugin(pkg)) declared.add(name);
        else always ??= `its scope-deps declaration names the platform package ${name}`;
      }
    }
    return { file, owner: owner.name, declared, visited: reach.visited, ...(always === undefined ? {} : { always }) };
  });
}

// ─── the command line ─────────────────────────────────────────────────────────────────────────────────────────────

const parseLabels = (raw: string | undefined): string[] => {
  if (raw === undefined || raw.trim() === '') return [];
  const value: unknown = JSON.parse(raw);
  if (value === null) return [];
  if (!Array.isArray(value) || !value.every(label => typeof label === 'string'))
    throw new Error('labels are not a JSON list of strings');
  return value;
};

/** Reads the CI environment, decides, prints the decision and writes the job outputs. Never throws: a failure is FULL. */
export async function decide(
  root: string,
  env: Record<string, string | undefined>,
  out: string,
): Promise<PerfDecision> {
  let decision: PerfDecision;
  let total = 0;
  try {
    const event = env.FY_SCOPE_EVENT;
    const baseRef = env.FY_SCOPE_BASE_REF;
    const labels = parseLabels(env.FY_SCOPE_LABELS);
    const closed = gate({ event, baseRef, labels });
    if (closed !== undefined)
      decision = full(`the Quick scope is FULL: ${closed.mode === 'full' ? closed.reason : 'closed'}`);
    else {
      const changed = changedFiles(root, env.FY_SCOPE_BASE_SHA ?? '', env.FY_SCOPE_HEAD_SHA ?? '');
      const graph = await readGraph(root, { includeTests: false });
      const { loadWorkspace } = await import('../gen/lib/workspace.ts');
      const files = readPerfFiles(loadWorkspace(root), root);
      total = files.length;
      decision = selectPerf({
        event,
        baseRef,
        labels,
        changed: 'files' in changed ? changed.files : undefined,
        ...('error' in changed ? { changedError: changed.error } : {}),
        packages: graph.packages,
        dependsOn: graph.dependsOn,
        opaque: graph.opaque,
        readers: graph.readers,
        files,
      });
    }
  } catch (error) {
    decision = full(`the perf scope could not be computed (${error instanceof Error ? error.message : String(error)})`);
  }
  const lines = describePerf(decision, total);
  for (const line of lines) console.log(line);
  appendFileSync(env.GITHUB_STEP_SUMMARY ?? '/dev/null', `\n### Perf scope\n\n\`\`\`\n${lines.join('\n')}\n\`\`\`\n`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(decision, null, 2)}\n`);
  writeOutputs(decision, env.GITHUB_OUTPUT);
  return decision;
}

/**
 * The job outputs the workflow reads: `run` (`false` only when NO perf file is reached, so a missing output is a full
 * run) and `skip` (the files `test.sh perf` leaves out, one per line; empty means none).
 */
export function writeOutputs(decision: PerfDecision, outputFile: string | undefined): void {
  if (outputFile === undefined || outputFile === '') return;
  const skip = decision.mode === 'full' ? [] : decision.skip;
  appendFileSync(
    outputFile,
    [
      `run=${decision.mode === 'none' ? 'false' : 'true'}`,
      'skip<<FY_PERF_SKIP_EOF',
      ...skip,
      'FY_PERF_SKIP_EOF',
      '',
    ].join('\n'),
  );
}

if (import.meta.main) {
  const [command, file] = process.argv.slice(2);
  if (command === 'decide') await decide(process.cwd(), process.env, file ?? 'coverage/ci/perf-scope.json');
  else {
    console.error('usage: perf-scope.ts decide [<out.json>]');
    process.exit(2);
  }
}
