#!/usr/bin/env bun
/**
 * THE PREFLIGHT: ONE command a lead runs before READY. It reads the diff and runs, with the REAL gates, what the full check would
 * judge for it, then prints `READY` or the exact gaps. Train 18 lost ~40 minutes to gaps the full check found one at a time.
 *
 *   ./scripts/ci/preflight.sh              on a test server: remote.sh <lane> <full sha> ./scripts/ci/preflight.sh
 *   bun scripts/ci/preflight.ts --plan     only print what it would run, from the diff (no tests)
 *
 * WHAT IT JUDGES, from `base...HEAD` (FY_PREFLIGHT_BASE, default origin/rebuild/5.0-after):
 *   - the 5.0 checks (`scripts/validate/rebuild-checks.sh`, the a-rebuild-checks hook: route-security.json, manifests, guarantees, ports...)
 *     whenever a package, a gen or validate script changed;
 *   - the INTEGRATION ledger for each changed `adapters/` file: the int groups that own the integration tests of its package or that
 *     name it run (`scripts/ci/test.sh int <group>`), then `coverage-ledger.sh int` judges THOSE FILES by the real rule (100% in ONE group);
 *   - the UNIT ledger for each changed `lib/` file, the same way (`test.sh unit <group>`, `coverage-ledger.sh unit`);
 *   - when anything under `packages/app/src/ui/` changed (the kit every scene imports): EVERY `*.visual.test.ts` runs, through the int groups that own them (a lazy
 *     import in the kit's barrel once broke the scenes of four plugins: Bun drops the set-up behind `export *`);
 *   - when a manifest (a `manifest.ts` under packages) changed: the scripts/gen tests and the unit groups of packages/app and the usage plugin.
 * It copies no rule: the checks, the group runner and the ledger are the CI scripts (the ledger takes FY_LEDGER_ONLY to name the files).
 * NOT judged here: Static's tsc/knip (run `quick.sh --static`), the strict guarantee proof from test results, the whole-repo ledgers,
 * SIT, the browser tier. A changed or deleted TEST runs its owner group (a red one is a gap) but the ledger of its package's source files is not judged for it (a note says so).
 *
 * Which groups: a file reaches 100% in ONE group, so the groups run are the owners (config/test-groups.json, the CI owner rule) of every
 * test of that tier that lives in the file's package or imports it by name. A file only a test in another package reaches is the one gap
 * this heuristic can miss, and the report names the groups it ran so the author can add the group.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { type TestGroup, type Tier, ownersOf } from './test-group-owners.ts';

export type Kind = 'adapter' | 'lib';

export interface Pick {
  readonly file: string;
  readonly tier: Tier;
  /** Why each group was chosen: group -> the tests that put it there. */
  readonly groups: ReadonlyMap<string, readonly string[]>;
}

export interface Plan {
  readonly checks: boolean;
  /** Any non-doc file changed or deleted: the test-tiers gate (groups, seconds, segment budget, browser-test cap, slow files) is judged. */
  readonly tiers: boolean;
  readonly manifests: readonly string[];
  readonly picks: readonly Pick[];
  readonly extraUnit: ReadonlyMap<string, readonly string[]>;
  /** int group -> the visual tests it owns, when the app kit changed. */
  readonly visualGroups: ReadonlyMap<string, readonly string[]>;
  /** tier -> group -> the changed or deleted tests it owns: that group runs, so a red changed test is a gap. */
  readonly testGroups: ReadonlyMap<Tier, ReadonlyMap<string, readonly string[]>>;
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

export const plan = (
  changed: readonly string[],
  deleted: readonly string[],
  finder: Finder,
  groups: { unit: TestGroup[]; int: TestGroup[] },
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
  const checks = touched.some(f =>
    /^(packages\/|scripts\/(gen|validate)\/|docs\/rebuild\/|release\.json$|package\.json$)/u.test(f),
  );
  const isDoc = (f: string): boolean => f.startsWith('docs/') || f.endsWith('.md');
  // The tiers gate scans EVERY file under packages/ and scripts/ (a README there is read for a probe-port helper or a real-time escape), so only docs/ and a
  // root *.md are exempt from it; any other change runs it (a minute, static).
  const tiers = touched.some(f => !(f.startsWith('docs/') || /^[^/]+\.md$/u.test(f)));
  // Files the gate judges COMPLETELY (a table or budget it checks end to end): not "not judged". test-groups.json (the ledger's one-group rule),
  // test-quarantine.json and ci.yaml (action pins, job ceilings) have other gates the gate does not run, so they stay named.
  const tiersRead = (f: string): boolean =>
    tiers &&
    /^config\/(test-seconds\.tsv|ci-budget\.json|browser-tests\.tsv|slow-files\.txt|full-tests\.txt)$/u.test(f);
  const pickedFiles = new Set(picks.map(pick => pick.file));
  const testGroups = new Map<Tier, Map<string, string[]>>();
  const addGroup = (tier: Tier, owner: string, why: string): void => {
    const forTier = testGroups.get(tier) ?? new Map<string, string[]>();
    forTier.set(owner, [...(forTier.get(owner) ?? []), why]);
    testGroups.set(tier, forTier);
  };
  // PACKAGE FILES the ledger rule does not name (a deleted source, contract/, features/, app pages, test helpers and fixtures): the package's own groups
  // run, so a test left importing a deleted file, or a helper that broke its tests, is red here; no ledger is judged for them.
  for (const file of touched) {
    if (!file.startsWith('packages/') || isDoc(file) || pickedFiles.has(file) || testTier(file) !== undefined) continue;
    if (!/\.(?:ts|tsx|mts|cts|css|json)$/u.test(file) || /\.test\.tsx?$/u.test(file)) continue;
    const root = packageRoot(file);
    if (root === undefined) continue;
    for (const tier of ['unit', 'int'] as const) {
      const probe = `${root}/tests/${tier === 'int' ? 'integration' : 'unit'}/x.test.ts`;
      const owner = ownersOf(tier, probe, tier === 'int' ? groups.int : groups.unit)[0];
      if (owner !== undefined) addGroup(tier, owner, `${deleted.includes(file) ? 'deleted' : 'changed'} ${file}`);
    }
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
    checks,
    tiers,
    manifests,
    picks,
    extraUnit,
    visualGroups,
    testGroups,
    notes,
    scriptTests: [...new Set(scriptTests)].sort(),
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
    `5.0 checks (rebuild-checks.sh): ${p.checks ? 'yes' : 'no (nothing it reads changed)'}`,
    `test tiers gate (scripts/validate/test-tiers.sh): ${p.tiers ? 'yes' : 'no (docs only, or nothing changed)'}`,
  ];
  for (const pick of p.picks)
    lines.push(`${pick.tier} ledger: ${pick.file} <- groups ${[...pick.groups.keys()].join(', ') || '(none)'}`);
  if (p.visualGroups.size > 0)
    lines.push(
      `app kit changed: every visual test, ${String([...p.visualGroups.values()].flat().length)} file(s), int groups ${[...p.visualGroups.keys()].join(', ')}`,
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

const tail = (text: string, n = 12): string => text.trim().split('\n').slice(-n).join('\n');

/** What a failed group's log says went wrong: the failing tests and errors first (the end of a log is a coverage table), then its last lines. */
const trouble = (text: string): string => {
  const lines = text.split('\n');
  const found = lines
    .filter(line => /^\(fail\)|^error:|❌|exit [1-9]\d*,|timed out|DID NOT EXIT|GROUP TIMEOUT|Killed/u.test(line))
    .slice(0, 12);
  return [...found, '   ...', ...lines.filter(line => line.trim() !== '').slice(-4)].join('\n');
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
  "Not judged here: Static's tsc/knip (quick.sh --static), the strict guarantee proof from test results, the whole-repo ledgers, SIT, the browser tier. The caps and budgets are whole-tree sums: judged here on THIS tree, so run it again on the train tip after a late join. The 30 s file gate reads THIS machine's times, and GitHub is slower: a file near 20 s here can still be red there.";

const main = async (): Promise<number> => {
  const base = process.env.FY_PREFLIGHT_BASE ?? 'origin/rebuild/5.0-after';
  // The base is read fresh every time: a test server's shared clone keeps an OLD origin/rebuild/5.0-after, and a diff from it is the whole train
  // (hundreds of files, every group). A named FY_PREFLIGHT_BASE is the caller's own and is used as given.
  if (process.env.FY_PREFLIGHT_BASE === undefined) {
    const fetched = sh(['git', 'fetch', '--quiet', 'origin', 'rebuild/5.0-after']);
    if (!fetched.ok)
      console.error(`⚠️  could not fetch rebuild/5.0-after; using the local ${base}: ${tail(fetched.text, 2)}`);
  } else if (!sh(['git', 'rev-parse', '--verify', '--quiet', `${base}^{commit}`]).ok)
    sh(['git', 'fetch', '--quiet', 'origin']);
  const diff = readDiff(base);
  if (!diff.ok) {
    console.error(`❌ NOT READY: ${diff.error}`);
    return 1;
  }
  const { mergeBase, changed, deleted } = diff;
  const groups = JSON.parse(readFileSync('config/test-groups.json', 'utf8')) as { unit: TestGroup[]; int: TestGroup[] };
  const p = plan(changed, deleted, gitFinder(), groups);
  console.log(
    `🛫 preflight: ${String(changed.length)} changed and ${String(deleted.length)} deleted file(s) since ${mergeBase.slice(0, 10)}\n${render(p)}`,
  );
  if (process.argv.includes('--plan')) return 0;

  mkdirSync('coverage/preflight', { recursive: true });
  mkdirSync('coverage/scripts/preflight', { recursive: true });
  mkdirSync('coverage/scripts/preflight-gen', { recursive: true });
  const startedAt = Date.now() - 1000;
  const gaps = [...p.gaps];
  if (p.checks) {
    console.log('▶️  5.0 checks');
    const r = sh(['./scripts/validate/rebuild-checks.sh'], {}, 'coverage/preflight/checks.log');
    if (!r.ok)
      gaps.push(
        `5.0 checks failed (scripts/validate/rebuild-checks.sh; route-security, manifests, guarantees...):\n${tail(r.text, 20)}`,
      );
  }
  if (p.tiers) {
    console.log('▶️  test tiers gate');
    // Through the pre-commit hook GitHub runs (a-test-tiers), which has ONLY the validator runtime on its PATH: a tool the devshell has and the hook does not
    // (curl, diff, node, tar...) is red there and would be green when the script is run bare. The hook config is generated by the devshell.
    const r = sh(
      ['pre-commit', 'run', 'a-test-tiers', '--all-files'],
      { SKIP: '' },
      'coverage/preflight/test-tiers.log',
    );
    if (!r.ok)
      gaps.push(
        `test tiers gate failed (scripts/validate/test-tiers.sh: tiers, test-groups, test-seconds, segment budget, browser-test cap, slow files):\n${tail(r.text, 20)}`,
      );
  }
  if (p.manifests.length > 0) {
    console.log('▶️  scripts/gen tests (a manifest changed)');
    const r = sh(
      ['bun', 'test', 'scripts/gen', '--reporter=junit', '--reporter-outfile=coverage/scripts/preflight-gen/junit.xml'],
      {},
      'coverage/preflight/gen-tests.log',
    );
    if (!r.ok) gaps.push(`scripts/gen tests failed (a manifest changed):\n${tail(r.text)}`);
  }
  if (p.scriptTests.length > 0) {
    console.log(`▶️  repository tooling tests: ${p.scriptTests.join(', ')}`);
    const r = sh(
      ['bun', 'test', ...p.scriptTests, '--reporter=junit', '--reporter-outfile=coverage/scripts/preflight/junit.xml'],
      {},
      'coverage/preflight/scripts-tests.log',
    );
    if (!r.ok) gaps.push(`repository tooling tests failed:\n${trouble(r.text)}`);
  }
  const raw = process.env.FY_PREFLIGHT_PARALLEL ?? '3';
  const asked = /^\d+$/u.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
  const width = Number.isInteger(asked) && asked >= 1 ? asked : 3;
  if (width !== asked)
    console.error(
      `⚠️  FY_PREFLIGHT_PARALLEL=${process.env.FY_PREFLIGHT_PARALLEL ?? ''} is not a count of at least 1; running ${String(width)} groups at once`,
    );
  const ran = new Map<Tier, string[]>();
  for (const tier of ['int', 'unit'] as const) {
    const names = groupsOf(p, tier);
    const failed: string[] = [];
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
            code = await Bun.spawn(['./scripts/ci/test.sh', tier, g], { stdout: fd, stderr: fd }).exited;
          } finally {
            closeSync(fd);
          }
          finished.add(g);
          if (code !== 0) failed.push(g);
          console.log(`${code === 0 ? '✅' : '❌'} ${tier} group ${g} (${log})`);
        }
      }),
    );
    // A group counts as run only when it ran to its end: none that never started can pass for green.
    for (const g of names.filter(name => !finished.has(name))) gaps.push(`${tier} group ${g} never ran`);
    for (const g of failed)
      gaps.push(
        `${tier} group ${g} FAILED (see coverage/preflight/${tier}-${g}.log):\n${trouble(readFileSync(`coverage/preflight/${tier}-${g}.log`, 'utf8'))}`,
      );
    ran.set(
      tier,
      names.filter(g => finished.has(g) && !failed.includes(g)),
    );
    const files = p.picks.filter(pick => pick.tier === tier).map(pick => pick.file);
    if (files.length === 0) continue;
    const lcovs = (ran.get(tier) ?? []).map(g => `coverage/${tier}/groups/${g}/lcov.info`).filter(existsSync);
    if (lcovs.length === 0) {
      gaps.push(`${tier} ledger: no coverage report to judge ${files.join(', ')}`);
      continue;
    }
    const only = `coverage/preflight/${tier}-only.txt`;
    writeFileSync(only, `${files.join('\n')}\n`);
    const r = sh(['./scripts/ci/coverage-ledger.sh', tier, ...lcovs], { FY_LEDGER_ONLY: only });
    if (!r.ok)
      gaps.push(
        `${tier} ledger (groups run: ${(ran.get(tier) ?? []).join(', ')}):\n${tail(r.text, 20)}\n   fix: test the missed lines in the group that owns the file; if only a test in another package reaches it, the group choice here missed it: add that test to the file's own package, or judge the file with the full check`,
      );
    else console.log(tail(r.text, 1));
  }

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
    if (!r.ok) gaps.push(`slow-files gate (scripts/ci/slow-files.ts junit) failed:\n${tail(r.text, 20)}`);
  }

  if (gaps.length === 0) {
    const judged = `${p.checks ? '5.0 checks, ' : ''}${p.tiers ? 'test tiers gate, ' : ''}${String(p.picks.length)} ledger file(s), ${String(groupsOf(p, 'int').length + groupsOf(p, 'unit').length)} group(s)`;
    const open = [...p.notes, ...p.unjudged.map(file => `${file} is not judged by anything here`)];
    // Plain READY only when nothing in the diff went unjudged: a note, a changed test or an unjudged file is named in the LAST lines.
    console.log(
      open.length === 0
        ? `\n✅ READY: every gate this diff touches passed (${judged}). ${NOT_JUDGED}`
        : `\n✅ READY for what it judges (${judged}). ⚠️  NOT everything in this diff is judged:\n${open.map(line => `   - ${line}`).join('\n')}\n${NOT_JUDGED}`,
    );
    return 0;
  }
  console.log(`\n❌ NOT READY: ${String(gaps.length)} gap(s)`);
  gaps.forEach((gap, i) => console.log(`\n${String(i + 1)}. ${gap}`));
  return 1;
};

if (import.meta.main) process.exit(await main());
