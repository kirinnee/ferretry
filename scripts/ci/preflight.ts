#!/usr/bin/env bun
/**
 * THE PREFLIGHT: ONE command a lead runs before READY. It reads the diff and runs, with the REAL gates, what the full check would
 * judge for it, then prints `READY` or the exact gaps. Train 18 lost ~40 minutes to gaps the full check found one at a time.
 *
 *   ./scripts/ci/preflight.sh              on a test server: remote.sh <lane> <full sha> ./scripts/ci/preflight.sh
 *   bun scripts/ci/preflight.ts --plan     only print what it would run, from the diff (no tests)
 *
 * WHAT IT JUDGES. ALWAYS, whatever the diff (a docs-only one too: doc-paths and no-fy-render read docs):
 *   - THE GATES CI's Static job runs, all but tsc and the builds: each hook of `scripts/ci/gate-hooks.ts quick`, through the same `parallel.sh` and `gate-hook.sh` CI uses,
 *     4 at once (the 5.0 checks, the test tiers, biome, no-sync-io, no-unbounded, the contract registry...), then `scripts/ci/counter-gates.sh`
 *     (CI's Counter Gates job: the blocking-call ledger and the counter tests), and Static's `format` (treefmt) and `guards` (config/static-tests.txt) parts. Each red hook is its own gap: its id, the script it runs, the
 *     end of its log. An empty or unreadable hook list, or a hook that left no result, is a gap too. It copies no list: a hook added to the
 *     config runs here as soon as CI runs it, and one that is neither run nor left out with a reason in `gate-hooks.ts` turns both red.
 * And from `base...HEAD` (FY_PREFLIGHT_BASE, default origin/rebuild/5.0-after):
 *   - the INTEGRATION ledger for each changed `adapters/` file: the int groups that own the integration tests of its package or that
 *     name it run (`scripts/ci/test.sh int <group>`), then `coverage-ledger.sh int` judges THOSE FILES by the real rule (100% in ONE group);
 *   - the UNIT ledger for each changed `lib/` file, the same way (`test.sh unit <group>`, `coverage-ledger.sh unit`);
 *   - for EVERY changed or deleted file of a package that is not a document or a test (a `lib/` file, a contract, a helper, a fixture, a manifest): ALL the groups, int AND unit, that own a test of that package
 *     (a package can sit in several groups; one probe path found one, and a `lib/` file ran no int group: train D head 54444fad94 was READY with `ferret-auth.test.ts` red 6 of 6).
 *     `--plan` prints them as `package groups: ...`.
 *   - ALWAYS the repository-wide unit tests of `config/repo-wide-unit-tests.txt` (unit tests that read every file of the repository, 26 s together): a change anywhere can turn one red;
 *     `repo-wide-unit.test.ts` keeps the list true.
 *   - when anything under `packages/app/src/ui/` changed (the kit every scene imports): EVERY `*.visual.test.ts` runs, through the int groups that own them (a lazy
 *     import in the kit's barrel once broke the scenes of four plugins: Bun drops the set-up behind `export *`);
 *   - when a manifest (a `manifest.ts` under packages) changed: the scripts/gen tests and the unit groups of packages/app and the usage plugin.
 * The static branch, the int tier and the unit tier run BESIDE one another (FY_PREFLIGHT_SIDE_BY_SIDE=0 runs them one after the other); a red test group is then run once more, alone, after every branch has ended (rerun-alone.ts), and BOTH results are printed; gaps are listed static, int, unit either way.
 * It copies no rule: the gates, the group runner and the ledger are the CI scripts (the ledger takes FY_LEDGER_ONLY to name the files).
 * NOT judged here: tsc and both knip runs (the READY job runs them beside this), Static's `build` part, the commit-message and push
 * hooks (each has its own moment; the list with the reasons is LEFT_OUT in `gate-hooks.ts`), the Folder Checks (one-folder, composition
 * guard, size-churn: a tolerated report, never blocking), the strict guarantee proof from test results, the whole-repo ledgers, SIT, the browser tier. A changed or deleted TEST runs its owner group (a red one is a gap) but the ledger of its package's source files is not judged for it (a note says so).
 *
 * FY_PREFLIGHT_KEEP=<folder> (read once at the start, then removed from the environment): the WHOLE log of every red group, hook and part is copied
 * there the moment it is red (a group when it ends; the hooks when their pool ends) as int-<group>.log, gate-<hook>.log, ... and its junit.xml;
 * the gap names that file, and the last line says how many logs were kept.
 *
 * Which groups: a file reaches 100% in ONE group, so the groups run are the owners (config/test-groups.json, the CI owner rule) of every
 * test of that tier that lives in the file's package or imports it by name. A file only a test in another package reaches is the one gap
 * this heuristic can miss, and the report names the groups it ran so the author can add the group.
 */
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { readHooks, scriptOf } from './gate-hooks.ts';
import { rerunAlone } from './rerun-alone.ts';
import { readList as readRepoWide } from './repo-wide-unit.ts';
import { type TestGroup, type Tier, ownersOf } from './test-group-owners.ts';

export type Kind = 'adapter' | 'lib';

export interface Pick {
  readonly file: string;
  readonly tier: Tier;
  /** Why each group was chosen: group -> the tests that put it there. */
  readonly groups: ReadonlyMap<string, readonly string[]>;
}

export interface Plan {
  readonly manifests: readonly string[];
  readonly picks: readonly Pick[];
  readonly extraUnit: ReadonlyMap<string, readonly string[]>;
  /** int group -> the visual tests it owns, when the app kit changed. */
  readonly visualGroups: ReadonlyMap<string, readonly string[]>;
  /** tier -> group -> the changed or deleted tests it owns: that group runs, so a red changed test is a gap. */
  readonly testGroups: ReadonlyMap<Tier, ReadonlyMap<string, readonly string[]>>;
  /** package root -> the changed or deleted files that put ALL its groups in the plan, and the groups per tier (`--plan` prints them). */
  readonly packages: ReadonlyMap<
    string,
    { readonly files: readonly string[]; readonly int: readonly string[]; readonly unit: readonly string[] }
  >;
  /** The unit tests that read EVERY file of the repository (config/repo-wide-unit-tests.txt): they run on every diff. */
  readonly repoWide: readonly string[];
  /** What this diff touches that the preflight does not judge, said out loud. */
  readonly notes: readonly string[];
  /** Changed repository-tooling tests (and the tests beside a changed script): run directly, a red one is a gap. */
  readonly scriptTests: readonly string[];
  /** Changed files nothing here runs or judges (config, workflows, scripts without a test): named at the end, never hidden behind READY. */
  readonly unjudged: readonly string[];
  readonly gaps: readonly string[];
}

/** `packages/core/<id>`, `packages/plugins/<id>` or `packages/<x>`: the package a file belongs to. */
export const packageRoot = (file: string): string | undefined =>
  /^(packages\/(?:core|plugins)\/[^/]+|packages\/[^/]+)\//u.exec(file)?.[1];

/** The tier a test file belongs to, by its folder; undefined for any other file. */
export const testTier = (file: string): Tier | undefined => {
  if (!file.startsWith('packages/') || !/\.test\.tsx?$/u.test(file)) return undefined;
  if (/\/tests\/unit\//u.test(file)) return 'unit';
  if (/\/tests\/integration\//u.test(file)) return 'int';
  return undefined;
};

const isTest = (file: string): boolean => /\/tests\//u.test(file) || /\.test\.tsx?$/u.test(file);
const isSource = (file: string): boolean => /\.(?:ts|tsx|mts|cts)$/u.test(file) && !file.endsWith('.d.ts');

/** The ledger kind of a changed file: an `adapters/` file is the integration ledger's, a `lib/` file the unit ledger's. */
export const kindOf = (file: string): Kind | undefined => {
  if (!file.startsWith('packages/') || isTest(file) || !isSource(file)) return undefined;
  if (/\/adapters\//u.test(file)) return 'adapter';
  if (/\/lib\//u.test(file)) return 'lib';
  return undefined;
};

/** The kit's own sources: a change here can break any scene that imports it. */
export const isKit = (file: string): boolean => file.startsWith('packages/app/src/ui/');

export const isManifest = (file: string): boolean => /^packages\/.*\/manifest\.ts$/u.test(file);

/** Tests of one tier that name a file: `byName` finds them by how an import spells the file (`<folder>/<name>`; `<folder>` for an index). */
export interface Finder {
  /** Whether a tracked file exists (a script's own `<name>.test.ts`). */
  readonly exists: (file: string) => boolean;
  /** Every `*.visual.test.ts` in the repository. */
  readonly visual: () => readonly string[];
  readonly inPackage: (root: string, tier: Tier) => readonly string[];
  readonly byName: (file: string, tier: Tier) => readonly string[];
}

export const pickGroups = (file: string, tier: Tier, finder: Finder, groups: readonly TestGroup[]): Pick => {
  const root = packageRoot(file);
  const base = file.replace(/^.*\//u, '').replace(/\.[^.]+$/u, '');
  const tests = new Map<string, string>();
  if (root !== undefined) for (const t of finder.inPackage(root, tier)) tests.set(t, 'same package');
  for (const t of finder.byName(file, tier)) if (!tests.has(t)) tests.set(t, `names ${base}`);
  const picked = new Map<string, string[]>();
  // The runner takes the FIRST owner (test-group-owners.ts, `owners[0] === group`), so a test belongs to exactly that group.
  for (const [test, why] of tests) {
    const owner = ownersOf(tier, test, groups)[0];
    if (owner !== undefined) picked.set(owner, [...(picked.get(owner) ?? []), `${test} (${why})`]);
  }
  return { file, tier, groups: picked };
};

/**
 * EVERY group of one tier that owns a test of the package at `root`. A package's tests can sit in several groups (config/test-groups.json splits
 * `packages/core/ferrets` over four int groups and two unit groups), and the runner gives a test to ONE group, so a probe path
 * (`<root>/tests/integration/x.test.ts`) finds one of them and misses the rest. The tests themselves are asked, each one's own owner.
 */
export const packageGroups = (root: string, tier: Tier, finder: Finder, groups: readonly TestGroup[]): string[] => {
  const owners = new Set<string>();
  for (const test of finder.inPackage(root, tier)) {
    const owner = ownersOf(tier, test, groups)[0];
    if (owner !== undefined) owners.add(owner);
  }
  return [...owners].sort();
};

export const plan = (
  changed: readonly string[],
  deleted: readonly string[],
  finder: Finder,
  groups: { unit: TestGroup[]; int: TestGroup[] },
  repoWide: readonly string[] = [],
): Plan => {
  const picks: Pick[] = [];
  const gaps: string[] = [];
  for (const file of [...changed].sort()) {
    const kind = kindOf(file);
    if (kind === undefined) continue;
    const tier: Tier = kind === 'adapter' ? 'int' : 'unit';
    const pick = pickGroups(file, tier, finder, tier === 'int' ? groups.int : groups.unit);
    if (pick.groups.size === 0)
      gaps.push(
        `${file}: no ${tier} test in its package or naming it, so no group can reach it (the ${tier} ledger needs one)`,
      );
    picks.push(pick);
  }
  // A deleted file still decides what the full check runs: a deleted manifest, kit file or package file moves the checks, the kit and the manifests.
  const touched = [...changed, ...deleted];
  const manifests = touched.filter(isManifest);
  const extraUnit = new Map<string, readonly string[]>();
  if (manifests.length > 0)
    for (const probe of ['packages/app/tests/unit/x.test.ts', 'packages/plugins/usage/tests/unit/x.test.ts'])
      for (const owner of ownersOf('unit', probe, groups.unit).slice(0, 1))
        extraUnit.set(owner, [...(extraUnit.get(owner) ?? []), `manifest changed (${probe.split('/tests/')[0]})`]);
  const visualGroups = new Map<string, string[]>();
  if (touched.some(isKit))
    for (const test of finder.visual()) {
      const owner = ownersOf('int', test, groups.int)[0];
      if (owner !== undefined) visualGroups.set(owner, [...(visualGroups.get(owner) ?? []), test]);
    }
  const isDoc = (f: string): boolean => f.startsWith('docs/') || f.endsWith('.md');
  // Files the test-tiers gate (always run now) judges COMPLETELY (a table or budget it checks end to end): not "not judged". test-groups.json (the
  // ledger's one-group rule) and test-quarantine.json are read by it but judged by other things, so they stay named.
  const tiersRead = (f: string): boolean =>
    /^config\/(repo-wide-unit-tests\.txt|test-seconds\.tsv|ci-budget\.json|ci-real-times\.tsv|browser-tests\.tsv|slow-files\.txt|full-tests\.txt)$/u.test(
      f,
    );
  const testGroups = new Map<Tier, Map<string, string[]>>();
  const addGroup = (tier: Tier, owner: string, why: string): void => {
    const forTier = testGroups.get(tier) ?? new Map<string, string[]>();
    forTier.set(owner, [...(forTier.get(owner) ?? []), why]);
    testGroups.set(tier, forTier);
  };
  // EVERY FILE OF A PACKAGE (a source file of any folder, a deleted one, a helper, a fixture, a manifest) runs ALL the groups of that package, in BOTH tiers
  // (train D head 54444fad94 was READY with `ferret-auth.test.ts` red 6 of 6: its changed `lib/` file ran no int group, and a probe path found one of the
  // package's four). Each group that owns a test of the package runs, so a change that breaks any of them is red here. Other packages' tests that merely
  // name a file are the ledgers' (`pickGroups`). No ledger is judged for these files. A document and a test file are not: a test runs its own group, below.
  // The package's groups are asked once per package (a train changes hundreds of files).
  const packageOf = new Map<string, { int: string[]; unit: string[] }>();
  const packages = new Map<string, { files: string[]; int: string[]; unit: string[] }>();
  for (const file of touched) {
    if (!file.startsWith('packages/') || isDoc(file) || testTier(file) !== undefined || /\.test\.tsx?$/u.test(file))
      continue;
    const root = packageRoot(file);
    if (root === undefined) continue;
    let own = packageOf.get(root);
    if (own === undefined) {
      own = {
        int: packageGroups(root, 'int', finder, groups.int),
        unit: packageGroups(root, 'unit', finder, groups.unit),
      };
      packageOf.set(root, own);
    }
    const why = `${deleted.includes(file) ? 'deleted' : 'changed'} ${file}`;
    for (const owner of own.int) addGroup('int', owner, why);
    for (const owner of own.unit) addGroup('unit', owner, why);
    packages.set(root, { files: [...(packages.get(root)?.files ?? []), file], ...own });
  }
  // REPOSITORY TOOLING: a changed scripts test runs, and so does the test beside a changed script. Anything else outside packages/ and the docs is named.
  const scriptTests: string[] = [];
  const unjudged: string[] = [];
  for (const file of changed) {
    if (file.startsWith('packages/') || isDoc(file) || tiersRead(file)) continue;
    const sibling = file.replace(/\.[^./]+$/u, '.test.ts');
    if (file.startsWith('scripts/') && /\.test\.tsx?$/u.test(file)) scriptTests.push(file);
    else if (file.startsWith('scripts/') && finder.exists(sibling)) scriptTests.push(sibling);
    else unjudged.push(file);
  }
  for (const file of deleted)
    if (!file.startsWith('packages/') && !isDoc(file) && !tiersRead(file)) unjudged.push(`${file} (deleted)`);
  // A changed test runs in its owner group (a red changed test fails there); a deleted one runs its group too (the rest of it must still pass).
  // What those tests covered is the ledger of the package's lib/adapters files: not judged here, and it says so.
  const notes: string[] = [];
  for (const file of touched.filter(f => testTier(f) !== undefined)) {
    const tier = testTier(file) as Tier;
    const owner = ownersOf(tier, file, tier === 'int' ? groups.int : groups.unit)[0];
    if (owner === undefined) {
      gaps.push(
        `${file}: no ${tier} test group owns this path (config/test-groups.json), so the full check would not run it either`,
      );
      continue;
    }
    addGroup(tier, owner, file);
    const root = packageRoot(file);
    notes.push(
      `${deleted.includes(file) ? 'deleted' : 'changed'} test ${file}: its group ${owner} runs, but the ${tier} ledger of ${root ?? 'its package'}'s source files is not judged for a test change`,
    );
  }
  return {
    manifests,
    picks,
    extraUnit,
    visualGroups,
    testGroups,
    packages,
    repoWide,
    notes,
    // The test that keeps the list true runs with them (0.3 s): a NEW sweep nobody listed is red here, not only in the full check (daven, PR 4678).
    scriptTests: [
      ...new Set([...scriptTests, ...(repoWide.length > 0 ? ['scripts/ci/repo-wide-unit.test.ts'] : [])]),
    ].sort(),
    unjudged: [...new Set(unjudged)].sort(),
    gaps,
  };
};

/** Every group of one tier the plan runs, in one list. */
export const groupsOf = (p: Plan, tier: Tier): string[] => {
  const out = new Set<string>();
  for (const pick of p.picks) if (pick.tier === tier) for (const g of pick.groups.keys()) out.add(g);
  if (tier === 'int') for (const g of p.visualGroups.keys()) out.add(g);
  for (const g of p.testGroups.get(tier)?.keys() ?? []) out.add(g);
  if (tier === 'unit') for (const g of p.extraUnit.keys()) out.add(g);
  return [...out].sort();
};

export const render = (p: Plan): string => {
  const lines = [
    'static gates: every hook of scripts/ci/gate-hooks.ts quick (always, whatever the diff), then scripts/ci/counter-gates.sh',
  ];
  for (const pick of p.picks)
    lines.push(`${pick.tier} ledger: ${pick.file} <- groups ${[...pick.groups.keys()].join(', ') || '(none)'}`);
  if (p.visualGroups.size > 0)
    lines.push(
      `app kit changed: every visual test, ${String([...p.visualGroups.values()].flat().length)} file(s), int groups ${[...p.visualGroups.keys()].join(', ')}`,
    );
  for (const [root, own] of p.packages)
    if (own.int.length + own.unit.length > 0)
      lines.push(
        `package groups: ${root}: int ${own.int.join(', ') || '(none)'}; unit ${own.unit.join(', ') || '(none)'}, because ${String(own.files.length)} file(s) of it changed or were deleted (${own.files.slice(0, 3).join(', ')}${own.files.length > 3 ? ', ...' : ''})`,
      );
  if (p.repoWide.length > 0)
    lines.push(
      `repository-wide unit tests (every diff runs them): ${String(p.repoWide.length)} file(s) of config/repo-wide-unit-tests.txt`,
    );
  for (const note of p.notes) lines.push(`note: ${note}`);
  if (p.scriptTests.length > 0) lines.push(`repository tooling tests: ${p.scriptTests.join(', ')}`);
  if (p.unjudged.length > 0) lines.push(`NOT JUDGED (nothing here runs them): ${p.unjudged.join(', ')}`);
  if (p.manifests.length > 0)
    lines.push(
      `manifest changed (${p.manifests.join(', ')}): scripts/gen tests + unit groups ${[...p.extraUnit.keys()].join(', ')}`,
    );
  return lines.join('\n');
};

// ---------------------------------------------------------------- the runner (the only part that touches git and processes)

/** One command run. `out` is stdout ALONE (the data); `text` is stdout then stderr (what a person reads). Never read an error as data: check `ok`. */
export interface Ran {
  readonly ok: boolean;
  readonly code: number;
  readonly out: string;
  readonly err: string;
  readonly text: string;
}

const sh = (args: readonly string[], env: Record<string, string> = {}, log?: string): Ran => {
  const run = Bun.spawnSync([...args], { env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' });
  const out = run.stdout.toString();
  const err = run.stderr.toString();
  const text = `${out}${err}`;
  if (log !== undefined) writeFileSync(log, text);
  return { ok: run.exitCode === 0, code: run.exitCode ?? 1, out, err, text };
};

/** `sh` without blocking the event loop: the static branch runs BESIDE the groups, and a blocked loop would stop the group queue. */
const shA = async (args: readonly string[], env: Record<string, string> = {}, log?: string): Promise<Ran> => {
  const proc = Bun.spawn([...args], { env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const text = `${out}${err}`;
  if (log !== undefined) writeFileSync(log, text);
  return { ok: code === 0, code, out, err, text };
};

export type Diff =
  | { readonly ok: true; readonly mergeBase: string; readonly changed: string[]; readonly deleted: string[] }
  | { readonly ok: false; readonly error: string };

/** What `base...HEAD` changed and deleted. Every git failure is an error here, never a file name. */
export const readDiff = (base: string, run: (args: readonly string[]) => Ran = args => sh(args)): Diff => {
  const mergeBase = run(['git', 'merge-base', base, 'HEAD']);
  if (!mergeBase.ok || mergeBase.out.trim() === '')
    return {
      ok: false,
      error: `no merge-base of ${base} and HEAD here; fetch the base (git fetch origin rebuild/5.0-after)`,
    };
  const point = mergeBase.out.trim();
  const names = (filter: string): { ok: true; files: string[] } | { ok: false } => {
    const diff = run(['git', 'diff', '--name-only', '--no-renames', `--diff-filter=${filter}`, `${point}...HEAD`]);
    return diff.ok ? { ok: true, files: diff.out.split('\n').filter(Boolean) } : { ok: false };
  };
  const changed = names('d');
  const deleted = names('D');
  if (!changed.ok || !deleted.ok) return { ok: false, error: `git diff ${point}...HEAD failed` };
  return { ok: true, mergeBase: point, changed: changed.files, deleted: deleted.files };
};

/**
 * Copies one red log whole into the keep folder under its own name and returns where it went. The folder is made here; when it cannot be
 * made or the copy fails, ONE line says so and nothing else changes (the verdict and the exit code are never touched by keeping).
 */
export const keepRed = (
  dir: string,
  log: string,
  as: string,
  say: (line: string) => void = line => console.error(line),
): string | undefined => {
  try {
    mkdirSync(dir, { recursive: true });
    const to = join(dir, as);
    copyFileSync(log, to);
    return to;
  } catch (cause) {
    say(`⚠️  could not keep ${log} in ${dir}: ${cause instanceof Error ? cause.message : String(cause)}`);
    return undefined;
  }
};

/** The keeper of one run: with no folder it keeps nothing and writes nothing; with one, each red log is copied whole and counted. */
export const makeKeeper = (
  dir: string | undefined,
  say: (line: string) => void = line => console.error(line),
): { readonly keep: (log: string, as: string) => string | undefined; readonly count: () => number } => {
  let kept = 0;
  return {
    keep: (log, as) => {
      if (dir === undefined) return undefined;
      const to = keepRed(dir, log, as, say);
      // Only logs are counted ("KEPT n full log(s)"); a red group's junit.xml beside its log is not a log.
      if (to !== undefined && !as.endsWith('.junit.xml')) kept += 1;
      return to;
    },
    count: () => kept,
  };
};

/**
 * The environment a child is started with. Bun hands a child started WITHOUT `env` the environment the process began with, so a variable
 * deleted from `process.env` (FY_PREFLIGHT_KEEP) would still reach it: every spawn passes this.
 */
export const childEnv = (): Record<string, string | undefined> => ({ ...process.env });

/** A group's gap: "see <local file>" as before, or "full log: <kept copy>" when one was kept. */
export const logWords = (local: string, kept: string | undefined): string =>
  kept === undefined ? `see ${local}` : `full log: ${kept}`;

/** A hook's or part's gap: "log <local file>" as before, or "full log: <kept copy>" when one was kept. */
export const logIs = (local: string, kept: string | undefined): string =>
  kept === undefined ? `log ${local}` : `full log: ${kept}`;

const tail = (text: string, n = 12): string => text.trim().split('\n').slice(-n).join('\n');

/** What a failed group's log says went wrong: the failing tests and errors first (the end of a log is a coverage table), then its last lines. */
const trouble = (text: string): string => {
  const lines = text.split('\n');
  const found = lines
    .filter(line => /^\(fail\)|^error:|❌|exit [1-9]\d*,|timed out|DID NOT EXIT|GROUP TIMEOUT|Killed/u.test(line))
    .slice(0, 12);
  return [...found, '   ...', ...lines.filter(line => line.trim() !== '').slice(-4)].join('\n');
};

/** One hook's result as `parallel.sh` records it (`<hook>.tsv`: part, exit, seconds). */
export interface HookResult {
  readonly exit: string;
  readonly seconds: string;
}

/**
 * The gaps of the static gates: each red hook its own gap (the id, the script it runs, the end of its log), and every hook that was
 * asked for and left no result, or a result that is not an exit code, a gap too. An empty hook list is a gap: nothing was judged.
 * Pure: the caller reads the results and the logs.
 */
export const gateGaps = (
  hooks: readonly string[],
  result: (hook: string) => HookResult | undefined,
  script: (hook: string) => string,
  logEnd: (hook: string) => string,
  keptAt: (hook: string) => string | undefined = () => undefined,
): string[] => {
  if (hooks.length === 0)
    return ['static gates: the hook list is empty, so no gate was judged (scripts/ci/gate-hooks.ts quick)'];
  const gaps: string[] = [];
  for (const hook of hooks) {
    const got = result(hook);
    if (got === undefined)
      gaps.push(`static gate ${hook}: left no result (it never finished); its script: ${script(hook)}`);
    else if (got.exit !== '0')
      gaps.push(
        `static gate ${hook} FAILED (exit ${got.exit}, ${got.seconds} s); script: ${script(hook)}; ${logIs(`coverage/preflight/gates/${hook}.log`, keptAt(hook))}:\n${logEnd(hook)}`,
      );
  }
  return gaps;
};

/**
 * EVERY GATE CI's Static job runs, the same way: `gate-hooks.ts quick` names the hooks, `parallel.sh` runs `gate-hook.sh` over them (at most
 * FY_CI_GATE_PARALLEL at once, 4 by default), each with the validator PATH its hook config gives it. Then CI's Counter Gates job.
 */
type Keep = (log: string, as: string) => string | undefined;

const runGates = async (keep: Keep): Promise<{ gaps: string[]; hooks: number; seconds: number }> => {
  const started = Date.now();
  const listed = await shA(['bun', 'scripts/ci/gate-hooks.ts', 'quick']);
  const hooks = listed.out.split('\n').filter(Boolean);
  if (!listed.ok || hooks.length === 0)
    return {
      gaps: [
        `static gates: the hook list could not be read (bun scripts/ci/gate-hooks.ts quick, exit ${String(listed.code)}):\n${tail(listed.text, 12)}`,
      ],
      hooks: 0,
      seconds: 0,
    };
  const dir = 'coverage/preflight/gates';
  const width = /^[1-9]\d*$/u.test(process.env.FY_CI_GATE_PARALLEL ?? '')
    ? (process.env.FY_CI_GATE_PARALLEL as string)
    : '4';
  // SKIP is cleared so no hook is skipped by the caller's environment; parallel.sh writes <hook>.log and <hook>.tsv for each hook.
  const ran = await shA(
    ['./scripts/ci/parallel.sh', dir, width, './scripts/ci/gate-hook.sh', '--', ...hooks],
    { SKIP: '' },
    'coverage/preflight/gates.log',
  );
  const scripts = new Map(readHooks().map(hook => [hook.id, scriptOf(hook.entry)] as const));
  // Every red hook is kept the moment the pool is over (before anything else runs), whole.
  const keptHooks = new Map<string, string>();
  for (const hook of hooks) {
    const file = `${dir}/${hook}.tsv`;
    const exit = existsSync(file) ? (readFileSync(file, 'utf8').trim().split('\t')[1] ?? '') : '';
    if (exit === '0' || !existsSync(`${dir}/${hook}.log`)) continue;
    const to = keep(`${dir}/${hook}.log`, `gate-${hook}.log`);
    if (to !== undefined) keptHooks.set(hook, to);
  }
  const gaps = gateGaps(
    hooks,
    hook => {
      const file = `${dir}/${hook}.tsv`;
      if (!existsSync(file)) return undefined;
      const [, exit = '', seconds = '?'] = readFileSync(file, 'utf8').trim().split('\t');
      return exit === '' ? undefined : { exit, seconds };
    },
    hook => scripts.get(hook) ?? '(not in the hook config)',
    hook => {
      try {
        return tail(readFileSync(`${dir}/${hook}.log`, 'utf8'), 14);
      } catch {
        return '(no log)';
      }
    },
    hook => keptHooks.get(hook),
  );
  // Static's own parts beside the pool, as CI runs them: treefmt on a copy of the tree (about 12 s) and the whole-tree checkers of
  // config/static-tests.txt (about 25 s). SKIP is cleared here too: `SKIP=treefmt` would be a green format part that looked at nothing.
  for (const part of ['format', 'guards']) {
    const log = `${dir}/part-${part}.log`;
    const r = await shA(['./scripts/ci/quick-part.sh', part], { SKIP: '' }, log);
    if (!r.ok) {
      const to = keep(log, `gate-part-${part}.log`);
      gaps.push(
        `static part ${part} FAILED (scripts/ci/quick-part.sh ${part}); ${logIs(log, to)}:\n${trouble(r.text)}`,
      );
    }
  }
  // A run that failed with every hook green is still a failure: parallel.sh itself broke (no limit, no command): say so.
  if (!ran.ok && gaps.length === 0)
    gaps.push(`static gates: parallel.sh failed with no red hook:\n${tail(ran.text, 12)}`);
  return { gaps, hooks: hooks.length, seconds: Math.round((Date.now() - started) / 1000) };
};

const gitFinder = (): Finder => {
  const spec = (tier: Tier): string =>
    tier === 'int' ? 'packages/**/tests/integration/**' : 'packages/**/tests/unit/**';
  const list = (args: readonly string[]): string[] => {
    const run = sh(['git', ...args]);
    // `git grep -l` exits 1, with nothing on either stream, when nothing matches: that is an empty answer. Every other failure (128 and the rest) is one.
    if (!run.ok && !(args[0] === 'grep' && run.code === 1 && run.out === '' && run.err === ''))
      throw new Error(`git ${args[0] ?? ''} failed: ${tail(run.text, 2)}`);
    return run.out.split('\n').filter(f => /\.test\.tsx?$/u.test(f));
  };
  return {
    exists: file => sh(['git', 'ls-files', '--error-unmatch', file]).ok,
    visual: () => list(['ls-files', '*.visual.test.ts', '*.visual.test.tsx']),
    inPackage: (root, tier) => list(['ls-files', `${root}/tests/${tier === 'int' ? 'integration' : 'unit'}`]),
    byName: (file, tier) => {
      const parts = file.replace(/\.[^.]+$/u, '').split('/');
      const name = parts.pop() ?? '';
      const folder = parts.pop() ?? '';
      // An import spells a file `<folder>/<name>`, and an index as its folder alone: a bare base name (`service`, `wire`, `index`) matches half the repo.
      const needles = name === 'index' ? [`/${folder}'`, `/${folder}"`, `/${folder}/index`] : [`/${folder}/${name}`];
      return list(['grep', '-l', '-F', ...needles.flatMap(n => ['-e', n]), '--', spec(tier)]);
    },
  };
};

const NOT_JUDGED =
  "Not judged here: tsc and both knip runs (the READY job runs them beside this), Static's build part (scripts/ci/build-checks.sh), the commit-message and push hooks (the list, with a reason each: LEFT_OUT in scripts/ci/gate-hooks.ts), the Folder Checks (one-folder, composition guard, size-churn: a tolerated report, never blocking), the strict guarantee proof from test results, the whole-repo ledgers, SIT, the browser tier. The caps and budgets are whole-tree sums: judged here on THIS tree, so run it again on the train tip after a late join. The 30 s file gate reads THIS machine's times, and GitHub is slower: a file near 20 s here can still be red there.";

/**
 * The preflight's static pool, int tier and unit tier run beside one another, except when FY_PREFLIGHT_SIDE_BY_SIDE is exactly `0` (one after the
 * other). A red group is then run once more alone (scripts/ci/rerun-alone.ts), so a false red under load is judged as the old way would have.
 */
export const sideBySide = (env: Readonly<Record<string, string | undefined>>): boolean =>
  env.FY_PREFLIGHT_SIDE_BY_SIDE !== '0';

/** The two files the preflight and the READY check (ready.ts) use to agree on "alone", in the check's own log folder (FY_READY_QUIET_DIR). */
export const QUIET_WAITS = 'preflight-waits';
export const QUIET = 'quiet';

/**
 * Before a red group is run again ALONE: under the READY check, say so and wait until it has ended every other part (it writes QUIET); with no
 * check around (no FY_READY_QUIET_DIR) there is nothing to wait for. A check that never wrote QUIET within 30 minutes is said, and the run goes on.
 */
export const waitUntilAlone = async (
  env: Readonly<Record<string, string | undefined>>,
  pollMs = 500,
  limitMs = 30 * 60_000,
): Promise<string | undefined> => {
  const dir = env.FY_READY_QUIET_DIR;
  if (dir === undefined || dir === '') return undefined;
  writeFileSync(join(dir, QUIET_WAITS), '');
  const until = Date.now() + limitMs;
  while (!existsSync(join(dir, QUIET))) {
    if (Date.now() > until) return 'NOT alone: the other parts of the READY check had not ended after the limit';
    await Bun.sleep(pollMs);
  }
  return undefined;
};

/** The one line that says which, printed at the start of the preflight and again in the READY check's load line. */
export const groupsWords = (env: Readonly<Record<string, string | undefined>>): string =>
  sideBySide(env)
    ? 'groups: side by side (a red group is run once more alone; FY_PREFLIGHT_SIDE_BY_SIDE=0 runs them one after the other)'
    : 'groups: one after the other (FY_PREFLIGHT_SIDE_BY_SIDE=0)';

const main = async (): Promise<number> => {
  console.log(groupsWords(process.env));
  // Read ONCE and removed, so no test or child process ever sees it.
  const keepDir = process.env.FY_PREFLIGHT_KEEP?.trim() === '' ? undefined : process.env.FY_PREFLIGHT_KEEP;
  delete process.env.FY_PREFLIGHT_KEEP;
  const keeper = makeKeeper(keepDir);
  const keep: Keep = keeper.keep;
  const keepJunit = (tier: Tier, group: string): void => {
    const junit = `coverage/${tier}/groups/${group}/junit.xml`;
    if (keepDir !== undefined && existsSync(junit)) keep(junit, `${tier}-${group}.junit.xml`);
  };
  const keptLine = (): void => {
    if (keeper.count() > 0) console.log(`KEPT ${String(keeper.count())} full log(s) of red groups in ${keepDir ?? ''}`);
  };
  const base = process.env.FY_PREFLIGHT_BASE ?? 'origin/rebuild/5.0-after';
  // The base is read fresh every time: a test server's shared clone keeps an OLD origin/rebuild/5.0-after, and a diff from it is the whole train
  // (hundreds of files, every group). A named FY_PREFLIGHT_BASE is the caller's own and is used as given.
  if (process.env.FY_PREFLIGHT_BASE === undefined) {
    const fetched = sh(['git', 'fetch', '--quiet', 'origin', 'rebuild/5.0-after']);
    if (!fetched.ok)
      console.error(`⚠️  could not fetch rebuild/5.0-after; using the local ${base}: ${tail(fetched.text, 2)}`);
  } else {
    // Two hooks (a-unit-budgets, a-no-closed-harness) compare with origin/rebuild/5.0-after whatever the base is, so it is refreshed here too.
    sh(['git', 'fetch', '--quiet', 'origin', 'rebuild/5.0-after']);
    if (!sh(['git', 'rev-parse', '--verify', '--quiet', `${base}^{commit}`]).ok)
      sh(['git', 'fetch', '--quiet', 'origin']);
  }
  const diff = readDiff(base);
  if (!diff.ok) {
    console.error(`❌ NOT READY: ${diff.error}`);
    return 1;
  }
  const { mergeBase, changed, deleted } = diff;
  const groups = JSON.parse(readFileSync('config/test-groups.json', 'utf8')) as { unit: TestGroup[]; int: TestGroup[] };
  const repoWide = readRepoWide();
  const p = plan(changed, deleted, gitFinder(), groups, repoWide);
  console.log(
    `🛫 preflight: ${String(changed.length)} changed and ${String(deleted.length)} deleted file(s) since ${mergeBase.slice(0, 10)}\n${render(p)}`,
  );
  if (process.argv.includes('--plan')) return 0;

  mkdirSync('coverage/preflight', { recursive: true });
  mkdirSync('coverage/scripts/preflight', { recursive: true });
  mkdirSync('coverage/scripts/preflight-gen', { recursive: true });
  const startedAt = Date.now() - 1000;
  const gaps = [...p.gaps];
  // Always, whatever the diff: the gates read the whole tree (docs included), and a hook that needs no change to judge is a second or two.
  // THE STATIC BRANCH and the TWO TIERS are independent: each judges its own files and writes its own logs and coverage folders. They run beside
  // one another (the READY check's longest part was int, THEN unit, THEN the static pool); FY_PREFLIGHT_SIDE_BY_SIDE=0 runs them one after the other, as before.
  // A test with a 5 s limit turned a green change red once under that load (t23s, 2026-12-23): a red group is therefore run again alone, below.
  const staticBranch = async (): Promise<{ gaps: string[]; hooks: number }> => {
    const gaps: string[] = [];
    console.log('▶️  static gates (every hook of gate-hooks.ts quick, as CI runs them)');
    const gates = await runGates(keep);
    gaps.push(...gates.gaps);
    console.log(
      `${gates.gaps.length === 0 ? '✅' : '❌'} static gates: ${String(gates.hooks)} hook(s) in ${String(gates.seconds)} s`,
    );
    console.log('▶️  counter gates (scripts/ci/counter-gates.sh)');
    const counterStarted = Date.now();
    const counters = await shA(['./scripts/ci/counter-gates.sh'], {}, 'coverage/preflight/counter-gates.log');
    if (!counters.ok) {
      const to = keep('coverage/preflight/counter-gates.log', 'counter-gates.log');
      gaps.push(
        `counter gates failed (scripts/ci/counter-gates.sh: the blocking-call ledger and the counter tests)${to === undefined ? '' : ` (full log: ${to})`}:\n${trouble(counters.text)}`,
      );
    }
    console.log(
      `${counters.ok ? '✅' : '❌'} counter gates in ${String(Math.round((Date.now() - counterStarted) / 1000))} s`,
    );
    if (p.manifests.length > 0) {
      console.log('▶️  scripts/gen tests (a manifest changed)');
      const r = await shA(
        [
          'bun',
          'test',
          'scripts/gen',
          '--reporter=junit',
          '--reporter-outfile=coverage/scripts/preflight-gen/junit.xml',
        ],
        {},
        'coverage/preflight/gen-tests.log',
      );
      if (!r.ok) {
        const to = keep('coverage/preflight/gen-tests.log', 'gen-tests.log');
        gaps.push(
          `scripts/gen tests failed (a manifest changed)${to === undefined ? '' : ` (full log: ${to})`}:\n${tail(r.text)}`,
        );
      }
    }
    if (p.repoWide.length > 0) {
      const started = Date.now();
      console.log(
        `▶️  repository-wide unit tests: ${String(p.repoWide.length)} file(s) (config/repo-wide-unit-tests.txt)`,
      );
      const r = await shA(
        ['bun', 'test', '--config=bunfig.unit.toml', ...p.repoWide.map(file => `./${file}`)],
        {},
        'coverage/preflight/repo-wide-unit.log',
      );
      if (!r.ok) {
        const to = keep('coverage/preflight/repo-wide-unit.log', 'repo-wide-unit.log');
        gaps.push(
          `repository-wide unit tests failed (they read every file, so ANY changed file can be the cause)${to === undefined ? '' : ` (full log: ${to})`}:\n${trouble(r.text)}`,
        );
      }
      console.log(
        `${r.ok ? '✅' : '❌'} repository-wide unit tests in ${String(Math.round((Date.now() - started) / 1000))} s`,
      );
    }
    if (p.scriptTests.length > 0) {
      console.log(`▶️  repository tooling tests: ${p.scriptTests.join(', ')}`);
      const r = await shA(
        [
          'bun',
          'test',
          ...p.scriptTests,
          '--reporter=junit',
          '--reporter-outfile=coverage/scripts/preflight/junit.xml',
        ],
        {},
        'coverage/preflight/scripts-tests.log',
      );
      if (!r.ok) {
        const to = keep('coverage/preflight/scripts-tests.log', 'scripts-tests.log');
        if (keepDir !== undefined && existsSync('coverage/scripts/preflight/junit.xml'))
          keep('coverage/scripts/preflight/junit.xml', 'scripts-tests.junit.xml');
        gaps.push(
          `repository tooling tests failed${to === undefined ? '' : ` (full log: ${to})`}:\n${trouble(r.text)}`,
        );
      }
    }
    return { gaps, hooks: gates.hooks };
  };
  const raw = process.env.FY_PREFLIGHT_PARALLEL ?? '3';
  const asked = /^\d+$/u.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
  const width = Number.isInteger(asked) && asked >= 1 ? asked : 3;
  if (width !== asked)
    console.error(
      `⚠️  FY_PREFLIGHT_PARALLEL=${process.env.FY_PREFLIGHT_PARALLEL ?? ''} is not a count of at least 1; running ${String(width)} groups at once`,
    );
  // RED FILES ARE RUN AGAIN ALONE: the three branches count themselves off when their own work has ended, and a red group is run again only
  // then, so nothing else of this run is on the machine. One after the other, each branch is alone anyway (nothing to wait for).
  let branchesLeft = 3;
  let allEnded!: () => void;
  const quiet = new Promise<void>(resolve => (allEnded = resolve));
  const ended = (): void => {
    branchesLeft -= 1;
    if (branchesLeft === 0) allEnded();
  };
  /** Every red group of the run (`<tier>:<group>`), so that a run with more than a few red groups is red at once, not load. */
  const redGroups: string[] = [];
  /** What load alone made red: `green alone, red beside others: ...`, printed again at the end of the run. */
  const greenAlone: string[] = [];
  const tierBranch = async (tier: Tier): Promise<string[]> => {
    const gaps: string[] = [];
    const ran = new Map<Tier, string[]>();
    const names = groupsOf(p, tier);
    const failed: string[] = [];
    const keptGroups = new Map<string, string>();
    const finished = new Set<string>();
    const queue = [...names];
    console.log(`▶️  ${tier} groups: ${names.join(', ') || '(none)'}`);
    await Promise.all(
      Array.from({ length: Math.max(1, Math.min(width, names.length)) }, async () => {
        for (let g = queue.shift(); g !== undefined; g = queue.shift()) {
          const log = `coverage/preflight/${tier}-${g}.log`;
          // ONE descriptor for both streams: two files opened on the same path each write from offset 0 and overwrite one another.
          const fd = openSync(log, 'w');
          let code: number;
          try {
            code = await Bun.spawn(['./scripts/ci/test.sh', tier, g], { env: childEnv(), stdout: fd, stderr: fd })
              .exited;
          } finally {
            closeSync(fd);
          }
          finished.add(g);
          if (code !== 0) {
            failed.push(g);
            redGroups.push(`${tier}:${g}`);
            // At once: a run that is killed later still keeps what it had.
            const to = keep(log, `${tier}-${g}.log`);
            if (to !== undefined) keptGroups.set(`${tier}:${g}`, to);
            keepJunit(tier, g);
          }
          console.log(`${code === 0 ? '✅' : '❌'} ${tier} group ${g} (${log})`);
        }
      }),
    );
    ended();
    if (failed.length > 0 && !sequential) await quiet;
    if (failed.length > 0) {
      const notAlone = await waitUntilAlone(process.env);
      if (notAlone !== undefined) console.log(`⚠️  ${notAlone}`);
    }
    // A red group is run once more, alone, with the same bunfig and flags; BOTH results are printed (rules and refusals: rerun-alone.ts).
    const again = new Map<string, string>();
    for (const g of [...failed]) {
      const out = rerunAlone(
        { tier, group: g, consoleLog: `coverage/preflight/${tier}-${g}.log`, env: childEnv() },
        redGroups.length,
      );
      console.log(
        `${out.verdict.kind === 'green-alone' ? '🔁' : '❌'} ${tier} group ${g}, run again alone:\n   ${out.verdict.words}`,
      );
      if (out.verdict.kind === 'green-alone') {
        failed.splice(failed.indexOf(g), 1);
        greenAlone.push(`${tier} group ${g}: ${out.verdict.words.replace(/\n\s*/gu, ' ')}`);
      } else again.set(g, out.verdict.words);
    }
    // A group counts as run only when it ran to its end: none that never started can pass for green.
    for (const g of names.filter(name => !finished.has(name))) gaps.push(`${tier} group ${g} never ran`);
    for (const g of failed)
      gaps.push(
        `${tier} group ${g} FAILED (${logWords(`coverage/preflight/${tier}-${g}.log`, keptGroups.get(`${tier}:${g}`))}):\n${trouble(readFileSync(`coverage/preflight/${tier}-${g}.log`, 'utf8'))}${again.has(g) ? `\n   run again alone: ${again.get(g) ?? ''}` : ''}`,
      );
    ran.set(
      tier,
      names.filter(g => finished.has(g) && !failed.includes(g)),
    );
    const files = p.picks.filter(pick => pick.tier === tier).map(pick => pick.file);
    if (files.length === 0) return gaps;
    const lcovs = (ran.get(tier) ?? []).map(g => `coverage/${tier}/groups/${g}/lcov.info`).filter(existsSync);
    if (lcovs.length === 0) {
      gaps.push(`${tier} ledger: no coverage report to judge ${files.join(', ')}`);
      return gaps;
    }
    const only = `coverage/preflight/${tier}-only.txt`;
    writeFileSync(only, `${files.join('\n')}\n`);
    const r = await shA(['./scripts/ci/coverage-ledger.sh', tier, ...lcovs], { FY_LEDGER_ONLY: only });
    if (!r.ok)
      gaps.push(
        `${tier} ledger (groups run: ${(ran.get(tier) ?? []).join(', ')}):\n${tail(r.text, 20)}\n   fix: test the missed lines in the group that owns the file; if only a test in another package reaches it, the group choice here missed it: add that test to the file's own package, or judge the file with the full check`,
      );
    else console.log(tail(r.text, 1));
    return gaps;
  };

  const sequential = !sideBySide(process.env);
  let staticOut: { gaps: string[]; hooks: number };
  let intGaps: string[];
  let unitGaps: string[];
  if (sequential) {
    staticOut = await staticBranch();
    intGaps = await tierBranch('int');
    unitGaps = await tierBranch('unit');
  } else
    [staticOut, intGaps, unitGaps] = await Promise.all([
      staticBranch().finally(ended),
      tierBranch('int'),
      tierBranch('unit'),
    ]);
  gaps.push(...staticOut.gaps, ...intGaps, ...unitGaps);
  const gates = staticOut;

  // THE 30-SECOND FILE GATE on this run's own reports (quick.sh and integration.sh run it the same way): test-tiers.sh only checks the committed table, so
  // a file the table never measured, or a stale row, is caught here on the groups that just ran.
  const reports = ['coverage/unit', 'coverage/int', 'coverage/scripts']
    .filter(existsSync)
    .flatMap(dir => [...new Bun.Glob('**/junit.xml').scanSync({ cwd: dir, absolute: false })].map(f => `${dir}/${f}`))
    .filter(f => statSync(f).mtimeMs >= startedAt)
    .sort();
  if (reports.length === 0 && groupsOf(p, 'unit').length + p.scriptTests.length > 0)
    gaps.push(
      'slow-files gate: tests ran but left no junit report under coverage/unit or coverage/scripts, so the 30 s gate judged nothing',
    );
  if (reports.length > 0) {
    console.log(`▶️  slow files (30 s gate) over ${String(reports.length)} report(s) of this run`);
    const r = sh(['bun', 'scripts/ci/slow-files.ts', 'junit', ...reports], {}, 'coverage/preflight/slow-files.log');
    if (!r.ok) {
      const to = keep('coverage/preflight/slow-files.log', 'slow-files.log');
      gaps.push(
        `slow-files gate (scripts/ci/slow-files.ts junit) failed${to === undefined ? '' : ` (full log: ${to})`}:\n${tail(r.text, 20)}`,
      );
    } else if (r.text.trim() !== '') console.log(tail(r.text, 8)); // a green gate still says its warnings (a stale row, a file only its second run alone cleared), as quick.sh does
  }

  if (gaps.length === 0) {
    const judged = `${String(gates.hooks)} static gate(s), counter gates, ${String(p.picks.length)} ledger file(s), ${String(groupsOf(p, 'int').length + groupsOf(p, 'unit').length)} group(s)`;
    const open = [...p.notes, ...p.unjudged.map(file => `${file} is not judged by anything here`)];
    // Plain READY only when nothing in the diff went unjudged: a note, a changed test or an unjudged file is named in the LAST lines.
    console.log(
      open.length === 0
        ? `\n✅ READY: every gate this diff touches passed (${judged}). ${NOT_JUDGED}`
        : `\n✅ READY for what it judges (${judged}). ⚠️  NOT everything in this diff is judged:\n${open.map(line => `   - ${line}`).join('\n')}\n${NOT_JUDGED}`,
    );
    if (greenAlone.length > 0)
      console.log(
        `⚠️  ${String(greenAlone.length)} group(s) were red beside others and GREEN alone (load, not the change):\n${greenAlone.map(line => `   - ${line}`).join('\n')}`,
      );
    return 0;
  }
  console.log(`\n❌ NOT READY: ${String(gaps.length)} gap(s)`);
  gaps.forEach((gap, i) => console.log(`\n${String(i + 1)}. ${gap}`));
  keptLine();
  return 1;
};

if (import.meta.main) process.exit(await main());
