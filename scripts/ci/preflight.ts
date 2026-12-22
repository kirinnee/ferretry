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
 * NOT judged here: Static's tsc/knip (run `quick.sh --static`), the whole-repo ledgers, SIT, the browser tier.
 *
 * Which groups: a file reaches 100% in ONE group, so the groups run are the owners (config/test-groups.json, the CI owner rule) of every
 * test of that tier that lives in the file's package or imports it by name. A file only a test in another package reaches is the one gap
 * this heuristic can miss, and the report names the groups it ran so the author can add the group.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  readonly manifests: readonly string[];
  readonly picks: readonly Pick[];
  readonly extraUnit: ReadonlyMap<string, readonly string[]>;
  /** int group -> the visual tests it owns, when the app kit changed. */
  readonly visualGroups: ReadonlyMap<string, readonly string[]>;
  readonly gaps: readonly string[];
}

/** `packages/core/<id>`, `packages/plugins/<id>` or `packages/<x>`: the package a file belongs to. */
export const packageRoot = (file: string): string | undefined =>
  /^(packages\/(?:core|plugins)\/[^/]+|packages\/[^/]+)\//u.exec(file)?.[1];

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
  const manifests = changed.filter(isManifest);
  const extraUnit = new Map<string, readonly string[]>();
  if (manifests.length > 0)
    for (const probe of ['packages/app/tests/unit/x.test.ts', 'packages/plugins/usage/tests/unit/x.test.ts'])
      for (const owner of ownersOf('unit', probe, groups.unit).slice(0, 1))
        extraUnit.set(owner, [...(extraUnit.get(owner) ?? []), `manifest changed (${probe.split('/tests/')[0]})`]);
  const visualGroups = new Map<string, string[]>();
  if (changed.some(isKit))
    for (const test of finder.visual()) {
      const owner = ownersOf('int', test, groups.int)[0];
      if (owner !== undefined) visualGroups.set(owner, [...(visualGroups.get(owner) ?? []), test]);
    }
  const checks = changed.some(f =>
    /^(packages\/|scripts\/(gen|validate)\/|docs\/rebuild\/|release\.json$|package\.json$)/u.test(f),
  );
  return { checks, manifests, picks, extraUnit, visualGroups, gaps };
};

/** Every group of one tier the plan runs, in one list. */
export const groupsOf = (p: Plan, tier: Tier): string[] => {
  const out = new Set<string>();
  for (const pick of p.picks) if (pick.tier === tier) for (const g of pick.groups.keys()) out.add(g);
  if (tier === 'int') for (const g of p.visualGroups.keys()) out.add(g);
  if (tier === 'unit') for (const g of p.extraUnit.keys()) out.add(g);
  return [...out].sort();
};

export const render = (p: Plan): string => {
  const lines = [`5.0 checks (rebuild-checks.sh): ${p.checks ? 'yes' : 'no (nothing it reads changed)'}`];
  for (const pick of p.picks)
    lines.push(`${pick.tier} ledger: ${pick.file} <- groups ${[...pick.groups.keys()].join(', ') || '(none)'}`);
  if (p.visualGroups.size > 0)
    lines.push(
      `app kit changed: every visual test, ${String([...p.visualGroups.values()].flat().length)} file(s), int groups ${[...p.visualGroups.keys()].join(', ')}`,
    );
  if (p.manifests.length > 0)
    lines.push(
      `manifest changed (${p.manifests.join(', ')}): scripts/gen tests + unit groups ${[...p.extraUnit.keys()].join(', ')}`,
    );
  return lines.join('\n');
};

// ---------------------------------------------------------------- the runner (the only part that touches git and processes)

const sh = (args: readonly string[], env: Record<string, string> = {}, log?: string) => {
  const run = Bun.spawnSync([...args], { env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' });
  const text = `${run.stdout.toString()}${run.stderr.toString()}`;
  if (log !== undefined) writeFileSync(log, text);
  return { ok: run.exitCode === 0, text };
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
  const list = (args: readonly string[]): string[] =>
    sh(['git', ...args])
      .text.split('\n')
      .filter(f => /\.test\.tsx?$/u.test(f));
  return {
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
  const mergeBase = sh(['git', 'merge-base', base, 'HEAD']).text.trim();
  if (mergeBase === '') {
    console.error(
      `❌ NOT READY: no merge-base of ${base} and HEAD here; fetch the base (git fetch origin rebuild/5.0-after)`,
    );
    return 1;
  }
  const changed = sh(['git', 'diff', '--name-only', '--no-renames', '--diff-filter=d', `${mergeBase}...HEAD`])
    .text.split('\n')
    .filter(Boolean);
  const groups = JSON.parse(readFileSync('config/test-groups.json', 'utf8')) as { unit: TestGroup[]; int: TestGroup[] };
  const p = plan(changed, gitFinder(), groups);
  console.log(`🛫 preflight: ${String(changed.length)} changed file(s) since ${mergeBase.slice(0, 10)}\n${render(p)}`);
  if (process.argv.includes('--plan')) return 0;

  mkdirSync('coverage/preflight', { recursive: true });
  const gaps = [...p.gaps];
  if (p.checks) {
    console.log('▶️  5.0 checks');
    const r = sh(['./scripts/validate/rebuild-checks.sh'], {}, 'coverage/preflight/checks.log');
    if (!r.ok)
      gaps.push(
        `5.0 checks failed (scripts/validate/rebuild-checks.sh; route-security, manifests, guarantees...):\n${tail(r.text, 20)}`,
      );
  }
  if (p.manifests.length > 0) {
    console.log('▶️  scripts/gen tests (a manifest changed)');
    const r = sh(['bun', 'test', 'scripts/gen'], {}, 'coverage/preflight/gen-tests.log');
    if (!r.ok) gaps.push(`scripts/gen tests failed (a manifest changed):\n${tail(r.text)}`);
  }
  const width = Number(process.env.FY_PREFLIGHT_PARALLEL ?? '3');
  const ran = new Map<Tier, string[]>();
  for (const tier of ['int', 'unit'] as const) {
    const names = groupsOf(p, tier);
    const failed: string[] = [];
    const queue = [...names];
    console.log(`▶️  ${tier} groups: ${names.join(', ') || '(none)'}`);
    await Promise.all(
      Array.from({ length: Math.max(1, Math.min(width, names.length)) }, async () => {
        for (let g = queue.shift(); g !== undefined; g = queue.shift()) {
          const log = `coverage/preflight/${tier}-${g}.log`;
          const child = Bun.spawn(['./scripts/ci/test.sh', tier, g], { stdout: Bun.file(log), stderr: Bun.file(log) });
          const code = await child.exited;
          if (code !== 0) failed.push(g);
          console.log(`${code === 0 ? '✅' : '❌'} ${tier} group ${g} (${log})`);
        }
      }),
    );
    for (const g of failed)
      gaps.push(
        `${tier} group ${g} FAILED (see coverage/preflight/${tier}-${g}.log):\n${trouble(readFileSync(`coverage/preflight/${tier}-${g}.log`, 'utf8'))}`,
      );
    ran.set(
      tier,
      names.filter(g => !failed.includes(g)),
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
        `${tier} ledger (groups run: ${(ran.get(tier) ?? []).join(', ')}):\n${tail(r.text, 20)}\n   fix: test the missed lines in the group that owns the file; if another group's test reaches it, run that group too (FY_PREFLIGHT_BASE / add the test to the same package)`,
      );
    else console.log(tail(r.text, 1));
  }

  if (gaps.length === 0) {
    console.log(
      `\n✅ READY: every gate this diff touches passed (${p.checks ? '5.0 checks, ' : ''}${String(p.picks.length)} ledger file(s), ${String(groupsOf(p, 'int').length + groupsOf(p, 'unit').length)} group(s)). Not judged here: Static's tsc/knip, the whole-repo ledgers, SIT.`,
    );
    return 0;
  }
  console.log(`\n❌ NOT READY: ${String(gaps.length)} gap(s)`);
  gaps.forEach((gap, i) => console.log(`\n${String(i + 1)}. ${gap}`));
  return 1;
};

if (import.meta.main) process.exit(await main());
