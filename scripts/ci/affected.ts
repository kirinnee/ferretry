/**
 * File-level affected selection for the server node proof. A wrong selection silently skips a red test, so uncertainty
 * always runs the test, and unknown runner/configuration inputs run the whole suite. Unit tests use their import and
 * preload closures plus additive declarations; source-tree readers always run. Integration, SIT and script tests stay
 * full until their runtime inputs can be proved. Every package source change invalidates generated consumers: registry
 * discovery uses existence, imports and content, including entries absent after a deletion or rename.
 *
 * Git selection requires a clean tracked checkout of the requested head tree. Repository read failures become FULL;
 * failed enumeration also exits nonzero, so the proof cannot mistake an empty list for success.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Workspace } from '../gen/lib/workspace.ts';
import { changedFiles, git } from './changed-files.ts';
import { reachOf } from './perf-scope.ts';
import { declarationOf, readersOf, repoFiles, resolveDeclaration } from './scope-readers.ts';
import { cleanPath } from './scope.ts';

export const TIERS = ['unit', 'int', 'sit', 'scripts'] as const;
export type Tier = (typeof TIERS)[number];

/** What the selection knows about one test file. */
export interface TestFacts {
  /** Repo-relative path, `/`-separated. */
  readonly file: string;
  readonly tier: Tier;
  /** Unit import/preload closure (itself included); always-full tiers need only their own file. */
  readonly visited: ReadonlySet<string>;
  /** Repo-relative files a checked `scope-deps` declaration (or the manifests marker) names. */
  readonly declaredFiles: ReadonlySet<string>;
  /** Repo-relative folders of the packages a declaration names (`@ferretry/x`): any file under one is a reach. */
  readonly declaredFolders: ReadonlySet<string>;
  /** Why it always runs, when it does (a doubt). */
  readonly always?: string;
  /** Why it may read the source tree: declarations never erase this uncertainty. */
  readonly reader?: string;
}

export type AffectedDecision =
  | { readonly mode: 'full'; readonly reason: string }
  | {
      readonly mode: 'scoped';
      readonly changed: readonly string[];
      readonly run: readonly { readonly file: string; readonly tier: Tier; readonly why: string }[];
      readonly skip: readonly { readonly file: string; readonly tier: Tier }[];
    };

const full = (reason: string): AffectedDecision => ({ mode: 'full', reason });

/** Known data paths: they still reach all readers, opaque imports and unmodeled tiers. */
const INERT: readonly RegExp[] = [
  /^docs\//,
  /^[^/]+\.md$/,
  /^migration\//,
  /^Casks\//,
  /^Changelog(\.old)?\.md$/,
  /^VERSION$/,
  /^LICENSE[^/]*$/,
  /^composition\.tsv$/,
];
export const isInertPath = (path: string): boolean => INERT.some(pattern => pattern.test(path));

/** The tier a repo-relative test file belongs to, or undefined for a file no tier here runs (perf, realworld). */
export function tierOf(file: string): Tier | undefined {
  if (!/\.test\.tsx?$/.test(file) || /(^|\/)node_modules\//.test(file)) return undefined;
  if (file.startsWith('scripts/')) return 'scripts';
  if (!file.startsWith('packages/')) return undefined;
  if (/\/tests\/(realworld|perf)\//.test(file)) return undefined;
  if (file.includes('/tests/integration/')) return 'int';
  if (file.includes('/tests/sit/')) return 'sit';
  return 'unit';
}

/** Rules 1-4: the tests a change can reach, from the facts of every test. */
export function selectAffected(input: {
  /** The changed paths (both sides of a rename), or undefined when they could not be computed. */
  readonly changed: readonly string[] | undefined;
  readonly changedError?: string;
  readonly tests: readonly TestFacts[];
}): AffectedDecision {
  if (input.changed === undefined)
    return full(`the changed files could not be computed (${input.changedError ?? 'no reason given'})`);
  if (input.changed.length === 0)
    return full('the diff against the merge-base is empty, which no selection can be proved from');
  if (input.tests.length === 0) return full('no test file was found, which no selection can be proved from');

  const touched = new Set<string>();
  const folders: string[] = [];
  let packageChanged = false;
  for (const path of input.changed) {
    if (!cleanPath(path)) return full(`the changed path ${JSON.stringify(path)} is not a plain repository path`);
    if (path.split('/').some(segment => segment === 'ports-pending' || segment.startsWith('ports-pending.')))
      return full(`${path} is a ports-pending record, which the cross-plugin validation reads`);
    if (path.startsWith('packages/')) {
      if (path.split('/').at(-1) === 'package.json')
        return full(`${path} changes a package's dependency declaration, which every test can reach`);
      // Package location alone proves nothing about config, assets or other runtime inputs.
      if (!CODE.test(path)) return full(`${path} is an unknown package-local input`);
      if (/(^|\/)(tsconfig[^/]*|bunfig[^/]*|[^/]*\.config\.[^/]+)$/.test(path))
        return full(`${path} changes runner or build configuration`);
      packageChanged = true;
    } else if (path.startsWith('scripts/')) {
      if (path.startsWith('scripts/gen/') || !/\.test\.tsx?$/.test(path))
        return full(`${path} changes repository tooling or generated-registry inputs`);
    } else if (!isInertPath(path))
      return full(`${path} is outside the packages and is not known to be inert for the tests`);
    touched.add(path);
    folders.push(path);
  }
  if (packageChanged)
    for (const test of input.tests)
      for (const file of test.visited) if (/(^|\/)generated\//.test(file)) touched.add(file);

  const run: { file: string; tier: Tier; why: string }[] = [];
  const skip: { file: string; tier: Tier }[] = [];
  for (const test of input.tests) {
    const reached = [...touched].find(path => test.visited.has(path));
    const declared =
      [...test.declaredFiles].find(file => touched.has(file)) ??
      [...test.declaredFolders].find(folder => folders.some(path => path.startsWith(`${folder}/`)));
    const why =
      test.tier === 'scripts'
        ? "a script test: the repository's own tools read the whole tree"
        : test.tier === 'int' || test.tier === 'sit'
          ? 'runtime inputs are not fully modeled: the whole integration/SIT tier runs'
          : test.always !== undefined
            ? `always runs: ${test.always}`
            : reached !== undefined
              ? `it imports the changed ${reached}`
              : declared !== undefined
                ? `it declares scope-deps on the changed ${declared}`
                : test.reader !== undefined
                  ? `it may read the source tree: ${test.reader}`
                  : undefined;
    if (why === undefined) skip.push({ file: test.file, tier: test.tier });
    else run.push({ file: test.file, tier: test.tier, why });
  }
  if (skip.length === 0)
    return full(`the change reaches all ${input.tests.length} test files, so nothing could be skipped`);
  return { mode: 'scoped', changed: [...input.changed].sort(), run, skip };
}

/** The decision as the lines printed at the top of a node proof. */
export function describeAffected(decision: AffectedDecision, total: number): string[] {
  if (decision.mode === 'full') return [`Affected: FULL - ${decision.reason}. Every test runs.`];
  const lines = [
    `Affected: SCOPED - ${decision.run.length} of ${total} test files run, ${decision.skip.length} skipped. This is NOT the full suite.`,
  ];
  for (const tier of TIERS) {
    const ran = decision.run.filter(item => item.tier === tier).length;
    const skipped = decision.skip.filter(item => item.tier === tier).length;
    if (ran + skipped > 0) lines.push(`  ${tier.padEnd(7)} ${ran} run, ${skipped} skipped`);
  }
  return lines;
}

// ─── reading the repository ───────────────────────────────────────────────────────────────────────────────────────

const MANIFESTS_MARKER = /^\s*\/\/\s*scope-deps:\s*manifests\s*$/m;
const CODE = /\.[cm]?[jt]sx?$/;

/** The facts of every test file the four tiers run. */
export function readTestFacts(ws: Workspace, root: string): TestFacts[] {
  const files = repoFiles(root);
  const tests = files.filter(file => tierOf(file) !== undefined).sort();
  const manifests = files.filter(file => /^packages\/[^/]+\/[^/]+\/(manifest\.ts|manifest\/)/.test(file));
  // A file with `// scope-deps: manifests` above a computed import loads every plugin manifest: its readers reach them all.
  const loadsManifests = new Set(
    files
      .filter(file => file.startsWith('packages/') && CODE.test(file))
      .filter(file => {
        try {
          return MANIFESTS_MARKER.test(readFileSync(join(root, file), 'utf8'));
        } catch {
          return false;
        }
      }),
  );
  const memo = new Map();
  const readCache = new Map();
  // A preload executes before every unit test even when no test imports it. Other tiers are already full.
  const preloads = new Map<Tier, { visited: Set<string>; always?: string }>();
  for (const tier of ['unit'] as const) {
    const config = join(root, `bunfig.${tier}.toml`);
    const visited = new Set<string>();
    let always: string | undefined;
    if (existsSync(config)) {
      const parsed = Bun.TOML.parse(readFileSync(config, 'utf8')) as { test?: { preload?: unknown } };
      const entries = parsed.test?.preload ?? [];
      if (!Array.isArray(entries) || entries.some(entry => typeof entry !== 'string'))
        throw new Error(`invalid preload list in ${config}`);
      for (const entry of entries) {
        const reach = reachOf(ws, join(root, entry), memo);
        for (const file of reach.visited) visited.add(file);
        always ??= reach.always;
      }
    }
    preloads.set(tier, { visited, ...(always === undefined ? {} : { always }) });
  }
  return tests.map(file => {
    const tier = tierOf(file) as Tier;
    const abs = join(root, file);
    const base = { file, tier, declaredFiles: new Set<string>(), declaredFolders: new Set<string>() };
    if (tier !== 'unit') return { ...base, visited: new Set([file]) };
    let reach: { visited: Set<string>; always?: string };
    try {
      reach = reachOf(ws, abs, memo);
    } catch (error) {
      return {
        ...base,
        visited: new Set([file]),
        always: `its imports could not be read (${error instanceof Error ? error.message : String(error)})`,
      };
    }
    const declaredFiles = new Set<string>();
    const declaredFolders = new Set<string>();
    const preload = preloads.get(tier);
    const visited = reach.visited;
    for (const file of preload?.visited ?? []) visited.add(file);
    let always = reach.always ?? preload?.always;
    let reader: string | undefined;
    if ([...reach.visited].some(visited => loadsManifests.has(visited)))
      for (const m of manifests) declaredFiles.add(m);
    const declaration = declarationOf(readFileSync(abs, 'utf8'));
    if (tier === 'unit') {
      const why = readersOf(ws, abs, readCache);
      if (why.length > 0) reader = why[0];
    }
    if (declaration !== undefined) {
      const resolved = resolveDeclaration(ws, files, declaration);
      if (resolved.problems.length > 0) always ??= `its scope-deps declaration is wrong: ${resolved.problems[0]}`;
      if (resolved.all) always ??= 'declares scope-deps: all';
      for (const match of resolved.files) declaredFiles.add(match);
      for (const item of declaration.items) {
        const pkg = ws.byName(item);
        if (pkg !== undefined) declaredFolders.add(pkg.rel);
      }
    }
    return {
      ...base,
      visited,
      declaredFiles,
      declaredFolders,
      ...(always === undefined ? {} : { always }),
      ...(reader === undefined ? {} : { reader }),
    };
  });
}

/** Reads git and the repository and decides. Never throws: a failure is FULL. */
export async function decideAffected(
  root: string,
  baseRef: string,
  headRef: string,
): Promise<{ decision: AffectedDecision; total: number; tests: readonly TestFacts[] }> {
  let tests: readonly TestFacts[] = [];
  try {
    const sha = (ref: string): string => {
      const run = git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
      return run.ok ? run.out.trim() : '';
    };
    const head = sha(headRef);
    const tree = (ref: string): string => {
      const run = git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{tree}`]);
      return run.ok ? run.out.trim() : '';
    };
    if (head === '' || tree(head) === '' || tree(head) !== tree('HEAD'))
      throw new Error('head tree does not match the checkout; select and run the same tree');
    const status = git(root, ['status', '--porcelain', '--untracked-files=no']);
    if (!status.ok || status.out.trim() !== '') throw new Error('tracked changes prevent proving the checkout tree');
    const changed = changedFiles(root, sha(baseRef), head);
    const { loadWorkspace } = await import('../gen/lib/workspace.ts');
    tests = readTestFacts(loadWorkspace(root), root);
    const decision = selectAffected({
      changed: 'files' in changed ? changed.files : undefined,
      ...('error' in changed ? { changedError: changed.error } : {}),
      tests,
    });
    return { decision, total: tests.length, tests };
  } catch (error) {
    return {
      decision: full(`the selection could not be computed (${error instanceof Error ? error.message : String(error)})`),
      total: tests.length,
      tests,
    };
  }
}

/** The test files of one tier (or all) the change reaches, sorted. A FULL decision lists every test of the tier. */
export async function listAffected(
  root: string,
  baseRef: string,
  headRef: string,
  tier: Tier | 'all',
  decided?: Awaited<ReturnType<typeof decideAffected>>,
): Promise<{ files: string[]; decision: AffectedDecision; total: number }> {
  const { decision, total, tests } = decided ?? (await decideAffected(root, baseRef, headRef));
  const inTier = (t: Tier): boolean => tier === 'all' || t === tier;
  // When even the enumeration failed (`tests` is empty), the caller sees FULL and an empty list: it must run its own set.
  const files =
    decision.mode === 'scoped'
      ? decision.run.filter(item => inTier(item.tier)).map(item => item.file)
      : tests.filter(test => inTier(test.tier)).map(test => test.file);
  return { files: files.sort(), decision, total };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const option = (name: string, fallback: string): string => {
    const at = args.indexOf(name);
    return at >= 0 ? (args[at + 1] ?? fallback) : fallback;
  };
  const tier = option('--tier', 'all');
  if (tier !== 'all' && !(TIERS as readonly string[]).includes(tier)) {
    console.error(
      'usage: affected.ts (--list | --json | --summary | --write <dir>) [--tier unit|int|sit|scripts|all] --base <ref> [--head <ref>]',
    );
    process.exit(2);
  }
  const base = option('--base', '');
  if (base === '' || !['--list', '--json', '--summary', '--write'].some(flag => args.includes(flag))) {
    console.error(
      'usage: affected.ts (--list | --json | --summary | --write <dir>) [--tier unit|int|sit|scripts|all] --base <ref> [--head <ref>]',
    );
    process.exit(2);
  }
  const head = option('--head', 'HEAD');
  const decided = await decideAffected(process.cwd(), base, head);
  const result = await listAffected(process.cwd(), base, head, tier as Tier | 'all', decided);
  const out = option('--write', '');
  if (out !== '') {
    // One read of the repository for every tier (it is the slow part): `<out>/<tier>.list` per tier and `<out>/summary`.
    mkdirSync(out, { recursive: true });
    for (const each of TIERS) {
      const listed = await listAffected(process.cwd(), base, head, each, decided);
      writeFileSync(`${out}/${each}.list`, listed.files.map(file => `${file}\n`).join(''));
    }
    writeFileSync(`${out}/summary`, `${describeAffected(decided.decision, decided.total).join('\n')}\n`);
  } else if (args.includes('--json')) console.log(JSON.stringify(result.decision, null, 2));
  else if (args.includes('--summary'))
    for (const line of describeAffected(result.decision, result.total)) console.log(line);
  else for (const file of result.files) console.log(file);
  // A FULL decision with an empty list means the enumeration itself failed: a caller must not read it as "nothing to run".
  if (result.decision.mode === 'full' && result.files.length === 0) process.exit(3);
}
