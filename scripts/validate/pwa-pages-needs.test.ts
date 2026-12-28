import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repository } from './release-guards-kit.ts';

// A SMALL MODEL OF HOW GITHUB DECIDES WHICH JOBS RUN, run over the REAL pwa-pages-v5.yaml (its needs and its if, as written). The fault it exists for:
// a job whose `if` has no status function gets an implicit success(), and success() looks at ALL ancestors, not only at `needs`; ONE skipped ancestor
// skips the job although every direct need is green (https://github.com/actions/runner/issues/2205). A preview push skips wait-release, so a bare
// `if` on verify would skip verify and deploy and the run would be GREEN with nothing deployed. Every other test of this workflow reads YAML or runs a
// script; none of them evaluated `if` + `needs`. This one does. `PWA_WORKFLOW` names another file (to show the test red on an older one).

const workflowPath = process.env.PWA_WORKFLOW ?? join(repository, '.github/workflows/pwa-pages-v5.yaml');
type Job = { needs?: string | string[]; if?: string; steps?: { env?: Record<string, string>; run?: string }[] };
const workflow = Bun.YAML.parse(readFileSync(workflowPath, 'utf8')) as { jobs: Record<string, Job> };

type Result = 'success' | 'failure' | 'skipped';
type Scenario = {
  ref: string;
  refType: 'branch' | 'tag';
  refName: string;
  /** What the gate job says (its outputs). */
  outputs: { deploy?: string; mode?: string };
  /** The commit verify says is live after this run; this run's own when absent. */
  serves?: string;
  /** Jobs that fail when they run. */
  fail?: string[];
};

const SHA = 'a'.repeat(40);
const needsOf = (name: string): string[] => {
  const needs = workflow.jobs[name]?.needs ?? [];
  return typeof needs === 'string' ? [needs] : needs;
};
const ancestorsOf = (name: string): string[] => {
  const direct = needsOf(name);
  return [...new Set([...direct, ...direct.flatMap(ancestorsOf)])];
};

/** Evaluate a GitHub expression (the subset the workflow uses) as JavaScript over the model's state. */
function evaluate(expression: string, scenario: Scenario, results: Map<string, Result>, name: string): unknown {
  const source = expression.replace(/needs\.([A-Za-z0-9_-]+)\./gu, 'needs["$1"].');
  const needs: Record<string, { result: Result; outputs: Record<string, string> }> = {};
  for (const need of needsOf(name)) {
    needs[need] = {
      result: results.get(need) ?? 'skipped',
      outputs:
        need === 'gate'
          ? ((scenario.outputs ?? {}) as Record<string, string>)
          : need === 'verify'
            ? { serves: scenario.serves ?? SHA }
            : {},
    };
  }
  const ancestors = ancestorsOf(name).map(ancestor => results.get(ancestor) ?? 'skipped');
  const functions = {
    // success() and failure() look at ALL ancestors, skipped counting as not successful: GitHub's rule, not only the direct needs.
    success: () => ancestors.every(result => result === 'success'),
    failure: () => ancestors.some(result => result === 'failure'),
    cancelled: () => false,
    always: () => true,
    startsWith: (text: string, prefix: string) => String(text).startsWith(prefix),
    contains: (text: string, part: string) => String(text).includes(part),
  };
  const github = { sha: SHA, ref: scenario.ref, ref_type: scenario.refType, ref_name: scenario.refName };
  return new Function(
    'github',
    'needs',
    'f',
    `const {success, failure, cancelled, always, startsWith, contains} = f; return (${source});`,
  )(github, needs, functions);
}

const hasStatusFunction = (condition: string): boolean => /\b(success|failure|always|cancelled)\(\)/u.test(condition);

/** The outcome job's own script is RUN, with the env GitHub would hand it. */
function runOutcome(scenario: Scenario, results: Map<string, Result>): Result {
  const step = workflow.jobs.outcome?.steps?.[0];
  if (step?.run === undefined) throw new Error('no outcome job');
  const env: Record<string, string> = { PATH: process.env.PATH ?? '' };
  for (const [key, value] of Object.entries(step.env ?? {})) {
    const inner = /^\$\{\{\s*(.*?)\s*\}\}$/u.exec(value)?.[1];
    const evaluated = evaluate(inner ?? JSON.stringify(value), scenario, results, 'outcome');
    env[key] = evaluated === undefined || evaluated === null ? '' : String(evaluated);
  }
  return Bun.spawnSync(['bash', '-c', step.run], { env }).exitCode === 0 ? 'success' : 'failure';
}

function model(scenario: Scenario): Map<string, Result> {
  const results = new Map<string, Result>();
  const pending = new Set(Object.keys(workflow.jobs));
  while (pending.size > 0) {
    const ready = [...pending].filter(name => needsOf(name).every(need => results.has(need)));
    if (ready.length === 0) throw new Error('a cycle in needs');
    for (const name of ready) {
      pending.delete(name);
      const condition = workflow.jobs[name]?.if;
      const full =
        condition === undefined
          ? 'success()'
          : hasStatusFunction(condition)
            ? condition
            : `(${condition}) && success()`;
      const runs = Boolean(evaluate(full, scenario, results, name));
      if (!runs) results.set(name, 'skipped');
      else if (name === 'outcome') results.set(name, runOutcome(scenario, results));
      else results.set(name, scenario.fail?.includes(name) ? 'failure' : 'success');
    }
  }
  return results;
}

const ran = (results: Map<string, Result>): string[] =>
  [...results]
    .filter(([, result]) => result !== 'skipped')
    .map(([name]) => name)
    .sort();
const failed = (results: Map<string, Result>): string[] =>
  [...results]
    .filter(([, result]) => result === 'failure')
    .map(([name]) => name)
    .sort();

const preview: Scenario = {
  ref: 'refs/heads/rebuild/preview',
  refType: 'branch',
  refName: 'rebuild/preview',
  outputs: { deploy: 'true', mode: 'preview' },
};
const release: Scenario = {
  ref: 'refs/tags/v5.0.0',
  refType: 'tag',
  refName: 'v5.0.0',
  outputs: { deploy: 'true', mode: 'release' },
};

const PREVIEW_ALL = [
  'build',
  'deploy',
  'gate',
  'outcome',
  'project',
  'public-build',
  'publish-build',
  'served-app',
  'sign',
  'verify',
];
const RELEASE_ALL = [
  'build',
  'deploy',
  'gate',
  'outcome',
  'project',
  'publish-build',
  'served-app',
  'sign',
  'verify',
  'wait-release',
];

describe('which jobs GitHub runs, over the real workflow', () => {
  test('a PREVIEW push: verify, deploy and served-app RUN (a skipped ancestor must not skip them), publish-build too, wait-release not', () => {
    const results = model(preview);
    for (const job of ['verify', 'deploy', 'served-app', 'publish-build']) expect(results.get(job)).toBe('success');
    expect(results.get('wait-release')).toBe('skipped');
  });

  test('a RELEASE tag: public-build is skipped and everything after it runs, publish-build too', () => {
    const results = model(release);
    for (const job of ['verify', 'deploy', 'served-app', 'publish-build']) expect(results.get(job)).toBe('success');
    expect(results.get('public-build')).toBe('skipped');
  });

  test('a release that a newer one has overtaken puts no files on v5-preview, and the run is green', () => {
    const results = model({ ...release, serves: 'b'.repeat(40) });
    expect(results.get('publish-build')).toBe('skipped');
    expect([results.get('served-app'), results.get('outcome')]).toEqual(['success', 'success']);
  });

  test.each([
    ['a preview push', preview, PREVIEW_ALL, 'success'],
    ['a release tag', release, RELEASE_ALL, 'success'],
    [
      'the gate says nothing to deploy (preview)',
      { ...preview, outputs: { deploy: 'false', mode: 'preview' } },
      ['gate', 'outcome'],
      'success',
    ],
    [
      'the gate says nothing to deploy (release)',
      { ...release, outputs: { deploy: 'false', mode: 'release' } },
      ['gate', 'outcome'],
      'success',
    ],
    [
      'wait-release RED on a release',
      { ...release, fail: ['wait-release'] },
      ['build', 'gate', 'outcome', 'sign', 'wait-release'],
      'failure',
    ],
    [
      'deploy RED on a preview',
      { ...preview, fail: ['deploy'] },
      ['build', 'deploy', 'gate', 'outcome', 'project', 'public-build', 'sign', 'verify'],
      'failure',
    ],
    [
      'deploy RED on a release',
      { ...release, fail: ['deploy'] },
      ['build', 'deploy', 'gate', 'outcome', 'project', 'sign', 'verify', 'wait-release'],
      'failure',
    ],
    ['served-app RED on a release', { ...release, fail: ['served-app'] }, RELEASE_ALL, 'failure'],
    ['publish-build RED on a release', { ...release, fail: ['publish-build'] }, RELEASE_ALL, 'failure'],
    ['publish-build RED on a preview', { ...preview, fail: ['publish-build'] }, PREVIEW_ALL, 'failure'],
    ['the gate itself RED', { ...preview, outputs: {}, fail: ['gate'] }, ['gate', 'outcome'], 'failure'],
    ['the gate gone quiet (no answer)', { ...preview, outputs: {} }, ['gate', 'outcome'], 'failure'],
    // verify skip=true: the upload is skipped INSIDE deploy (its steps), the jobs all still run
    ['verify says skip=true (the live app is this commit)', preview, PREVIEW_ALL, 'success'],
  ] as const)('%s: the jobs that run, and the outcome', (_name, scenario, expected, outcome) => {
    const results = model(scenario as Scenario);
    expect(ran(results)).toEqual([...expected].sort());
    expect(results.get('outcome')).toBe(outcome);
  });

  test('a release candidate tag starts nothing at all (the ref guard)', () => {
    const results = model({ ...release, ref: 'refs/tags/v5.0.0-rc.1', refName: 'v5.0.0-rc.1' });
    expect(ran(results)).toEqual([]);
  });

  test('another branch starts nothing at all', () => {
    expect(ran(model({ ...preview, ref: 'refs/heads/main', refName: 'main' }))).toEqual([]);
  });

  test('a run is RED whenever a job the gate asked for is skipped or red, never green', () => {
    for (const scenario of [preview, release]) {
      for (const job of ['deploy', 'served-app', 'build', 'sign', 'project', 'verify']) {
        if (!(job in workflow.jobs)) continue;
        const results = model({ ...scenario, fail: [job] });
        expect(failed(results).length).toBeGreaterThan(0);
        expect(results.get('outcome')).toBe('failure');
      }
    }
  });
});
