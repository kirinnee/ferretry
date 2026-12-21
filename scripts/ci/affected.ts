/**
 * THE AFFECTED SELECTION: which test files a change can reach, at FILE level, for every tier.
 *
 * The Quick scope (`scope.ts`) selects whole plugin packages and only for the unit tier; this selects the test files whose
 * own import closure contains a changed file, for unit, integration, SIT and the repository's script tests. It is for the
 * server node proof (`scripts/ci/node-proof.sh`): a node runs the tests its change can reach and no others. GitHub's Quick
 * and the root runs keep the full set until the result cache (the plan's PR 5-8) can vouch for what they skip.
 *
 * A WRONG SELECTION SKIPS TESTS SILENTLY, so every doubt RUNS the test and every path this module cannot place makes the
 * whole tier run (FULL):
 *
 *   1. No base or head, no merge-base, an empty diff, a path that is not a plain repository path: FULL.
 *   2. A changed path is one of four kinds, and a path of NO kind is FULL (the allowlist is the only list):
 *        - a file under `packages/` (not a `package.json`, a `ports-pending` record: those are FULL, as in `scope.ts`);
 *        - a file under `scripts/`: it reaches the tests that import it AND every script test (they spawn and read them);
 *        - an INERT path (`docs/`, markdown, `migration/`, `Casks/`, `.github/`, `config/test-groups.json`, ...): it
 *          reaches only the tests that import or declare it, and the script tests that read the tree;
 *        - nothing else. `bun.lock`, `bunfig.*`, `Taskfile.yaml`, `tsconfig*`, `nix/`, the root manifests: FULL.
 *   3. A test runs when ONE of these holds:
 *        - its own import closure (`perf-scope.ts`'s `reachOf`: every static, re-exported and literal dynamic import,
 *          followed through every file, a template with a relative prefix landing under it) holds a changed file, or the
 *          test file itself changed;
 *        - it carries a checked `// scope-deps:` declaration (or declares one above a computed `import()`) that names a
 *          changed file, a changed folder or a changed package;
 *        - it has a DOUBT it cannot resolve: a computed `import()` with no declaration, an import that resolves to no file,
 *          a file that does not parse, a wrong or `all` declaration. A doubt always runs (but not on an inert-only change);
 *        - UNIT tier only: it reads the source tree by path with no declaration (`scope-readers.ts`, Quick's rule, helpers
 *          included). A test that loads plugin manifests by a computed `import()` marked `// scope-deps: manifests` reaches
 *          every manifest file;
 *        - it is a script test (`scripts/**`): the repository's own tools read the whole tree, and they are 3.7% of the suite.
 *   4. A manifest (`manifest.ts`, anything under `manifest/`) is an input of the generated registries, which are not in
 *      git: a changed manifest counts as a change of every `generated/` file a test reaches.
 *
 * DECLARED GAPS (the same two Quick has, accepted because the root still runs the full set until the cache lands, and the
 * nightly full run compares the verdicts): an integration or SIT test that READS the source tree by path or SPAWNS a process
 * that loads code the test never imports reaches inputs the import graph cannot see. The unit tier closes the first with
 * `scope-readers.ts`; applying that rule to integration marks 90% of its seconds as readers (every fixture path is
 * anchored on `import.meta.dir`), which would select the whole tier, so it is NOT applied there.
 *
 * `selectAffected` is pure; the git and file-system reads are below it, and every failure there ends in FULL.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  /** Every repo-relative file it imports, transitively (itself included). */
  readonly visited: ReadonlySet<string>;
  /** Repo-relative files a checked `scope-deps` declaration (or the manifests marker) names. */
  readonly declaredFiles: ReadonlySet<string>;
  /** Repo-relative folders of the packages a declaration names (`@ferretry/x`): any file under one is a reach. */
  readonly declaredFolders: ReadonlySet<string>;
  /** Why it always runs, when it does (a doubt). */
  readonly always?: string;
  /** Unit tier only: why it may read the source tree with no declaration. */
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

/** Paths outside `packages/` and `scripts/` that reach a test only through an import or a declaration (rule 2). */
const INERT: readonly RegExp[] = [
  /^docs\//,
  /^[^/]+\.md$/,
  /^migration\//,
  /^Casks\//,
  /^\.github\//,
  /^Changelog(\.old)?\.md$/,
  /^VERSION$/,
  /^LICENSE[^/]*$/,
  /^config\/(test-groups\.json|perf-seconds\.tsv)$/,
  /^composition\.tsv$/,
];
export const isInertPath = (path: string): boolean => INERT.some(pattern => pattern.test(path));

const isManifest = (path: string): boolean => /^packages\/[^/]+\/[^/]+\/(manifest\.ts|manifest\/)/.test(path);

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
  let manifestChanged = false;
  let inertOnly = true;
  for (const path of input.changed) {
    if (!cleanPath(path)) return full(`the changed path ${JSON.stringify(path)} is not a plain repository path`);
    if (path.split('/').some(segment => segment === 'ports-pending' || segment.startsWith('ports-pending.')))
      return full(`${path} is a ports-pending record, which the cross-plugin validation reads`);
    if (path.startsWith('packages/')) {
      if (path.split('/').at(-1) === 'package.json')
        return full(`${path} changes a package's dependency declaration, which every test can reach`);
      if (isManifest(path)) manifestChanged = true;
      inertOnly = false;
    } else if (path.startsWith('scripts/')) inertOnly = false;
    else if (!isInertPath(path))
      return full(`${path} is outside the packages and is not known to be inert for the tests`);
    touched.add(path);
    folders.push(path);
  }
  if (manifestChanged)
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
        : test.always !== undefined && !inertOnly
          ? `always runs: ${test.always}`
          : reached !== undefined
            ? `it imports the changed ${reached}`
            : declared !== undefined
              ? `it declares scope-deps on the changed ${declared}`
              : test.reader !== undefined && !inertOnly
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
  return tests.map(file => {
    const tier = tierOf(file) as Tier;
    const abs = join(root, file);
    const base = { file, tier, declaredFiles: new Set<string>(), declaredFolders: new Set<string>() };
    if (tier === 'scripts') return { ...base, visited: new Set([file]) };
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
    let always = reach.always;
    let reader: string | undefined;
    if ([...reach.visited].some(visited => loadsManifests.has(visited)))
      for (const m of manifests) declaredFiles.add(m);
    const declaration = declarationOf(readFileSync(abs, 'utf8'));
    if (declaration === undefined) {
      if (tier === 'unit') {
        const why = readersOf(ws, abs, readCache);
        if (why.length > 0) reader = why[0];
      }
    } else {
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
      visited: reach.visited,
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
    const changed = changedFiles(root, sha(baseRef), sha(headRef));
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
