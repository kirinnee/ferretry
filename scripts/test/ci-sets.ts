// Workflow-event and exact-head gate contracts. No integration tests, browsers or API writes.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { slowestTest } from '../ci/unit-timings.ts';

type Job = {
  if?: string;
  needs?: string[] | string;
  name: string;
  'runs-on'?: string[] | string;
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  'continue-on-error'?: boolean;
  outputs?: Record<string, string>;
  steps?: {
    id?: string;
    if?: string;
    name?: string;
    run?: string;
    with?: Record<string, string | boolean>;
    env?: Record<string, string>;
    'continue-on-error'?: boolean | string;
  }[];
};
type Workflow = {
  on?: {
    pull_request?: { types?: string[]; branches?: string[]; 'branches-ignore'?: string[] };
    push?: { branches?: string[] };
  };
  jobs: Record<string, Job>;
  env?: Record<string, string>;
  concurrency: { group: string; 'cancel-in-progress': string };
};
const load = (name: string) => Bun.YAML.parse(readFileSync(`.github/workflows/${name}.yaml`, 'utf8')) as Workflow;
const ci = load('ci');
// check-base.sh's anchor override exists for its own test only: a workflow that sets it moves the only-down baseline.
for (const file of new Bun.Glob('.github/workflows/*.y{a,}ml').scanSync('.')) {
  assert.ok(
    !readFileSync(file, 'utf8').includes('FY_CHECK_BASE_TEST_ANCHOR'),
    `${file} must not set FY_CHECK_BASE_TEST_ANCHOR`,
  );
}
// The root typecheck covers this file under noUncheckedIndexedAccess. A job or field a fixture names must exist:
// a missing one fails the fixture here, saying which, instead of being asserted away.
const need = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`ci fixture: ${what} is missing`);
  return value;
};
const jobOf = (workflow: Workflow, name: string): Job => need(workflow.jobs[name], `job '${name}'`);
const conditionOf = (workflow: Workflow, name: string) => need(jobOf(workflow, name).if, `'if' of job '${name}'`);
const needsList = (job: Job): string[] => (job.needs === undefined ? [] : [job.needs].flat());
const needsOf = (name: string) => {
  need(jobOf(ci, name).needs, `'needs' of job '${name}'`);
  return needsList(jobOf(ci, name));
};
const runsOnOf = (name: string) => need(jobOf(ci, name)['runs-on'], `'runs-on' of job '${name}'`);
const runsOnExpression = (name: string) => {
  const runsOn = runsOnOf(name);
  if (typeof runsOn !== 'string') throw new Error(`ci fixture: 'runs-on' of job '${name}' is not an expression`);
  return runsOn;
};
// Other workflows that share CI's pull-request label and concurrency rules. Realworld no longer runs on a pull
// request or a push at all (nightly and dispatch only), so it has none of those rules to hold.
const other: Workflow[] = [];
assert.deepEqual(
  slowestTest(
    '<testcase name="fast" time="0.1" file="a.ts" classname="one" /><testcase name="slow &amp; bounded" time="3.6" file="b.ts" classname="two" />',
  ),
  {
    name: 'b.ts › two › slow & bounded',
    seconds: 3.6,
  },
);
assert.equal(slowestTest('<testsuites />'), undefined);

// Evaluate only this contract's existing expression vocabulary, directly from the workflow.
const evaluate = (source: string, github: object, needs = {}, vars = {}, inputs = {}, env = {}) => {
  const expression = source
    .replace(/^\$\{\{\s*|\s*\}\}$/g, '')
    .replaceAll('labels.*.name', 'labels.map(label => label.name)')
    // A hyphenated job id is subtraction to JavaScript: read it as a property name instead.
    .replace(/needs\.([A-Za-z0-9_-]+)/g, "needs['$1']");
  return new Function(
    'github',
    'needs',
    'vars',
    'inputs',
    'contains',
    'always',
    'cancelled',
    'failure',
    'format',
    'fromJSON',
    'startsWith',
    'toJSON',
    'env',
    `return (${expression});`,
  )(
    github,
    needs,
    vars,
    inputs,
    (values: string[], value: string) => values.includes(value),
    () => true,
    () => false,
    () => false,
    (pattern: string, value: number | string) => pattern.replace('{0}', String(value)),
    JSON.parse,
    (value: unknown, prefix: string) => typeof value === 'string' && value.startsWith(prefix),
    JSON.stringify,
    env,
  );
};
// `base` and `head` default to a pull request from a feature branch into `main`: the rows that predate Ready CI keep proving
// that every base but `rebuild/5.0-after` behaves exactly as it did.
const AFTER = 'rebuild/5.0-after';
const event = (
  eventName: string,
  action = '',
  labels: string[] = [],
  label = '',
  changes: object = {},
  base = 'main',
  head = 'feature/x',
) => ({
  event_name: eventName,
  workflow: 'CI',
  ref: eventName === 'push' ? 'refs/heads/main' : 'refs/pull/42/merge',
  run_id: 123,
  event: {
    action,
    label: { name: label },
    changes,
    pull_request: { number: 42, labels: labels.map(name => ({ name })), base: { ref: base }, head: { ref: head } },
  },
});
// `proof` runs on the events that run anything (quick's guard) and answers "no" off main (scripts/ci/proof-reuse.sh).
// The Ready CI jobs (docs/standards/ci-cd/merge-train.md) belong to a member pull request's cheap run: the full set neither
// runs them nor needs them, and a section below pins both.
const readyJobs = ['local-proof', 'ready-drop', 'ready-pending', 'ready', 'train-verdict'];
const fullJobs = Object.keys(ci.jobs).filter(
  name =>
    ![
      'quick',
      'quick-shards',
      'static',
      'counters',
      'folder',
      'perf-scope',
      'perf',
      'full-pending',
      'full',
      'proof',
      ...readyJobs,
    ].includes(name),
);
// Static Checks is half of the quick set (`quick.sh --static`): it runs on EXACTLY Quick's events, never scoped, and is
// skipped by a sealed proof exactly when Quick is. The perf tier runs on Quick's events too but is NEVER skipped by a
// proof (see "Perf is never reused" below).
assert.equal(conditionOf(ci, 'static'), conditionOf(ci, 'quick'), 'Static Checks must run whenever Quick runs');
// The quick set is two shard jobs and a judge (`Quick Checks`): the shards run on exactly the judge's events.
assert.equal(
  conditionOf(ci, 'quick-shards'),
  conditionOf(ci, 'quick'),
  'the Quick shards must run whenever Quick runs',
);
// The counter gates are counts, never timings, so unlike the perf tier they BLOCK a pull request: their own job (a step
// of the perf job would not count on a PR), on exactly Quick's events, in Full CI's needs.
assert.equal(conditionOf(ci, 'counters'), conditionOf(ci, 'quick'), 'the counter gates must run whenever Quick runs');
// THE PERF SCOPE (scripts/ci/perf-scope.ts): a free GitHub job beside Quick that decides whether the perf tier's Namespace
// runner is requested at all. It runs on exactly Quick's events (without Quick's proof gate: perf is never reused), reads
// the very environment Quick's scope reads, is NON-BLOCKING, and the perf job starts unless its `run` output is exactly
// 'false' - so a scope that crashed, timed out or wrote nothing is a FULL perf run, never a skipped one.
{
  const scope = jobOf(ci, 'perf-scope');
  assert.equal(
    scope['runs-on'],
    'ubuntu-latest',
    'the perf scope must decide on the free runner, before Namespace starts',
  );
  assert.equal(scope['continue-on-error'], true, 'a failing perf scope must not fail the workflow');
  assert.deepEqual(needsList(scope), [], 'the perf scope needs nothing: it must not wait for the proof or any runner');
  assert.equal(
    conditionOf(ci, 'perf-scope'),
    conditionOf(ci, 'perf').replace("needs.perf-scope.outputs.run != 'false' && ", ''),
    'the perf scope must run on full-set events only, before the paid perf runner',
  );
  assert.deepEqual(scope.env, jobOf(ci, 'quick').env, 'the perf scope must read the same scope environment as Quick');
  assert.deepEqual(needsList(jobOf(ci, 'perf')), ['perf-scope'], 'perf waits for the scope and for nothing else');
  assert.ok(
    conditionOf(ci, 'perf').includes("needs.perf-scope.outputs.run != 'false'"),
    "perf must start unless the scope's run output is exactly 'false' (an empty output is a full run)",
  );
  assert.equal(
    need(jobOf(ci, 'perf').steps?.find(step => step.name === 'Run the perf tier')?.env?.FY_PERF_SKIP, 'FY_PERF_SKIP'),
    '${{ needs.perf-scope.outputs.skip }}',
    'the perf step must run everything but the files the scope names',
  );
}
assert.ok(needsOf('full').includes('counters'), 'Full CI must wait for the counter gates');
// THE FOLDER CHECKS (scripts/ci/node-proof-folder.sh): One Folder, the composition guard and the size/churn check read the
// PULL REQUEST BODY and had no caller once `one-folder.yaml` was deleted. `folder` is their one caller in GitHub CI: a
// free-runner job on the train head into `rebuild/5.0-after`. It REPORTS: the rule binds on each node, not on a joined train.
{
  const folder = jobOf(ci, 'folder');
  assert.equal(
    folder['runs-on'],
    'ubuntu-latest',
    'the folder checks run on the free GitHub runner, no Namespace cores',
  );
  assert.deepEqual(needsList(folder), [], 'the folder checks need nothing: they read the diff and the body only');
  assert.equal(folder['continue-on-error'], true, 'the folder checks report on a train, they never block it');
  assert.deepEqual(folder.permissions, { contents: 'read' });
  assert.ok(!needsOf('full').includes('folder'), 'Full CI does not wait for a report');
  // Only this job calls the script in GitHub CI, and it passes the body as DATA: through an environment variable.
  for (const [name, job] of Object.entries(ci.jobs))
    for (const step of job.steps ?? [])
      assert.equal(
        (step.run ?? '').includes('node-proof-folder.sh'),
        name === 'folder' && step.name?.startsWith('Check the folder, composition and size rules') === true,
        `${name}: only the folder job's check step calls node-proof-folder.sh`,
      );
  for (const file of new Bun.Glob('.github/workflows/*.y{a,}ml').scanSync('.'))
    if (!file.endsWith('/ci.yaml'))
      assert.ok(!readFileSync(file, 'utf8').includes('node-proof-folder'), `${file} must not call the folder checks`);
  const check = need(
    folder.steps?.find(step => step.name?.startsWith('Check the folder, composition and size rules')),
    'the folder check step',
  );
  assert.equal(check.env?.PR_BODY, '${{ github.event.pull_request.body }}', 'the body comes from the event payload');
  assert.ok(
    !need(check.run, 'the folder check run').includes('github.event'),
    'the body is never interpolated into a script',
  );
  assert.equal(
    need(folder.env?.FY_ONE_FOLDER_BASE_REF, 'the folder base ref'),
    '${{ github.event.pull_request.base.ref }}',
    'the rule is told the real base: a main pull request has nothing to check',
  );
  const starts = (github: object) => evaluate(conditionOf(ci, 'folder'), github, {});
  const into = (base: string, head: string, action = 'opened', labels: string[] = [], label = '', changes = {}) =>
    event('pull_request', action, labels, label, changes, base, head);
  for (const action of ['opened', 'synchronize', 'reopened']) {
    assert.equal(
      starts(into('main', 'feature/x', action)),
      false,
      `a main pull request ${action} has no folder rule: no job`,
    );
    assert.equal(starts(into(AFTER, 'train/17', action)), true, `a train head ${action} runs the folder checks`);
    assert.equal(starts(into(AFTER, 'feature/x', action)), false, `a member ${action} runs no job`);
  }
  assert.equal(starts(event('push')), false, 'a push has no body: no folder checks');
  assert.equal(starts(event('workflow_dispatch')), false, 'a dispatch has no body: no folder checks');
  assert.equal(
    starts(into(AFTER, 'train/17', 'labeled', ['ready'], 'ready')),
    false,
    'an unrelated label runs nothing',
  );
  assert.equal(
    starts(into(AFTER, 'train/17', 'labeled', ['full-ci'], 'full-ci')),
    true,
    'the full-ci label runs the set',
  );
  assert.equal(
    starts(into(AFTER, 'train/17', 'edited', [], '', { title: { from: 'old' } })),
    false,
    'a retitle runs nothing',
  );
  assert.equal(
    starts(into(AFTER, 'train/17', 'edited', [], '', { base: { ref: { from: 'main' } } })),
    true,
    'a retarget onto the train root runs the folder checks',
  );
}
const successful = Object.fromEntries(
  Object.keys(ci.jobs).map(name => [
    name,
    // The Integration Tests judge carries the strict count as its job output `strict` (the outcome of its last step).
    { result: 'success', outputs: name === 'int' ? { run: 'true', strict: 'success' } : { run: 'true' } },
  ]),
);
for (const action of ['opened', 'synchronize', 'reopened']) {
  const quick = event('pull_request', action);
  assert.equal(evaluate(conditionOf(ci, 'quick'), quick, successful), true);
  assert.equal(evaluate(conditionOf(ci, 'static'), quick, successful), true);
  assert.equal(evaluate(conditionOf(ci, 'counters'), quick, successful), true);
  assert.equal(evaluate(conditionOf(ci, 'perf'), quick, successful), true);
  assert.equal(evaluate(conditionOf(ci, 'full-pending'), quick, successful), true);
  for (const name of [...fullJobs, 'full'])
    assert.equal(evaluate(conditionOf(ci, name), quick, successful), false, `${name} ran without full-ci`);
}
// GitHub CI runs only for the last train (task I39): the trigger lists exactly the bases `main` and `rebuild/5.0-after` (a node of a
// merge tree is proved on the test servers, so an ignore-list that lets every other stack branch through is the bug this pins),
// pushes run on `main` only, a dispatch stays, and every job's `if` starts with the head guard that silences a member pull
// request into `rebuild/5.0-after` (a trigger cannot filter by head).
assert.deepEqual(
  ci.on?.pull_request?.branches,
  ['main', 'rebuild/5.0-after'],
  'the pull_request trigger is an allow-list of exactly main and rebuild/5.0-after',
);
assert.equal(ci.on?.pull_request?.['branches-ignore'], undefined, 'branches and branches-ignore cannot be combined');
assert.deepEqual(ci.on?.push?.branches, ['main'], 'a push runs CI on main only');
assert.ok(ci.on && 'workflow_dispatch' in ci.on, 'workflow_dispatch stays');
const MEMBER_GUARD =
  "!(github.event.pull_request.base.ref == 'rebuild/5.0-after' && !startsWith(github.event.pull_request.head.ref, 'train/'))";
for (const [name, job] of Object.entries(ci.jobs))
  assert.ok(
    need(job.if, `if of ${name}`).startsWith('${{ ' + MEMBER_GUARD + ' && ('),
    `${name} must start with the member guard`,
  );
// A retarget re-runs the selection: the `edited` type is on, and only a changed base acts on it.
assert.deepEqual(
  need(ci.on?.pull_request?.types, 'on.pull_request.types'),
  ['opened', 'synchronize', 'reopened', 'labeled', 'edited'],
  'the pull_request types are the PR lifecycle, the full-ci label and an edit (a retarget)',
);
const retarget = event('pull_request', 'edited', [], '', { base: { ref: { from: 'rebuild/5.0-after' } } });
const retitle = event('pull_request', 'edited', [], '', { title: { from: 'old' } });
const groupOf = (workflow: Workflow) =>
  need(workflow.concurrency.group.match(/-\$\{\{([\s\S]*)\}\}/)?.[1], `${workflow.concurrency.group} expression`);
assert.equal(evaluate(conditionOf(ci, 'quick'), retarget, successful), true, 'a retarget must re-run Quick');
assert.equal(
  evaluate(conditionOf(ci, 'full-pending'), retarget, successful),
  true,
  'a retarget needs a fresh exact-head status',
);
assert.equal(
  evaluate(groupOf(ci), retarget),
  'pr-42',
  'a retarget shares the PR group, so it supersedes the old base run',
);
assert.equal(evaluate(ci.concurrency['cancel-in-progress'], retarget), true, 'a retarget cancels the old base run');
for (const name of fullJobs)
  assert.equal(
    evaluate(conditionOf(ci, name), retarget, successful),
    false,
    `${name} ran on a retarget without full-ci`,
  );
for (const name of fullJobs)
  assert.equal(
    evaluate(
      conditionOf(ci, name),
      event('pull_request', 'edited', ['full-ci'], '', retarget.event.changes),
      successful,
    ),
    true,
    `${name} missed a retarget of a full-ci pull request`,
  );
// Any other edit (title, body, ...) runs nothing, cancels nothing and has a group of its own.
for (const name of Object.keys(ci.jobs))
  assert.equal(evaluate(conditionOf(ci, name), retitle, successful), false, `${name} ran on a title or body edit`);
assert.equal(evaluate(groupOf(ci), retitle), 123, 'a title or body edit must not share the PR group');
assert.equal(evaluate(ci.concurrency['cancel-in-progress'], retitle), false, 'a title or body edit cancels nothing');
assert.equal(evaluate(groupOf(ci), event('pull_request', 'synchronize')), 'pr-42');
for (const [eventName, action, labels, label] of [
  ['pull_request', 'labeled', ['full-ci'], 'full-ci'],
  ['pull_request', 'synchronize', ['full-ci'], ''],
  ['push', '', [], ''],
  ['workflow_dispatch', '', [], ''],
] as [string, string, string[], string][]) {
  const full = event(eventName, action, labels, label);
  for (const name of [...fullJobs, 'full'])
    assert.equal(evaluate(conditionOf(ci, name), full, successful), true, `${name} missed full event`);
}
const unrelated = event('pull_request', 'labeled', ['full-ci'], 'documentation');
for (const workflow of [ci, ...other]) {
  if (workflow !== ci) {
    for (const action of ['opened', 'synchronize', 'reopened']) {
      for (const job of Object.values(workflow.jobs))
        assert.equal(
          evaluate(need(job.if, `${job.name} if`), event('pull_request', action), successful),
          false,
          `${job.name} ran without full-ci`,
        );
    }
  }
  for (const job of Object.values(workflow.jobs))
    assert.equal(
      evaluate(need(job.if, `${job.name} if`), unrelated, successful),
      false,
      `${job.name} ran on unrelated label`,
    );
  const group = need(
    workflow.concurrency.group.match(/-\$\{\{([\s\S]*)\}\}/)?.[1],
    `${workflow.concurrency.group} expression`,
  );
  assert.equal(evaluate(group, unrelated), 123, 'unrelated label must have its own run-id group');
  assert.equal(evaluate(workflow.concurrency['cancel-in-progress'], unrelated), false);
  assert.equal(evaluate(group, event('pull_request', 'synchronize', ['full-ci'])), 'pr-42');
}
assert.deepEqual(
  [...needsOf('full')].sort(),
  Object.keys(ci.jobs)
    .filter(name => name !== 'full' && name !== 'folder' && !readyJobs.includes(name))
    .sort(),
  'verdict must need every job but the Ready CI ones and the folder report (the proof job included: it reads its decision)',
);
assert.ok(conditionOf(ci, 'full').includes('always()'), 'full verdict must run after failed or skipped dependencies');
assert.ok(
  evaluate(runsOnExpression('quick-shards'), event('pull_request', 'synchronize')).includes(
    'nscloud-ubuntu-24.04-amd64-8x16-with-cache',
  ),
);
// Main runs Quick on the pull-request shape: the unit groups do not fit a 4x8 (dispatch run 43825305638).
assert.ok(
  evaluate(runsOnExpression('quick-shards'), event('push')).includes('nscloud-ubuntu-24.04-amd64-8x16-with-cache'),
);
// A dispatch picks Quick's shape so another one can be measured on a branch; the input never moves a PR or main.
for (const [shape, pushShape] of [
  ['8x16', '8x16'],
  ['4x8', '8x16'],
] as const) {
  const quickShape = (github: object, input: string) =>
    evaluate(runsOnExpression('quick-shards'), github, {}, {}, { quick_shape: input });
  assert.ok(quickShape(event('workflow_dispatch'), '4x8').includes('nscloud-ubuntu-24.04-amd64-4x8-with-cache'));
  assert.ok(quickShape(event('workflow_dispatch'), shape).includes(`nscloud-ubuntu-24.04-amd64-${shape}-with-cache`));
  assert.ok(quickShape(event('push'), shape).includes(`nscloud-ubuntu-24.04-amd64-${pushShape}-with-cache`));
  assert.ok(
    quickShape(event('pull_request', 'synchronize'), '4x8').includes('nscloud-ubuntu-24.04-amd64-8x16-with-cache'),
  );
}
const dispatchShape = (input: string) => ({
  FY_CI_QUICK_PARALLEL: evaluate(
    need(
      need(
        need(jobOf(ci, 'quick-shards').steps, "'steps' of job 'quick-shards'").find(
          step => step.name === 'Run the quick set',
        ),
        "step 'Run the quick set'",
      ).env?.FY_CI_QUICK_PARALLEL,
      'FY_CI_QUICK_PARALLEL of the quick set',
    ),
    event('workflow_dispatch'),
    {},
    {},
    { quick_shape: input },
  ),
});
assert.equal(dispatchShape('4x8').FY_CI_QUICK_PARALLEL, '3', 'a 4x8 dispatch runs three parts at once');
assert.equal(
  dispatchShape('8x16').FY_CI_QUICK_PARALLEL,
  '3',
  'an 8x16 runs three parts at once (six, then four, OOM-killed a unit group)',
);
assert.ok(
  runsOnOf('int-shards').includes('nscloud-ubuntu-24.04-amd64-8x16-with-cache'),
  'the integration parts stay on the 8x16',
);
const prRunner = (name: string) =>
  evaluate(runsOnExpression(name), event('pull_request', 'synchronize', ['full-ci']), {}, {});
assert.ok(prRunner('compile').includes('nscloud-ubuntu-24.04-amd64-2x4-with-cache'), 'compile stays a 2x4');
// SIT is a job of its own in three parts (`sit`, matrix a, b and c), not a step of compile: it downloads the very files compile uploaded
// (held to the manifest by the download action) and never rebuilds them; the smokes hang on `compile` alone.
{
  const stepNames = need(jobOf(ci, 'compile').steps, "'steps' of job 'compile'").map(step => step.name);
  const at = (name: string) => {
    const index = stepNames.indexOf(name);
    assert.ok(index >= 0, `compile has no step '${name}'`);
    return index;
  };
  assert.ok(at('List the binaries') < at('Upload binaries (retry)'), 'the manifest is written before the upload');
  assert.ok(at('Upload binaries (retry)') < at('Check the binaries against their manifest'));
  assert.equal(
    stepNames.includes('Run SIT'),
    false,
    'SIT is not a step of compile any more: it would hold the smokes back',
  );
  assert.equal(jobOf(ci, 'compile').name, 'Compile Binaries');
  const sit = jobOf(ci, 'sit');
  assert.deepEqual(
    (sit as unknown as { strategy?: { matrix?: { part?: string[] } } }).strategy?.matrix?.part,
    ['a', 'b', 'c'],
    'SIT runs as three parts, a, b and c',
  );
  assert.deepEqual([...needsList(sit)].sort(), ['compile', 'proof'], 'SIT hangs on compile (and the proof job) only');
  assert.equal(sit.name, 'SIT (${{ matrix.part }})');
  const sitSteps = need(sit.steps, "'steps' of job 'sit'");
  const sitNames = sitSteps.map(step => step.name);
  assert.ok(
    sitNames.includes('Download compiled binaries'),
    'SIT downloads the shipped bytes (checked against the manifest)',
  );
  assert.equal(sitNames.includes('Cross-compile standalone binaries'), false, 'SIT never rebuilds the binaries');
  assert.ok(sitNames.indexOf('Download compiled binaries') < sitNames.indexOf('Run SIT (this part)'));
  assert.equal(
    sitSteps.find(step => step.name === 'Run SIT (this part)')?.run,
    './scripts/ci/in-devshell.sh ./scripts/ci/test.sh sit ${{ matrix.part }}',
    'each leg runs its own half',
  );
  assert.ok(
    prRunner('sit').includes('nscloud-ubuntu-24.04-amd64-2x4-with-cache'),
    'a SIT half is a 2x4, as the whole SIT was',
  );
  assert.equal(
    conditionOf(ci, 'sit'),
    conditionOf(ci, 'smoke'),
    'SIT starts exactly when the smokes do: after a successful compile',
  );
  assert.ok(needsOf('full').includes('sit'), 'Full CI waits for SIT');
}
// The two small gates (Counter Gates 0.6 min, Full Gates 0.8 min) are GitHub-hosted whatever the event: the root's 64 Namespace
// cores are the integration parts' and the quick shards' (docs/standards/ci-cd, "Where the 64 Namespace cores go").
assert.equal(runsOnOf('counters'), 'ubuntu-latest', 'Counter Gates take no Namespace core');
assert.equal(runsOnOf('full-gates'), 'ubuntu-latest', 'Full Gates take no Namespace core');
assert.ok(
  jobOf(ci, 'full').permissions?.['pull-requests'] === 'write',
  'the verdict reads the PR head and removes the full-ci label from a pull request: it needs pull-requests: write',
);

const judge = (needs: object, macos = '', eventName = 'pull_request', strictSwitch = '') =>
  Bun.spawnSync(['./scripts/ci/full-status.sh', 'judge'], {
    env: {
      ...process.env,
      NEEDS: JSON.stringify(needs),
      MACOS_SMOKE: macos,
      EVENT_NAME: eventName,
      FY_STRICT_GUARANTEES_BLOCKING: strictSwitch,
      GITHUB_STEP_SUMMARY: '/dev/null',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  }).exitCode;
assert.equal(judge(successful), 0);
// A failed counter gate fails Full CI on a pull request (the perf tier, report-only there, cannot), and on a push.
for (const result of ['failure', 'cancelled', 'skipped']) {
  assert.notEqual(judge({ ...successful, counters: { result } }), 0, `a ${result} counter gate passed Full CI on a PR`);
  assert.notEqual(
    judge({ ...successful, counters: { result } }, '', 'push'),
    0,
    `main accepted a ${result} counter gate`,
  );
}
// `proof` is not a gate: when it did not prove anything the verdict judges the jobs exactly as before.
// The perf SCOPE is no gate either: it only decides whether the perf job starts, and a scope that failed starts it.
for (const result of ['failure', 'cancelled', 'skipped'])
  for (const eventName of ['pull_request', 'push'])
    assert.equal(
      judge({ ...successful, 'perf-scope': { result } }, '', eventName),
      0,
      `a ${result} perf scope failed Full CI on a ${eventName}`,
    );
for (const name of needsOf('full').filter(
  dependency => dependency !== 'proof' && dependency !== 'perf' && dependency !== 'perf-scope',
)) {
  for (const result of ['failure', 'cancelled', 'skipped']) {
    assert.notEqual(judge({ ...successful, [name]: { result } }), 0, `gate accepted ${name} ${result}`);
  }
}
// The perf tier is REPORT-ONLY on a pull request (whatever its job ended as, Full CI passes) and BLOCKING on a push
// (main): scripts/ci/perf-tier.sh reports on one and re-runs the failing files once on the other.
assert.ok(
  needsOf('full').includes('perf'),
  'Full CI still waits for the perf job, so its result is read before the verdict',
);
assert.equal(
  need(
    jobOf(ci, 'perf').steps?.find(step => step.name === 'Run the perf tier')?.env?.FY_PERF_REPORT_ONLY,
    'perf step env',
  ),
  "${{ github.event_name == 'pull_request' && !((github.event.pull_request.base.ref == 'rebuild/5.0-after' && startsWith(github.event.pull_request.head.ref, 'train/')) && env.FY_TRAIN_PERF_BLOCKING == 'true') }}",
  'the perf job is report-only on a pull_request, except a train head once FY_TRAIN_PERF_BLOCKING is flipped',
);
for (const result of ['failure', 'cancelled', 'skipped']) {
  assert.equal(judge({ ...successful, perf: { result } }), 0, `a ${result} perf job failed Full CI on a pull request`);
  assert.notEqual(judge({ ...successful, perf: { result } }, '', 'push'), 0, `main accepted a ${result} perf job`);
}
assert.notEqual(judge({ ...successful, quick: { result: 'failure' }, perf: { result: 'failure' } }), 0);
// SIT (all three parts) must have SUCCEEDED, literally: a missing job, an empty result, skipped, cancelled and failure are all red on a
// pull request and on a push. (The loop over Full CI's needs above also covers failure, cancelled and skipped.)
for (const sitNeed of [
  undefined,
  { result: '' },
  { result: 'skipped' },
  { result: 'cancelled' },
  { result: 'failure' },
  { result: 'Success' },
]) {
  const { sit: _dropped, ...rest } = successful;
  const needs = sitNeed === undefined ? rest : { ...rest, sit: sitNeed };
  for (const eventName of ['pull_request', 'push'])
    assert.notEqual(judge(needs, '', eventName), 0, `${eventName} accepted SIT ${JSON.stringify(sitNeed)}`);
}
assert.equal(judge(successful), 0);
// The strict-guarantee count is a STEP of the Integration Tests judge (`int`), its outcome the job output `strict`; there is no job of
// its own any more. It is report-only while the ONE switch (workflow env) is 'false'; at 'true' only the literal word `success` passes.
assert.equal(ci.env?.FY_STRICT_GUARANTEES_BLOCKING, 'true', 'the strict report is blocking (the count reached 0)');
assert.equal(ci.jobs['strict-guarantees'], undefined, 'the strict count is a step of the Integration Tests judge');
assert.equal(jobOf(ci, 'int').env, undefined, 'the switch lives at workflow level, one value for both readers');
// THE JUDGE WAITS FOR THE PARTS, NOT FOR QUICK CHECKS. It reads the unit and scripts JUnit reports, which the two quick PARTS upload themselves
// (`coverage-quick-a`, `coverage-quick-b`, `if: always()`); Quick Checks only merges the same files, and it ends AFTER the last integration shard
// now, so `needs: quick` cost every round about 36 s of idle runner (run 51367196416: shards ended 15:25:58, the judge started 15:26:34).
assert.deepEqual(
  [...needsOf('int')].sort(),
  ['int-shards', 'proof', 'quick-shards'],
  'the judge needs the two parts, never the Quick Checks judge',
);
assert.equal(needsOf('int').includes('quick'), false, 'the judge must not wait for Quick Checks');
for (const name of ['quick', 'quick-shards', 'int-shards', 'int'])
  assert.ok(needsOf('full').includes(name), `Full CI still needs ${name} by itself`);
{
  // The parts upload exactly the folders the strict count reads, under one name per part, after a red part too.
  const upload = need(jobOf(ci, 'quick-shards').steps, "'steps' of quick-shards").find(
    step => step.name === "Upload this part's reports",
  );
  assert.ok(upload, 'the quick parts have an upload step');
  assert.equal(upload.if, 'always()', 'a RED part still uploads its reports');
  assert.equal(upload.with?.name, 'coverage-quick-${{ matrix.part }}');
  const paths = String(upload.with?.path)
    .split('\n')
    .map(line => line.trim());
  for (const folder of ['coverage/unit/', 'coverage/scripts/'])
    assert.ok(paths.includes(folder), `the part upload carries ${folder}, which the strict count reads`);
  assert.equal(upload.with?.['if-no-files-found'], 'warn');
  // Quick Checks and the integration judge download the parts the same way (same pattern, merged, into coverage/): the same files.
  const downloadOf = (job: string, name: string) =>
    need(jobOf(ci, job).steps, `'steps' of ${job}`).find(step => step.name === name);
  const judgeDownload = downloadOf('quick', "Download both parts' reports");
  const intDownload = downloadOf('int', "Download both quick parts' unit and scripts reports");
  assert.ok(judgeDownload && intDownload, 'both judges download the quick parts');
  for (const key of ['pattern', 'merge-multiple', 'path'])
    assert.equal(
      intDownload.with?.[key],
      judgeDownload.with?.[key],
      `the integration judge downloads the parts the way Quick Checks does (${key})`,
    );
  assert.equal(intDownload.with?.pattern, 'coverage-quick-*');
  assert.equal(intDownload['continue-on-error'], true, 'a missing part report is a finding in the count, not a stop');
}
assert.equal(needsOf('full').includes('strict-guarantees'), false);
{
  const strictStep = need(jobOf(ci, 'int').steps, 'steps of int').find(step => step.id === 'strict');
  assert.ok(strictStep, 'the judge has a step with id strict');
  assert.equal(
    strictStep['continue-on-error'],
    "${{ env.FY_STRICT_GUARANTEES_BLOCKING != 'true' }}",
    'a red count turns the judge red while the one switch is true (the old job did; `rerun --failed` heals a dropped download only that way)',
  );
  assert.equal(strictStep.if, '${{ !cancelled() }}', 'the count runs after a red test job too');
  for (const name of ["Download both quick parts' unit and scripts reports"])
    assert.equal(
      need(jobOf(ci, 'int').steps, 'steps of int').find(step => step.name === name)?.if,
      '${{ !cancelled() }}',
      `${name} runs after a red ledger too, or the count lists every unit-proved row as missing`,
    );
  assert.equal(jobOf(ci, 'int').outputs?.strict, '${{ steps.strict.outcome }}', 'the verdict reads the step outcome');
}
const withStrict = (outputs: object | undefined, result = 'success') => ({
  ...successful,
  int: outputs === undefined ? { result } : { result, outputs },
});
// Empty, skipped, cancelled, failure, a judge that never reached the step (no outputs at all, or no output) and any word but
// `success` are red when the switch is 'true' and accepted when it is 'false' (report-only).
for (const outputs of [
  { strict: '' },
  { strict: 'skipped' },
  { strict: 'cancelled' },
  { strict: 'failure' },
  { strict: 'Success' },
  { strict: 'succeeded' },
  { run: 'true' },
  undefined,
]) {
  const needs = withStrict(outputs);
  assert.equal(
    judge(needs, '', 'pull_request', 'false'),
    0,
    `non-blocking switch rejected strict ${JSON.stringify(outputs)}`,
  );
  assert.notEqual(
    judge(needs, '', 'pull_request', 'true'),
    0,
    `blocking switch accepted strict ${JSON.stringify(outputs)}`,
  );
  assert.notEqual(
    judge(needs, '', 'pull_request', ''),
    0,
    `an unset switch accepted strict ${JSON.stringify(outputs)}`,
  );
  assert.notEqual(judge(needs, '', 'push', 'true'), 0, `main accepted strict ${JSON.stringify(outputs)}`);
  assert.notEqual(judge({ ...needs, quick: { result: 'failure' } }, '', 'pull_request', 'false'), 0);
}
// A red judge job is red whatever its strict output says, and a green count with a red judge changes nothing.
assert.notEqual(judge(withStrict({ strict: 'success' }, 'failure'), '', 'pull_request', 'false'), 0);
assert.equal(judge(withStrict({ strict: 'success' }), '', 'pull_request', 'true'), 0);
// The red verdict says it in its own sentence.
{
  const said = Bun.spawnSync(['./scripts/ci/full-status.sh', 'judge'], {
    env: {
      ...process.env,
      NEEDS: JSON.stringify(withStrict({ strict: 'skipped' })),
      MACOS_SMOKE: '',
      EVENT_NAME: 'pull_request',
      FY_STRICT_GUARANTEES_BLOCKING: 'true',
      GITHUB_STEP_SUMMARY: '/dev/null',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  assert.match(said.stdout.toString(), /strict count did not pass \(outcome: skipped\)/u);
}
assert.equal(judge(successful, '', 'pull_request', 'true'), 0);
const darwinSkipped = { ...successful, 'smoke-darwin': { result: 'skipped' } };
assert.equal(judge(darwinSkipped, 'skip'), 0);
assert.equal(judge(darwinSkipped, 'SKIP'), 0);
assert.notEqual(judge({ ...darwinSkipped, compile: { result: 'failure' } }, 'skip'), 0);
assert.equal(judge({ ...successful, 'full-pending': { result: 'skipped' } }, '', 'push'), 0);

for (const result of ['failure', 'cancelled', 'skipped'])
  assert.equal(judge({ ...successful, proof: { result } }), 0, `a ${result} proof job must not change the verdict`);

// ─── Proof reuse on main ──────────────────────────────────────────────────────────────────────────
// The job graph under each `proof` outcome. GitHub runs a job whose `if:` has no status function only when
// every job it needs succeeded (a skipped or failed need skips it), and one that has `!cancelled()` /
// `always()` whatever they did. `Legacy` is the graph before the `proof` job existed, written out, so the
// claim "a proof that proved nothing leaves every job and every gate exactly as it was" is a comparison.
const A =
  "(github.event_name != 'pull_request' || contains(github.event.pull_request.labels.*.name, 'full-ci')) && (github.event.action != 'labeled' || github.event.label.name == 'full-ci') && (github.event.action != 'edited' || github.event.changes.base != null)";
const guard =
  "(github.event.action != 'labeled' || github.event.label.name == 'full-ci') && (github.event.action != 'edited' || github.event.changes.base != null)";
const legacy: Record<string, { needs: string[]; if: string }> = {
  'quick-shards': { needs: [], if: guard },
  quick: { needs: ['quick-shards'], if: `!cancelled() && ${guard}` },
  'int-shards': { needs: [], if: A },
  // The judge also carries the strict count (it reads the quick parts' unit and scripts reports), so it needs `quick-shards` as well.
  int: { needs: ['int-shards', 'quick-shards'], if: `!cancelled() && ${A}` },
  'full-gates': { needs: [], if: A },
  compile: { needs: [], if: A },
  smoke: { needs: ['compile'], if: A },
  sit: { needs: ['compile'], if: A },
  'smoke-darwin': { needs: ['compile'], if: `vars.MACOS_SMOKE != 'skip' && (${A})` },
};
const expensive = Object.keys(legacy);
// Does GitHub start this job? `needs` carries every needed job's result; the model matches the doc'd rule above.
const starts = (condition: string, needsList: string[], github: object, needs: Record<string, unknown>, vars = {}) => {
  const hasStatusFunction = /(^|[^.\w])(always|cancelled|failure|success)\(\)/.test(condition);
  if (!hasStatusFunction && !needsList.every(name => (needs[name] as { result: string }).result === 'success'))
    return false;
  return evaluate(condition, github, needs, vars) === true;
};
type Result = 'success' | 'failure' | 'skipped';
const results: Result[] = ['success', 'failure', 'skipped'];
const combinations = (names: string[]): Record<string, { result: Result; outputs: { run: string } }>[] =>
  names.reduce<Record<string, { result: Result; outputs: { run: string } }>[]>(
    (all, name) =>
      all.flatMap(partial =>
        results.flatMap(result =>
          ['true'].map(run => ({
            ...partial,
            [name]: { result, outputs: { run } },
          })),
        ),
      ),
    [{}],
  );
const events: [string, object][] = [
  ['pull_request opened', event('pull_request', 'opened')],
  ['pull_request labeled full-ci', event('pull_request', 'labeled', ['full-ci'], 'full-ci')],
  ['pull_request synchronize full-ci', event('pull_request', 'synchronize', ['full-ci'])],
  ['pull_request labeled other', event('pull_request', 'labeled', ['full-ci'], 'documentation')],
  ['pull_request retarget', event('pull_request', 'edited', [], '', { base: { ref: { from: 'x' } } })],
  ['pull_request retarget full-ci', event('pull_request', 'edited', ['full-ci'], '', { base: { ref: { from: 'x' } } })],
  ['pull_request retitle', event('pull_request', 'edited', ['full-ci'], '', { title: { from: 'old' } })],
  ['push main', event('push')],
  ['workflow_dispatch', event('workflow_dispatch')],
];
let graphChecks = 0;
for (const name of Object.keys(legacy)) {
  const before = need(legacy[name], `legacy job ${name}`);
  const job = jobOf(ci, name);
  assert.ok(needsList(job).includes('proof'), `${name} must need proof`);
  // `local-proof` is Ready CI's free first job: on every event of this graph (base `main`) it is skipped, which a need with
  // `!cancelled()` and a `success`/`skipped` test reads as no gate at all.
  const others = needsList(job).filter(dependency => dependency !== 'proof' && dependency !== 'local-proof');
  assert.deepEqual(
    [...others].sort(),
    [...before.needs].sort(),
    `${name}: proof (and Ready CI's local-proof) must be the only needs added`,
  );
  for (const [label, github] of events)
    for (const vars of [{}, { MACOS_SMOKE: 'skip' }, { MACOS_SMOKE: 'other' }])
      for (const needs of combinations(others)) {
        // Nothing proved: the proof job failed or was cancelled (no output), or succeeded with `false`.
        for (const proof of [
          { result: 'failure', outputs: {} },
          { result: 'failure', outputs: { proved: 'true', proof: 'https://x' } },
          { result: 'cancelled', outputs: { proved: 'true', proof: 'https://x' } },
          { result: 'success', outputs: { proved: 'true', proof: 'https://x' } }, // continue-on-error: failed, result reads success
          { result: 'success', outputs: { decided: '', proved: 'true', proof: 'https://x' } },
          { result: 'success', outputs: { proved: 'false', proof: '' } },
          { result: 'success', outputs: { proved: '', proof: '' } },
        ]) {
          graphChecks++;
          assert.equal(
            starts(
              need(job.if, `if of ${name}`),
              needsList(job),
              github,
              { ...needs, proof, 'local-proof': { result: 'skipped', outputs: {} } },
              vars,
            ),
            starts(before.if, before.needs, github, needs, vars),
            `${name} on ${label} with proof ${proof.result}/${JSON.stringify(proof.outputs)} must start exactly when it did before the proof job`,
          );
        }
      }
}
for (const [label, github] of events)
  assert.equal(
    evaluate(conditionOf(ci, 'proof'), github),
    evaluate(legacy.quick!.if, github),
    `proof must run on exactly the events that run anything (${label})`,
  );
assert.ok(graphChecks > 1000, 'the graph comparison must have covered the matrix');
// A proved push starts none of the expensive jobs, whatever else is true; every other event is unaffected.
for (const name of expensive) {
  const job = jobOf(ci, name);
  for (const vars of [{}, { MACOS_SMOKE: 'skip' }])
    for (const needs of combinations(needsList(job).filter(dependency => dependency !== 'proof')))
      assert.equal(
        starts(
          need(job.if, `if of ${name}`),
          needsList(job),
          event('push'),
          {
            ...needs,
            'local-proof': { result: 'skipped', outputs: {} },
            proof: { result: 'success', outputs: { decided: 'true', proved: 'true', proof: 'https://x' } },
          },
          vars,
        ),
        false,
        `${name} must not start on a push whose proof was reused`,
      );
}
assert.equal(
  starts(conditionOf(ci, 'full'), needsOf('full'), event('push'), {
    ...successful,
    proof: { result: 'success', outputs: { decided: 'true', proved: 'true', proof: 'https://x' } },
  }),
  true,
  'the verdict still runs when the proof is reused',
);
const fullEnv = need(
  need(
    jobOf(ci, 'full').steps?.find(step => step.name?.startsWith('Judge')),
    'judge step',
  ).env,
  'judge env',
);
assert.equal(fullEnv.PROOF_DECIDED, '${{ needs.proof.outputs.decided }}');
assert.equal(fullEnv.PROOF_REUSED, '${{ needs.proof.outputs.proved }}');
assert.equal(fullEnv.PROOF_URL, '${{ needs.proof.outputs.proof }}');
assert.deepEqual(Object.keys(need(jobOf(ci, 'proof').permissions, 'proof permissions')).sort(), [
  'actions',
  'contents',
  'pull-requests',
  'statuses',
]);

// The proved verdict: a reused proof is a success on a push, skipped jobs and all; it is honoured nowhere else.
const proofUrl = 'https://github.com/fixture/repo/actions/runs/77';
const skippedAll = Object.fromEntries(Object.keys(ci.jobs).map(name => [name, { result: 'skipped', outputs: {} }]));
const reusedNeeds = {
  ...skippedAll,
  // The perf job is never skipped by a proof: it ran on this push, and the verdict needs its success.
  perf: { result: 'success', outputs: {} },
  proof: { result: 'success', outputs: { decided: 'true', proved: 'true', proof: proofUrl } },
};
const judgeProof = (needs: object, env: Record<string, string>, eventName = 'push') => {
  const summaryFile = join(tmpdir(), `ci-proof-summary-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(summaryFile, '');
  const result = Bun.spawnSync(['./scripts/ci/full-status.sh', 'judge'], {
    env: {
      ...process.env,
      NEEDS: JSON.stringify(needs),
      MACOS_SMOKE: 'skip',
      EVENT_NAME: eventName,
      GITHUB_STEP_SUMMARY: summaryFile,
      ...env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const written = readFileSync(summaryFile, 'utf8');
  rmSync(summaryFile);
  return { code: result.exitCode, summary: written, stderr: result.stderr.toString() };
};
{
  const reused = judgeProof(reusedNeeds, { PROOF_DECIDED: 'true', PROOF_REUSED: 'true', PROOF_URL: proofUrl });
  assert.equal(reused.code, 0, 'a reused proof on a push is a success');
  assert.ok(reused.summary.includes(proofUrl), 'the summary shows the proof it relied on');
  // Not proved: the very same skipped graph is a failure, as it always was.
  assert.notEqual(
    judgeProof(reusedNeeds, { PROOF_REUSED: 'false' }).code,
    0,
    'all-skipped is no proof without a reused one',
  );
  assert.notEqual(judgeProof(reusedNeeds, { PROOF_REUSED: '' }).code, 0);
  assert.notEqual(judgeProof(reusedNeeds, {}).code, 0);
  // An unsealed decision (the proof job died after writing proved=true) is no proof, whatever else is true.
  for (const decided of ['', 'false'])
    assert.notEqual(
      judgeProof(reusedNeeds, { PROOF_DECIDED: decided, PROOF_REUSED: 'true', PROOF_URL: proofUrl }).code,
      0,
      `an unsealed decision (${JSON.stringify(decided)}) cannot reuse a proof`,
    );
  // Only a push, and only with a URL to show.
  for (const eventName of ['pull_request', 'workflow_dispatch'])
    assert.notEqual(
      judgeProof(reusedNeeds, { PROOF_DECIDED: 'true', PROOF_REUSED: 'true', PROOF_URL: proofUrl }, eventName).code,
      0,
      `${eventName} cannot reuse a proof`,
    );
  assert.notEqual(
    judgeProof(reusedNeeds, { PROOF_DECIDED: 'true', PROOF_REUSED: 'true', PROOF_URL: '' }).code,
    0,
    'a reused proof needs its URL',
  );
  // A job that failed or was cancelled is never excused by a proof.
  for (const result of ['failure', 'cancelled'])
    assert.notEqual(
      judgeProof(
        { ...reusedNeeds, int: { result } },
        { PROOF_DECIDED: 'true', PROOF_REUSED: 'true', PROOF_URL: proofUrl },
      ).code,
      0,
      `a ${result} job beside a reused proof is a failure`,
    );
  // A reused proof never covers perf: the perf job runs on every push to main and its success is required. Skipped
  // means ZERO attempts ran (a pass by omission), failed or cancelled means the budget was missed.
  for (const result of ['failure', 'cancelled', 'skipped'])
    assert.notEqual(
      judgeProof(
        { ...reusedNeeds, perf: { result, outputs: {} } },
        { PROOF_DECIDED: 'true', PROOF_REUSED: 'true', PROOF_URL: proofUrl },
      ).code,
      0,
      `a ${result} perf job beside a reused proof must fail main`,
    );
  const { perf: _noPerf, ...reusedWithoutPerf } = reusedNeeds;
  assert.notEqual(
    judgeProof(reusedWithoutPerf, { PROOF_DECIDED: 'true', PROOF_REUSED: 'true', PROOF_URL: proofUrl }).code,
    0,
    'a reused proof with no perf result at all is no proof',
  );
  // Without a reused proof the ordinary full graph still passes on a push.
  assert.equal(judgeProof(successful, { PROOF_REUSED: 'false' }).code, 0);
  assert.equal(
    judgeProof({ ...successful, proof: { result: 'success', outputs: { proved: 'false' } } }, { PROOF_REUSED: 'false' })
      .code,
    0,
  );
}

// ─── Perf is never reused ─────────────────────────────────────────────────────────────────────────
// Lead ruling 2026-11-16: perf is report-only on a PR and BLOCKING on main. An advisory PR run is no proof of main's
// perf, so a sealed proof must neither skip the perf job nor excuse its result. The case this pins: a full-ci PR goes
// over a perf budget (reported, exit 0, Full CI green and stamped with its tree), merges, and the identical-tree push
// to main reuses that proof - the perf job still runs there and its failure fails main.
{
  const reuse = { PROOF_DECIDED: 'true', PROOF_REUSED: 'true', PROOF_URL: proofUrl };
  const sealed = { result: 'success', outputs: { decided: 'true', proved: 'true', proof: proofUrl } };
  const perfJob = jobOf(ci, 'perf');
  // What the perf scope job answers on an event: the workflow's own events other than a scopable pull request get
  // `run: true` from scripts/ci/perf-scope-gate.sh (pinned in scripts/ci/perf-scope.test.ts); a scopable one may say
  // 'false' (nothing reached), so the "starts exactly when Quick does" claim below is for the answers that are not 'false'.
  const scopeAnswer = (_github: object) => ({ result: 'success', outputs: { run: 'true' } });
  assert.ok(!needsList(perfJob).includes('proof'), 'perf must not depend on the proof job');
  assert.ok(!needsList(jobOf(ci, 'perf-scope')).includes('proof'), 'the perf scope must not depend on the proof job');
  assert.ok(!/needs\.proof/.test(conditionOf(ci, 'perf')), 'perf must not read the proof decision');
  for (const [label, github] of events)
    for (const proof of [
      sealed,
      { result: 'success', outputs: { proved: 'false' } },
      { result: 'failure', outputs: {} },
    ])
      assert.equal(
        starts(conditionOf(ci, 'perf'), needsList(perfJob), github, { proof, 'perf-scope': scopeAnswer(github) }, {}),
        evaluate(legacy.quick!.if, github) === true,
        `perf must start on ${label} exactly when Quick's event guard says so, whatever the proof (${proof.result})`,
      );
  for (const [label, github] of events) {
    const quickStarts = evaluate(legacy.quick!.if, github) === true;
    const perfStarts = (answer: { result: string; outputs: { run?: string } }) =>
      starts(conditionOf(ci, 'perf'), needsList(perfJob), github, { 'perf-scope': answer }, {});
    assert.equal(
      perfStarts({ result: 'success', outputs: { run: 'false' } }),
      false,
      `perf ran on ${label} though the scope proved no perf test is reached`,
    );
    for (const answer of [
      { result: 'success', outputs: { run: 'true' } },
      { result: 'success', outputs: { run: '' } },
      { result: 'success', outputs: {} },
      { result: 'failure', outputs: {} },
      { result: 'failure', outputs: { run: 'false' } },
      { result: 'skipped', outputs: {} },
    ])
      assert.equal(
        perfStarts(answer),
        quickStarts && answer.outputs.run !== 'false',
        `perf on ${label} with a perf scope that ${answer.result} and said ${JSON.stringify(answer.outputs)}`,
      );
  }
  // 1. The pull request: the over-budget perf job is advisory, Full CI passes and records the tree.
  assert.equal(
    judge({ ...successful, perf: { result: 'failure' } }),
    0,
    'advisory PR perf failure must not fail Full CI',
  );
  // 2. The identical-tree push to main: perf runs (above) beside the reused proof, and its failure fails main.
  assert.equal(
    judgeProof({ ...reusedNeeds, perf: { result: 'failure', outputs: {} } }, reuse).code,
    1,
    'advisory PR perf failure, identical-tree push with proof reuse: the perf failure must fail main',
  );
  assert.equal(judgeProof(reusedNeeds, reuse).code, 0, 'the same push with a passing perf job reuses the proof');
}

// ─── The proof job is an optimisation, never a gate ───────────────────────────────────────────────
// GitHub semantics relied on (https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idcontinue-on-error):
// a job with `continue-on-error: true` that fails does not fail the workflow run, and `needs.<job>.result` reads
// `success`. So (1) the workflow conclusion is modelled below as "red iff a job WITHOUT continue-on-error failed",
// and (2) `result` is useless as a signal; the `decided` output, written only by the last step under `success()`,
// is the one the consumers read (asserted through every `if:` and the verdict env above).
{
  const proofJob = jobOf(ci, 'proof');
  assert.equal(proofJob['continue-on-error'], true, 'a failed proof job must not fail the CI workflow (Release)');
  const steps = need(proofJob.steps, 'proof steps');
  const last = need(steps[steps.length - 1], 'last proof step');
  assert.equal(last.id, 'seal', 'the sealing step must be the last step');
  assert.equal(last.if, '${{ success() }}', 'the seal runs only when every earlier step succeeded');
  assert.equal(need(proofJob.outputs, 'proof outputs').decided, '${{ steps.seal.outputs.decided }}');
  assert.deepEqual(
    steps.filter(step => step.id !== undefined && step.id !== 'seal' && step.id !== 'decide').map(step => step.id),
    [],
    'nothing but decide and seal may write the proof outputs',
  );
  const workflowRed = (outcomes: Record<string, 'success' | 'failure' | 'cancelled' | 'skipped'>) =>
    Object.entries(outcomes).some(
      ([name, outcome]) => outcome === 'failure' && jobOf(ci, name)['continue-on-error'] !== true,
    );
  const allGreen = Object.fromEntries(Object.keys(ci.jobs).map(name => [name, 'success'] as const));
  assert.equal(workflowRed(allGreen), false);
  assert.equal(
    workflowRed({ ...allGreen, proof: 'failure' }),
    false,
    'proof failing alone must keep the workflow green',
  );
  assert.equal(workflowRed({ ...allGreen, proof: 'failure', int: 'failure' }), true, 'other failures still fail it');
  assert.equal(workflowRed({ ...allGreen, quick: 'failure' }), true);
  // A failed proof leaves the expensive jobs running (decided empty), so the old gates judge the tree as before.
  assert.equal(
    judge({ ...successful, proof: { result: 'success', outputs: { proved: 'true', proof: proofUrl } } }, '', 'push'),
    0,
    'a failed proof with the full set green keeps the verdict green',
  );
  assert.notEqual(
    judge({ ...successful, int: { result: 'failure' }, proof: { result: 'success', outputs: { proved: 'true' } } }),
    0,
    'a failed proof never excuses a failed gate',
  );
}

// ─── GitHub CI runs only for the last train (base rebuild/5.0-after) ──────────────────────────────
// Owner, 2026-12-21 (task I39): a pull request into `main` runs what it always ran; into `rebuild/5.0-after` ONLY the train head
// (`train/*`) runs anything (the full set); every other pull request into `rebuild/5.0-after` - the `ready` and `full-ci`
// labels included - starts NO job, because it is proved on the test servers (docs/standards/ci-cd). The Ready CI jobs are
// therefore unreachable on GitHub and kept only until their removal. Each row below is an event, and the assertion is the exact
// set of jobs GitHub would start for it, resolved in dependency order against the workflow's own `if:` expressions.
{
  type Outcome = { result: string; outputs: Record<string, string> };
  const jobsThatStart = (github: object, vars = {}): string[] => {
    const results: Record<string, Outcome> = {};
    const pending = new Set(Object.keys(ci.jobs));
    while (pending.size > 0) {
      const ready = [...pending].filter(name =>
        needsList(jobOf(ci, name)).every(dependency => !pending.has(dependency)),
      );
      if (ready.length === 0) throw new Error('ci fixture: the job graph has a cycle');
      for (const name of ready) {
        pending.delete(name);
        const job = jobOf(ci, name);
        results[name] = {
          result: starts(need(job.if, `if of ${name}`), needsList(job), github, results, vars) ? 'success' : 'skipped',
          outputs: {},
        };
      }
    }
    return Object.entries(results)
      .filter(([, outcome]) => outcome.result === 'success')
      .map(([name]) => name)
      .sort();
  };
  const pr = (action: string, labels: string[] = [], label = '', changes: object = {}, head = 'feature/y') =>
    event('pull_request', action, labels, label, changes, AFTER, head);
  const mainPr = (action: string, labels: string[] = [], label = '', head = 'feature/y') =>
    event('pull_request', action, labels, label, {}, 'main', head);
  const retargeted = { base: { ref: { from: 'main' } } };
  const readyRun = ['counters', 'local-proof', 'proof', 'quick', 'quick-shards', 'ready', 'ready-pending', 'static'];
  const fullRun = Object.keys(ci.jobs)
    .filter(name => !readyJobs.includes(name))
    .sort();
  const none: string[] = [];

  // A member pull request (a head that is not `train/*`) into rebuild/5.0-after starts NO job, whatever its action or labels.
  assert.deepEqual(
    readyRun.filter(name => !(name in ci.jobs)),
    [],
    'every Ready CI job exists',
  );
  assert.ok(!fullRun.includes('perf') === false, 'the full set has perf');
  assert.ok(!readyRun.includes('perf'), 'Ready CI runs no perf');
  for (const labels of [[], ['ready'], ['full-ci'], ['full-ci', 'ready']])
    for (const action of ['opened', 'reopened', 'synchronize', 'edited'])
      assert.deepEqual(
        jobsThatStart(pr(action, labels, '', action === 'edited' ? retargeted : {})),
        none,
        `a member ${action} with ${JSON.stringify(labels)} starts no job at all`,
      );
  for (const label of ['ready', 'full-ci'])
    assert.deepEqual(jobsThatStart(pr('labeled', [label], label)), none, `labeled ${label} on a member starts nothing`);
  assert.deepEqual(
    jobsThatStart(pr('edited', ['ready'], '', { title: { from: 'old' } })),
    none,
    'a retitle starts nothing',
  );
  // Every other label is the unrelated-label shape: no job, its own group, nothing cancelled.
  for (const other of ['reviewing', 'train', 'train-ejected', 'train-now', 'hotfix'])
    for (const labels of [[other], ['ready', other]]) {
      const github = pr('labeled', labels, other);
      assert.deepEqual(jobsThatStart(github), none, `labeled ${other} starts nothing`);
      assert.equal(evaluate(groupOf(ci), github), 123, `labeled ${other} has a group of its own`);
      assert.equal(evaluate(ci.concurrency['cancel-in-progress'], github), false, `labeled ${other} cancels nothing`);
    }
  // A train head is the full set, with or without its labels yet; adding `train` to it runs nothing.
  for (const [action, labels] of [
    ['opened', []],
    ['synchronize', []],
    ['reopened', ['train']],
    ['synchronize', ['full-ci', 'train']],
    ['labeled', ['full-ci', 'train']],
  ] as [string, string[]][])
    assert.deepEqual(
      jobsThatStart(pr(action, labels, action === 'labeled' ? 'full-ci' : '', {}, 'train/12')),
      fullRun,
      `a train head runs the full set on ${action} with ${JSON.stringify(labels)}`,
    );
  assert.deepEqual(jobsThatStart(pr('labeled', ['full-ci', 'train'], 'train', {}, 'train/12')), ['train-verdict']);
  assert.deepEqual(jobsThatStart(pr('labeled', ['train'], 'train', {}, 'train/12')), ['train-verdict']);
  assert.equal(evaluate(groupOf(ci), pr('labeled', ['train'], 'train', {}, 'train/12')), 123);
  assert.equal(
    evaluate(ci.concurrency['cancel-in-progress'], pr('labeled', ['train'], 'train', {}, 'train/12')),
    false,
  );
  assert.equal(jobOf(ci, 'train-verdict')['runs-on'], 'ubuntu-latest');
  // `full-ci` no longer overrides on a member: it is proved on the test servers. The train head is the one full run.
  assert.deepEqual(jobsThatStart(pr('synchronize', ['full-ci', 'ready'])), none, 'a member with full-ci runs nothing');
  assert.equal(
    evaluate(groupOf(ci), pr('labeled', ['full-ci', 'ready'], 'ready')),
    123,
    'and cancels no running full set',
  );
  // `ready` on a pull request into main (or any other base) has NO effect; main keeps today's graph exactly.
  const mainToday = ['counters', 'full-pending', 'perf', 'perf-scope', 'proof', 'quick', 'quick-shards', 'static'];
  assert.deepEqual(jobsThatStart(mainPr('labeled', ['ready'], 'ready')), none, 'ready on a main PR has no effect');
  assert.equal(evaluate(groupOf(ci), mainPr('labeled', ['ready'], 'ready')), 123, 'ready on a main PR cancels nothing');
  assert.deepEqual(jobsThatStart(mainPr('opened')), mainToday, 'a main pull request runs what it always ran');
  assert.deepEqual(
    jobsThatStart(mainPr('synchronize', ['ready'])),
    mainToday,
    'ready on a main PR is no drop and no run',
  );
  assert.deepEqual(
    jobsThatStart(mainPr('opened', [], '', 'train/12')),
    mainToday,
    'a train/* head into main is a main PR',
  );
  for (const eventName of ['push', 'workflow_dispatch'])
    assert.ok(
      !jobsThatStart(event(eventName)).some(name => readyJobs.includes(name)),
      `${eventName} runs no Ready CI job`,
    );
  // The labels that act, and the concurrency group they share: the run for an old head is superseded by a new one.
  assert.equal(evaluate(groupOf(ci), pr('labeled', ['ready'], 'ready')), 'pr-42');
  assert.equal(evaluate(ci.concurrency['cancel-in-progress'], pr('labeled', ['ready'], 'ready')), true);
  assert.equal(evaluate(groupOf(ci), pr('synchronize', ['ready'])), 'drop-42', 'drop-only pushes have their own group');
  assert.equal(evaluate(ci.concurrency['cancel-in-progress'], pr('synchronize', ['ready'])), false);
  assert.notEqual(
    evaluate(groupOf(ci), pr('synchronize', ['ready'])),
    evaluate(groupOf(ci), pr('labeled', ['full-ci'], 'full-ci')),
    'late drop and full-ci runs cannot cancel each other in either arrival order',
  );
  assert.equal(evaluate(groupOf(ci), pr('labeled', ['full-ci'], 'full-ci')), 'pr-42');
  // Quick, Static and the counters start only after a local proof was found, or when it did not apply.
  for (const name of ['quick', 'quick-shards', 'static', 'counters'])
    for (const [result, expected] of [
      ['success', true],
      ['skipped', true],
      ['failure', false],
      ['cancelled', false],
    ] as const)
      assert.equal(
        evaluate(conditionOf(ci, name), pr('opened', [], '', {}, 'train/12'), {
          ...successful,
          'local-proof': { result },
        }),
        expected,
        `${name} with local-proof ${result}`,
      );
  assert.deepEqual(needsOf('ready').sort(), ['counters', 'local-proof', 'quick', 'ready-pending', 'static']);
  assert.equal(jobOf(ci, 'local-proof')['runs-on'], 'ubuntu-latest', 'the local proof check is free: GitHub runner');
  assert.deepEqual(jobOf(ci, 'local-proof').permissions, { contents: 'read' });
  // A train head is FULL for the scope even before its `full-ci` label lands; a member keeps its own labels.
  const scopeLabels = need(jobOf(ci, 'quick').env?.FY_SCOPE_LABELS, 'FY_SCOPE_LABELS');
  assert.equal(evaluate(scopeLabels, pr('opened', [], '', {}, 'train/12')), '["full-ci"]');
  assert.equal(evaluate(scopeLabels, pr('labeled', ['ready'], 'ready')), '["ready"]');
  assert.equal(evaluate(scopeLabels, mainPr('opened', ['x'], '', 'train/12')), '["x"]');
  const perfLabels = need(jobOf(ci, 'perf-scope').env?.FY_SCOPE_LABELS, 'perf scope labels');
  assert.equal(evaluate(perfLabels, pr('opened', [], '', {}, 'train/12')), '["full-ci"]');
  assert.equal(evaluate(perfLabels, pr('opened', ['train'], '', {}, 'train/12')), '["full-ci"]');
  assert.equal(evaluate(perfLabels, mainPr('opened', ['x'], '', 'train/12')), '["x"]');
  // Perf on a train head: report-only until the ONE switch is flipped; a member and main never change.
  assert.equal(
    ci.env?.FY_TRAIN_PERF_BLOCKING,
    'false',
    'perf on a train head stays report-only until PR 1a/1b/1c merge',
  );
  const reportOnly = need(
    jobOf(ci, 'perf').steps?.find(step => step.name === 'Run the perf tier')?.env?.FY_PERF_REPORT_ONLY,
    'perf step env',
  );
  for (const [switchValue, github, expected] of [
    ['false', pr('opened', [], '', {}, 'train/12'), true],
    ['true', pr('opened', [], '', {}, 'train/12'), false],
    ['true', pr('labeled', ['full-ci'], 'full-ci'), true],
    ['true', mainPr('opened', [], '', 'train/12'), true],
    ['true', event('push'), false],
  ] as [string, object, boolean][])
    assert.equal(evaluate(reportOnly, github, {}, {}, {}, { FY_TRAIN_PERF_BLOCKING: switchValue }), expected);

  // The statuses, through the real scripts with every GitHub write printed instead of made.
  const dry = (script: string, args: string[], values: Record<string, string>) => {
    const run = Bun.spawnSync([script, ...args], {
      env: {
        ...process.env,
        FY_STATUS_DRY_RUN: '1',
        GITHUB_STEP_SUMMARY: '/dev/null',
        GITHUB_REPOSITORY: 'fixture/repo',
        GITHUB_RUN_ID: '1',
        HEAD_SHA: 'tested-head',
        PR_NUMBER: '42',
        MACOS_SMOKE: '',
        EVENT_NAME: 'pull_request',
        ...values,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { code: run.exitCode, out: run.stdout.toString() };
  };
  const posts = (out: string) => out.split('\n').filter(line => line.startsWith('POST '));
  const contexts = (out: string) => posts(out).map(line => line.split(' ').slice(1, 4).join(' '));
  const trainHead = {
    HEAD_REF: 'train/12',
    BASE_REF: AFTER,
    PR_LABELS: '["full-ci","train"]',
    LAST_COMMIT_SUBJECT: 'chore(train): manifest',
  };
  const fullStatus = (mode: string, needs: object, values: Record<string, string>) =>
    dry('./scripts/ci/full-status.sh', [mode], { NEEDS: JSON.stringify(needs), ...values });
  const failedInt = { ...successful, int: { result: 'failure' } };
  // `Train CI` rides beside `Full CI` on a real train head ONLY.
  assert.deepEqual(contexts(fullStatus('verdict', successful, trainHead).out), ['Full CI success', 'Train CI success']);
  assert.deepEqual(contexts(fullStatus('verdict', failedInt, trainHead).out), ['Full CI failure', 'Train CI failure']);
  assert.deepEqual(contexts(fullStatus('pending', {}, trainHead).out), ['Full CI pending', 'Train CI pending']);
  for (const [why, values] of [
    ['a member with a manual full-ci run', { ...trainHead, HEAD_REF: 'feature/y', PR_LABELS: '["full-ci"]' }],
    ['a train/* head without the train label', { ...trainHead, PR_LABELS: '["full-ci"]' }],
    ['a train/* head whose last commit is not the manifest', { ...trainHead, LAST_COMMIT_SUBJECT: 'fix: x' }],
    ['a branch that only carries the label and the subject', { ...trainHead, HEAD_REF: 'feature/y' }],
    ['a train/* head into main', { ...trainHead, BASE_REF: 'main' }],
  ] as [string, Record<string, string>][]) {
    assert.deepEqual(
      contexts(fullStatus('verdict', successful, values).out),
      ['Full CI success'],
      `${why}: Full CI only`,
    );
    assert.deepEqual(
      contexts(fullStatus('pending', {}, values).out),
      ['Full CI pending'],
      `${why}: Full CI pending only`,
    );
  }
  // A red train keeps `full-ci` (the cutter's fix pushes rerun the full set); a red member still loses it.
  assert.ok(
    !fullStatus('verdict', failedInt, trainHead).out.includes('REMOVE label full-ci'),
    'a red train head keeps full-ci',
  );
  assert.ok(
    !fullStatus('verdict', { ...successful, smoke: { result: 'cancelled' } }, trainHead).out.includes('REMOVE label'),
    'a cancelled job on a train head keeps full-ci too',
  );
  assert.ok(
    fullStatus('verdict', failedInt, { ...trainHead, HEAD_REF: 'feature/y', PR_LABELS: '["full-ci"]' }).out.includes(
      'REMOVE label full-ci',
    ),
    'a red member loses full-ci as before',
  );
  for (const base of ['main', 'release/x'])
    assert.ok(fullStatus('verdict', failedInt, { ...trainHead, BASE_REF: base }).out.includes('REMOVE label full-ci'));
  // Perf blocks the verdict on a train head only once the switch says so.
  const perfDown = { ...successful, perf: { result: 'failure' } };
  assert.equal(
    fullStatus('judge', perfDown, { PERF_BLOCKING: 'false' }).code,
    0,
    'report-only perf cannot fail a train',
  );
  assert.equal(fullStatus('judge', perfDown, { PERF_BLOCKING: '' }).code, 0);
  assert.notEqual(fullStatus('judge', perfDown, { PERF_BLOCKING: 'true' }).code, 0, 'blocking perf fails a train');
  assert.equal(fullStatus('judge', successful, { PERF_BLOCKING: 'true' }).code, 0);

  // `Ready CI`: pending, drop, and the verdict (with the checker's own sentence when the proof is missing).
  const readyStatus = (mode: string, needs: object, values: Record<string, string> = {}) =>
    dry('./scripts/ci/ready-status.sh', [mode], { NEEDS: JSON.stringify(needs), ...values });
  const green = {
    'local-proof': { result: 'success' },
    quick: { result: 'success' },
    static: { result: 'success' },
    counters: { result: 'success' },
  };
  assert.deepEqual(contexts(readyStatus('pending', {}).out), ['Ready CI pending']);
  const dropped = readyStatus('drop', {});
  assert.ok(dropped.out.includes('REMOVE label ready'));
  assert.ok(dropped.out.includes('POST Ready CI pending — pushed after ready: re-review, then re-add ready'));
  for (const values of [
    { FY_STATUS_CURRENT_HEAD: 'newer-head' },
    { FY_STATUS_NEWER_REVIEW: 'true' },
    { FY_STATUS_CURRENT_HEAD: 'newer-head', FY_STATUS_NEWER_REVIEW: 'true' },
  ] as Record<string, string>[]) {
    const stale = readyStatus('drop', {}, values);
    assert.equal(stale.code, 0);
    assert.ok(!stale.out.includes('REMOVE label'));
    assert.deepEqual(posts(stale.out), [], 'delayed drops preserve a newer review and its verdict');
  }
  assert.deepEqual(contexts(readyStatus('verdict', green).out), ['Ready CI success']);
  assert.equal(readyStatus('verdict', green).code, 0);
  assert.equal(readyStatus('judge', green).code, 0);
  for (const name of Object.keys(green))
    for (const result of ['failure', 'skipped', 'cancelled']) {
      const judged = readyStatus('judge', { ...green, [name]: { result } });
      assert.notEqual(judged.code, 0, `${name} ${result} must not pass Ready CI`);
    }
  const line = 'no local proof for tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904: run task ci:prove and push';
  assert.ok(line.length <= 140, 'the failure sentence fits a status description');
  const noProof = readyStatus(
    'verdict',
    { ...green, 'local-proof': { result: 'failure' }, quick: { result: 'skipped' }, static: { result: 'skipped' } },
    { LOCAL_PROOF_LINE: line },
  );
  assert.equal(noProof.code, 1);
  assert.deepEqual(posts(noProof.out), [`POST Ready CI failure — ${line}`], 'the status says the one command to run');
  assert.deepEqual(contexts(readyStatus('verdict', { ...green, quick: { result: 'failure' } }).out), [
    'Ready CI failure',
  ]);
  // A run cancelled by a newer one for the same head says nothing; a cancel nobody replaced is a failure.
  const cancelled = { ...green, quick: { result: 'cancelled' } };
  assert.deepEqual(posts(readyStatus('verdict', cancelled, { FY_STATUS_NEWER_RUN: 'true' }).out), []);
  assert.deepEqual(contexts(readyStatus('verdict', cancelled, { FY_STATUS_NEWER_RUN: 'false' }).out), [
    'Ready CI failure',
  ]);
}

const temporary = mkdtempSync(join(tmpdir(), 'ci-parts-'));
try {
  // Quick's format part runs treefmt in a scratch snapshot that has no `node_modules`. Every workspace tool
  // treefmt runs from there (nix/fmt.nix) must be linked into that snapshot, or Quick fails in CI with exit 127
  // (#1525 made Biome the formatter) instead of here.
  const formatters = new Set(
    [...readFileSync('nix/fmt.nix', 'utf8').matchAll(/\.\/node_modules\/\.bin\/([\w-]+)/g)].map(match => match[1]),
  );
  assert.ok(formatters.size > 0, 'nix/fmt.nix runs no workspace tool: the snapshot link contract below is stale');
  const quickPart = readFileSync('scripts/ci/quick-part.sh', 'utf8');
  for (const tool of formatters)
    assert.ok(
      quickPart.includes(`"\${snapshot}/node_modules/.bin/${tool}"`),
      `Quick's format snapshot must link node_modules/.bin/${tool}, which nix/fmt.nix runs`,
    );

  // Exercise the actual side-effect decisions against a fake GitHub CLI; never write to GitHub.
  const gh = join(temporary, 'gh');
  writeFileSync(
    gh,
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >>"$CI_STATUS_CALLS"
# The real CLI refuses this before making any request. Return raw paginated
# pages below, so the scripts must run their own standalone jq filters.
slurp=false
filter=false
for arg in "$@"; do
  case "$arg" in
    --slurp) slurp=true ;;
    --jq|--jq=*|-q) filter=true ;;
  esac
done
if [[ $slurp == true && $filter == true ]]; then
  echo 'gh: --slurp cannot be combined with --jq' >&2
  exit 1
fi
case "$*" in
*'/pulls/'*)
  if [[ -n \${CI_HEAD_AFTER_DELETE:-} && -e $CI_DROP_MARKER ]]; then
    printf '%s\\n' "$CI_HEAD_AFTER_DELETE"
  else
    printf '%s\\n' "$CI_CURRENT_HEAD"
  fi ;;
*'/issues/'*'/events?'*)
  if [[ \${CI_REVIEW_DURING_DELETE:-} == true && -e $CI_DROP_MARKER ]]; then
    printf '%s\\n' "$CI_REVIEW_EVENTS"
  else
    printf '%s\\n' "$CI_ISSUE_EVENTS"
  fi ;;
*'--method DELETE '*'/labels/ready'*)
  rm -f "$CI_READY_MARKER"
  touch "$CI_DROP_MARKER" ;;
*'--method POST '*'/labels -f labels[]=ready'*) touch "$CI_READY_MARKER" ;;
*'/labels --jq [.[].name]'*)
  [[ \${CI_FAIL_LOOKUP:-} != labels ]] || exit 1
  printf '%s\\n' '["train","full-ci"]' ;;
*'/commits/'*'/statuses?'*) printf '%s\\n' "$CI_SAVED_STATUSES" ;;
*'/commits/'*)
  [[ \${CI_FAIL_LOOKUP:-} != commit ]] || exit 1
  printf '%s\\n' 'chore(train): manifest' ;;
*'/actions/runs/17/jobs?'*)
  if [[ \${CI_WAIT_ONCE:-} == true && ! -e $CI_WAIT_MARKER ]]; then
    printf '%s\\n' '[{"jobs":[{"name":"Full CI","status":"in_progress"}]}]'
  else
    printf '%s\\n' "$CI_JOB_PAGES"
  fi ;;
*'/actions/runs/17'*) printf '%s\\n' "$CI_SOURCE_RUN" ;;
*'/actions/runs/16'*) printf '%s\\n' "$CI_MEMBER_RUN" ;;
*'/actions/runs?'*) printf '%s\\n' "$CI_NEWER_RUN" ;;
*'/labels --jq'*) printf '%s\\n' true ;;
esac
`,
  );
  chmodSync(gh, 0o755);
  const invalidArgs = Bun.spawnSync(
    [gh, 'api', '--paginate', '--slurp', 'repos/fixture/repo/issues/42/events', '--jq', '.'],
    {
      env: { ...process.env, CI_STATUS_CALLS: join(temporary, 'invalid-argv') },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  assert.notEqual(invalidArgs.exitCode, 0, 'the fake must reject the real CLI’s unsupported flag combination');
  assert.ok(invalidArgs.stderr.toString().includes('--slurp cannot be combined with --jq'));
  const failed = { ...successful, int: { result: 'failure' } };
  const statusCalls = (needs: object, currentHead = 'tested-head', eventName = 'pull_request', newerRun = false) => {
    const calls = join(temporary, 'gh-calls');
    writeFileSync(calls, '');
    const result = Bun.spawnSync(['./scripts/ci/full-status.sh', 'verdict'], {
      env: {
        ...process.env,
        PATH: `${temporary}:${process.env.PATH}`,
        NEEDS: JSON.stringify(needs),
        EVENT_NAME: eventName,
        CI_NEWER_RUN: String(newerRun),
        GITHUB_WORKFLOW: 'CI',
        PR_NUMBER: '42',
        HEAD_SHA: 'tested-head',
        CI_CURRENT_HEAD: currentHead,
        CI_STATUS_CALLS: calls,
        GITHUB_REPOSITORY: 'fixture/repo',
        GITHUB_RUN_ID: '1',
        GITHUB_STEP_SUMMARY: '/dev/null',
        MACOS_SMOKE: '',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { code: result.exitCode, calls: readFileSync(calls, 'utf8') };
  };
  assert.ok(statusCalls(failed).calls.includes('--method DELETE repos/fixture/repo/issues/42/labels/full-ci'));
  // A job cancelled while the PR head is still the tested SHA is a timeout or a manual cancel: a real failure.
  assert.ok(statusCalls({ ...failed, smoke: { result: 'cancelled' } }).calls.includes('--method DELETE'));
  assert.ok(statusCalls({ ...successful, int: { result: 'cancelled' } }).calls.includes('--method DELETE'));
  // A superseding push changes the head, so neither failed nor cancelled jobs touch the new head's label.
  assert.ok(!statusCalls(failed, 'newer-head').calls.includes('--method DELETE'));
  assert.ok(
    !statusCalls({ ...successful, int: { result: 'cancelled' } }, 'newer-head').calls.includes('--method DELETE'),
  );
  // Re-adding full-ci on the SAME head cancels the old run: its cancelled job is ignored when a newer run
  // exists for this head SHA, so the label that was just re-added stays. A real failure still counts.
  const cancelledNeeds = { ...successful, int: { result: 'cancelled' } };
  assert.ok(!statusCalls(cancelledNeeds, 'tested-head', 'pull_request', true).calls.includes('--method DELETE'));
  assert.ok(
    statusCalls(cancelledNeeds, 'tested-head', 'pull_request', true).calls.includes(
      'actions/runs?head_sha=tested-head',
    ),
  );
  assert.ok(statusCalls(failed, 'tested-head', 'pull_request', true).calls.includes('--method DELETE'));
  assert.ok(statusCalls(cancelledNeeds, 'tested-head', 'pull_request', false).calls.includes('--method DELETE'));
  // `Full CI` is posted by a pull request's own run only: main and a dispatch on a PR branch only exit with the
  // verdict, so a late green dispatch can never replace a red pull_request status on the head.
  for (const eventName of ['push', 'workflow_dispatch']) {
    for (const needs of [successful, failed]) {
      const posted = statusCalls(needs, 'tested-head', eventName);
      assert.ok(!posted.calls.includes('/statuses/'), `${eventName} must not post a Full CI status`);
      assert.ok(!posted.calls.includes('--method'), `${eventName} must not write to GitHub at all`);
      assert.equal(posted.code, needs === successful ? 0 : 1);
    }
  }
  assert.ok(statusCalls(successful).calls.includes('repos/fixture/repo/statuses/tested-head'));
  // WHAT was proved: a pull request's success names the tree its checkout holds (the merge commit's tree, which is
  // what every job tested), within the 140 characters a status description allows. Red recovery needs that tree too.
  {
    const tree = new TextDecoder().decode(Bun.spawnSync(['git', 'rev-parse', 'HEAD^{tree}']).stdout).trim();
    assert.match(tree, /^[0-9a-f]{40}$/);
    const description = (calls: string) => calls.match(/description=(.*?) -f target_url/)?.[1] ?? '';
    const proved = description(statusCalls(successful).calls);
    assert.equal(proved, `quick checks and the full set passed on this commit; tree ${tree}`);
    assert.ok(proved.length <= 140, 'a status description is at most 140 characters');
    const red = description(statusCalls(failed).calls);
    assert.equal(red, `one or more checks in the full set did not succeed; tree ${tree}`);
    assert.ok(red.length <= 140);
    assert.equal(
      description(statusCalls({ ...successful, int: { result: 'skipped' } }).calls),
      `one or more checks in the full set did not succeed; tree ${tree}`,
    );
    // Only the strict count red (the judge itself green): its own sentence, and still within a status description with the tree.
    for (const outcome of ['failure', 'skipped', 'cancelled', '']) {
      const strictOnly = description(
        statusCalls({ ...successful, int: { result: 'success', outputs: { strict: outcome } } }).calls,
      );
      assert.equal(
        strictOnly,
        `the strict count did not pass (outcome: ${outcome === '' ? 'missing' : outcome}); it is a step of Integration Tests; tree ${tree}`,
      );
      assert.ok(strictOnly.length <= 140, 'the strict sentence and the tree fit a status description');
    }
    // A FAILED count says so even when the judge (and another job) is red too: the judge turns red with it, and the general sentence must not hide it.
    assert.equal(
      description(
        statusCalls({
          ...successful,
          quick: { result: 'failure' },
          int: { result: 'failure', outputs: { strict: 'failure' } },
        }).calls,
      ),
      `the strict count did not pass (outcome: failure); it is a step of Integration Tests; tree ${tree}`,
    );
    // A count that never ran (skipped behind a red job) is not named: the general sentence stays.
    assert.equal(
      description(statusCalls({ ...successful, int: { result: 'failure', outputs: { strict: 'skipped' } } }).calls),
      `one or more checks in the full set did not succeed; tree ${tree}`,
    );
  }
  // Skipped jobs alone are not a failure of this proof.
  assert.ok(!statusCalls({ ...successful, int: { result: 'skipped' } }).calls.includes('--method DELETE'));
  assert.equal(statusCalls(successful).code, 0);

  const sourceUrl = 'https://github.com/fixture/repo/actions/runs/17';
  const testedTree = Bun.spawnSync(['git', 'rev-parse', 'HEAD^{tree}']).stdout.toString().trim();
  const savedStatus = (state: string, extra: object = {}) => ({
    context: 'Full CI',
    state,
    description: `saved verdict; tree ${testedTree}`,
    target_url: sourceUrl,
    creator: { login: 'github-actions[bot]' },
    ...extra,
  });
  const savedStatuses = (state: string, extra: object = {}) => JSON.stringify([[savedStatus(state, extra)]]);
  const sourceRun = {
    head_sha: 'tested-head',
    head_branch: 'train/12',
    event: 'pull_request',
    path: '.github/workflows/ci.yaml',
    pull_requests: [{ number: 42, head: { sha: 'tested-head', ref: 'train/12' }, base: { ref: AFTER } }],
  };
  const jobPages = (status: string, conclusion: string | null) =>
    JSON.stringify([
      { jobs: [{ name: 'other', status: 'completed' }] },
      { jobs: [{ name: 'Full CI', status, conclusion }] },
    ]);
  const issueEvents = (reviewed: boolean) =>
    JSON.stringify([
      [{ event: 'labeled', label: { name: 'ready' }, created_at: '2026-12-17T00:00:00Z' }],
      [{ event: 'labeled', label: { name: reviewed ? 'ready' : 'reviewing' }, created_at: '2026-12-18T00:00:00Z' }],
    ]);
  const waitMarker = join(temporary, 'waited');
  const dropMarker = join(temporary, 'deleted-ready');
  const readyMarker = join(temporary, 'ready-label');
  writeFileSync(join(temporary, 'sleep'), '#!/usr/bin/env bash\ntouch "$CI_WAIT_MARKER"\n');
  chmodSync(join(temporary, 'sleep'), 0o755);
  const mockedStatus = (script: string, mode: string, extra: Record<string, string> = {}) => {
    const calls = join(temporary, 'recovery-calls');
    writeFileSync(calls, '');
    rmSync(waitMarker, { force: true });
    rmSync(dropMarker, { force: true });
    writeFileSync(readyMarker, '');
    const run = Bun.spawnSync([`./scripts/ci/${script}-status.sh`, mode], {
      env: {
        ...process.env,
        PATH: `${temporary}:${process.env.PATH}`,
        FY_STATUS_DRY_RUN: '',
        NEEDS: JSON.stringify(successful),
        EVENT_NAME: 'pull_request',
        GITHUB_REPOSITORY: 'fixture/repo',
        GITHUB_RUN_ID: '18',
        GITHUB_STEP_SUMMARY: '/dev/null',
        GITHUB_WORKFLOW: 'CI',
        PR_NUMBER: '42',
        HEAD_REF: 'train/12',
        BASE_REF: AFTER,
        HEAD_SHA: 'tested-head',
        CI_CURRENT_HEAD: 'tested-head',
        CI_STATUS_CALLS: calls,
        CI_SAVED_STATUSES: savedStatuses('success'),
        CI_SOURCE_RUN: JSON.stringify(sourceRun),
        CI_JOB_PAGES: jobPages('completed', 'success'),
        CI_ISSUE_EVENTS: issueEvents(false),
        CI_REVIEW_EVENTS: issueEvents(true),
        CI_DROP_MARKER: dropMarker,
        CI_READY_MARKER: readyMarker,
        CI_WAIT_MARKER: waitMarker,
        DROP_UPDATED_AT: '2026-12-18T00:00:00Z',
        MACOS_SMOKE: '',
        ...extra,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return {
      code: run.exitCode,
      calls: readFileSync(calls, 'utf8'),
      err: run.stderr.toString(),
      ready: existsSync(readyMarker),
    };
  };
  for (const lookup of ['labels', 'commit']) {
    const broken = mockedStatus('full', 'verdict', { CI_FAIL_LOOKUP: lookup });
    assert.equal(broken.code, 2, broken.err);
    assert.ok(broken.err.includes('infrastructure'));
    assert.ok(!broken.calls.includes('--method POST'), 'identity read failure cannot publish green Full CI');
  }
  for (const state of ['success', 'failure']) {
    const recovered = mockedStatus('full', 'recover', {
      CI_SAVED_STATUSES: savedStatuses(state),
      CI_JOB_PAGES: jobPages('completed', state),
    });
    assert.equal(recovered.code, 0, recovered.err);
    assert.ok(recovered.calls.includes(`context=Train CI -f state=${state}`));
    assert.ok(recovered.calls.includes(`target_url=${sourceUrl}`), 'the recovered verdict links to the original suite');
    assert.ok(!recovered.calls.includes('context=Full CI'));
    assert.ok(!recovered.calls.includes('dispatch') && !recovered.calls.includes('rerun'));
  }
  const waiting = mockedStatus('full', 'recover', { CI_WAIT_ONCE: 'true' });
  assert.equal(waiting.code, 0, waiting.err);
  assert.ok(waiting.calls.includes('context=Train CI'), 'a label arriving during the verdict waits for its evidence');
  for (const status of ['queued', 'waiting', 'pending']) {
    const notStarted = mockedStatus('full', 'recover', {
      CI_SAVED_STATUSES: savedStatuses('pending'),
      CI_JOB_PAGES: jobPages(status, null),
    });
    assert.equal(notStarted.code, 0, notStarted.err);
    assert.ok(!notStarted.calls.includes('--method POST'), 'the future verdict reads the newly attached train label');
  }
  for (const extra of [
    { CI_JOB_PAGES: jobPages('completed', 'failure') },
    { CI_SAVED_STATUSES: savedStatuses('success', { creator: { login: 'someone-else' } }) },
    { CI_SAVED_STATUSES: savedStatuses('success', { target_url: 'https://example.com/fixture/repo/actions/runs/17' }) },
    { CI_SAVED_STATUSES: savedStatuses('success', { target_url: 'https://github.com/other/repo/actions/runs/17' }) },
    { CI_SAVED_STATUSES: savedStatuses('success', { target_url: `${sourceUrl}?lookalike=1` }) },
    { CI_SAVED_STATUSES: savedStatuses('success', { target_url: '17' }) },
    { CI_SAVED_STATUSES: savedStatuses('success', { description: `saved verdict; tree ${'0'.repeat(40)}` }) },
    {
      CI_SAVED_STATUSES: savedStatuses('failure', { description: 'old failure without a tested tree' }),
      CI_JOB_PAGES: jobPages('completed', 'failure'),
    },
    { CI_SOURCE_RUN: JSON.stringify({ ...sourceRun, head_branch: 'feature/member' }) },
    { CI_SOURCE_RUN: JSON.stringify({ ...sourceRun, pull_requests: [] }) },
    { CI_SOURCE_RUN: JSON.stringify({ ...sourceRun, pull_requests: [{ ...sourceRun.pull_requests[0], number: 43 }] }) },
    {
      CI_SOURCE_RUN: JSON.stringify({
        ...sourceRun,
        pull_requests: [{ ...sourceRun.pull_requests[0], head: { sha: 'tested-head', ref: 'feature/member' } }],
      }),
    },
    {
      CI_SOURCE_RUN: JSON.stringify({
        ...sourceRun,
        pull_requests: [{ ...sourceRun.pull_requests[0], base: { ref: 'main' } }],
      }),
    },
    {
      CI_SOURCE_RUN: JSON.stringify({
        ...sourceRun,
        head_sha: 'wrong-head',
      }),
    },
    {
      CI_SOURCE_RUN: JSON.stringify({
        ...sourceRun,
        event: 'workflow_dispatch',
      }),
    },
    {
      CI_SOURCE_RUN: JSON.stringify({
        ...sourceRun,
        path: '.github/workflows/other.yaml',
      }),
    },
  ] as Record<string, string>[]) {
    const invalid = mockedStatus('full', 'recover', extra);
    assert.equal(invalid.code, 2);
    assert.ok(!invalid.calls.includes('--method POST'), 'invalid original-run evidence cannot become Train CI');
  }
  // A newer manual Full CI on another PR shares the SHA, but proves another
  // merge tree. Ignore it and recover this train's own red (or pending) verdict.
  const competingStatus = savedStatus('success', {
    target_url: 'https://github.com/fixture/repo/actions/runs/16',
    description: `competing member green; tree ${'0'.repeat(40)}`,
  });
  const memberRun = JSON.stringify({
    ...sourceRun,
    head_branch: 'feature/member',
    pull_requests: [{ number: 43, head: { sha: 'tested-head', ref: 'feature/member' }, base: { ref: 'main' } }],
  });
  for (const state of ['failure', 'pending']) {
    const shared = mockedStatus('full', 'recover', {
      CI_SAVED_STATUSES: JSON.stringify([[competingStatus], [savedStatus(state)]]),
      CI_MEMBER_RUN: memberRun,
      CI_JOB_PAGES: jobPages(state === 'pending' ? 'queued' : 'completed', state === 'pending' ? null : state),
    });
    assert.equal(shared.code, 0, shared.err);
    assert.ok(shared.calls.includes('/actions/runs/16') && shared.calls.includes('/actions/runs/17'));
    assert.ok(
      !shared.calls.includes('context=Train CI -f state=success'),
      'a competing member green must never become Train CI',
    );
    if (state === 'failure') assert.ok(shared.calls.includes('context=Train CI -f state=failure'));
    else assert.ok(!shared.calls.includes('--method POST'));
  }
  for (const extra of [{ CI_CURRENT_HEAD: 'new-head' }, { HEAD_REF: 'feature/member' }, { BASE_REF: 'main' }] as Record<
    string,
    string
  >[]) {
    const stale = mockedStatus('full', 'recover', extra);
    assert.equal(stale.code, 0);
    assert.ok(!stale.calls.includes('--method POST'));
  }
  for (const extra of [{ CI_CURRENT_HEAD: 'new-head' }, { CI_ISSUE_EVENTS: issueEvents(true) }] as Record<
    string,
    string
  >[]) {
    const stale = mockedStatus('ready', 'drop', extra);
    assert.equal(stale.code, 0);
    assert.ok(!stale.calls.includes('--method DELETE') && !stale.calls.includes('--method POST'));
  }
  const currentDrop = mockedStatus('ready', 'drop');
  assert.equal(currentDrop.code, 0, currentDrop.err);
  assert.ok(currentDrop.calls.includes('--method DELETE') && currentDrop.calls.includes('context=Ready CI'));
  assert.equal(currentDrop.ready, false);
  const overlappingDrop = mockedStatus('ready', 'drop', { CI_REVIEW_DURING_DELETE: 'true' });
  assert.equal(overlappingDrop.code, 0, overlappingDrop.err);
  assert.ok(overlappingDrop.calls.includes('--method DELETE'));
  assert.ok(overlappingDrop.calls.includes('--method POST repos/fixture/repo/issues/42/labels -f labels[]=ready'));
  assert.equal(overlappingDrop.ready, true, 'a same-head re-review between the final read and DELETE keeps ready');
  assert.ok(
    !overlappingDrop.calls.includes('context=Ready CI'),
    'a drop must not overwrite the restored review’s status',
  );
  const movedHeadDrop = mockedStatus('ready', 'drop', {
    CI_REVIEW_DURING_DELETE: 'true',
    CI_HEAD_AFTER_DELETE: 'new-head',
  });
  assert.equal(movedHeadDrop.code, 0, movedHeadDrop.err);
  assert.ok(movedHeadDrop.calls.includes('--method DELETE'));
  assert.equal(movedHeadDrop.ready, false, 'a re-review of the old head cannot restore ready on the new head');
  assert.ok(!movedHeadDrop.calls.includes('--method POST'), 'a new head receives neither ready nor a status write');

  const configured = Bun.YAML.parse(readFileSync('.pre-commit-config.yaml', 'utf8')) as {
    repos: { hooks: { id: string; stages?: string[] }[] }[];
  };
  // The union below filters by stages exactly as gate-hooks.ts does, so an unknown stage spelling (a
  // legacy alias such as 'commit') would drop a hook from both sides unseen: refuse any stage not known.
  const knownStages = new Set([
    'pre-commit',
    'pre-push',
    'commit-msg',
    'manual',
    'prepare-commit-msg',
    'post-checkout',
  ]);
  for (const hook of configured.repos.flatMap(repo => repo.hooks))
    for (const stage of hook.stages ?? [])
      assert.ok(knownStages.has(stage), `hook ${hook.id} has unknown stage ${stage}`);
  const hooks = (mode: string) =>
    Bun.spawnSync(['bun', 'scripts/ci/gate-hooks.ts', mode], { stdout: 'pipe' }).stdout.toString().trim().split('\n');
  const quickHooks = hooks('quick');
  const fullHooks = hooks('full');
  // `tsc` runs ALONE after the static pool (peak 10-11 GB): its own list, so no part ever runs it beside the build.
  const aloneHooks = hooks('alone');
  assert.deepEqual(aloneHooks, ['typecheck'], 'typecheck is the one hook that runs alone');
  assert.ok(!quickHooks.includes('typecheck'), 'the parallel gates pool must not run typecheck');
  assert.deepEqual(fullHooks.sort(), ['a-deadcode', 'a-deadcode-production'].sort());
  const expectedHooks = configured.repos
    .flatMap(repo => repo.hooks)
    .filter(hook => hook.id !== 'treefmt' && (hook.stages === undefined || hook.stages.includes('pre-commit')))
    .map(hook => hook.id)
    .sort();
  assert.deepEqual(
    [...quickHooks, ...fullHooks, ...aloneHooks].sort(),
    expectedHooks,
    'Quick + Full + the alone hooks must execute every non-format pre-commit hook exactly once',
  );
  const runner = join(temporary, 'part.sh');
  writeFileSync(runner, '#!/usr/bin/env bash\nset -euo pipefail\nprintf "part %s\\n" "$1"\n[[ $1 != bad ]]\n');
  const logs = join(temporary, 'logs');
  const result = Bun.spawnSync(['./scripts/ci/parallel.sh', logs, '2', 'bash', runner, '--', 'bad', 'good', 'last'], {
    env: { ...process.env, GITHUB_STEP_SUMMARY: '/dev/null' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  assert.equal(result.exitCode, 1, 'one failed part must fail the set');
  const rows = readFileSync(join(logs, 'results.tsv'), 'utf8');
  for (const name of ['bad', 'good', 'last'])
    assert.ok(
      rows.includes(`${name}\t${name === 'bad' ? '1' : '0'}\t`),
      `${name} must run and report after a sibling failure`,
    );
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
// THE TARGETED RE-RUN (train-bisect.yaml) is dispatch-only, read-only and statusless: it can never satisfy a merge rule,
// and the dispatcher's file list never reaches a shell.
{
  const bisectText = readFileSync('.github/workflows/train-bisect.yaml', 'utf8');
  const bisect = Bun.YAML.parse(bisectText) as {
    'run-name': string;
    on: Record<string, unknown>;
    permissions?: unknown;
    jobs: Record<string, Job & { 'timeout-minutes'?: number }>;
  };
  assert.deepEqual(Object.keys(bisect.on), ['workflow_dispatch'], 'train-bisect starts only by dispatch');
  // A unique caller-supplied label binds a probe to its run even when unit/int dispatches overlap.
  const renderName = (label: string) =>
    bisect['run-name'].replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, expression: string) =>
      String(evaluate(expression, {}, {}, {}, { label, tier: 'unit', ref: 'abc' })),
    );
  assert.ok(renderName('train-12-unit-unique').includes('train-12-unit-unique'), 'run name echoes caller label');
  assert.notEqual(renderName('probe-a'), renderName('probe-b'), 'different probe labels produce different run names');
  assert.equal(bisect.permissions, undefined, 'permissions are the job’s own, never workflow-wide');
  assert.deepEqual(Object.keys(bisect.jobs), ['bisect'], 'one job, one runner');
  const job = jobOf(bisect as unknown as Workflow, 'bisect');
  assert.deepEqual(job.permissions, { contents: 'read' }, 'train-bisect holds contents: read and nothing else');
  assert.ok(
    (job['runs-on'] as string[]).includes('nscloud-ubuntu-24.04-amd64-4x8-with-cache'),
    'train-bisect runs on one 4x8 Namespace runner',
  );
  assert.ok(
    !/statuses|full-ci|Full CI|Train CI/.test(bisectText.replace(/^\s*#.*$/gm, '')),
    'train-bisect posts and reads no status',
  );
  // The file list is data: it enters the job through the environment only, never inside a script's text.
  for (const step of job.steps ?? []) {
    const body = (step as { run?: string }).run ?? '';
    assert.ok(!body.includes('inputs.'), `step '${step.name}' must not interpolate an input into its script`);
  }
  assert.ok(
    bisectText.includes('FY_BISECT_FILES: ${{ inputs.files }}'),
    'the file list reaches the job as FY_BISECT_FILES',
  );
  // One Codex pin: the integration job and the targeted re-run install the same version.
  const pin = (text: string) => text.match(/@openai\/codex@([0-9.]+)/)?.[1];
  assert.ok(
    pin(bisectText) !== undefined && pin(bisectText) === pin(readFileSync('.github/workflows/ci.yaml', 'utf8')),
    'the Codex pin matches ci.yaml',
  );
  const ceiling = (job as Job & { 'timeout-minutes'?: number })['timeout-minutes'];
  assert.ok(ceiling !== undefined && ceiling <= 20, 'train-bisect states a ceiling of at most 20 minutes');
  // Its script is executable and starts from set -euo pipefail like every CI script.
  assert.ok(readFileSync('scripts/ci/train-bisect.sh', 'utf8').includes('set -euo pipefail'));
}

console.log('✅ CI sets: label events, concurrency, complete verdict, optional skips and run-all failures hold');

// ─── The test jobs are the jobs config/test-groups.json names ──────────────────────────────────────
// A group names the CI job (`"job": "a"`) that runs it, and a workflow's matrix lists the jobs it starts: a job letter in the
// config that no matrix starts would be a group that never runs (its ledger share gone), and a matrix letter no group names would
// be a runner that starts, finds nothing and fails. So the two are one list, checked here, for both workflows that run the set.
{
  const config = JSON.parse(readFileSync('config/test-groups.json', 'utf8')) as {
    unit: { job?: string }[];
    int: { job?: string }[];
    scripts: { job?: string }[];
  };
  const jobsOf = (groups: { job?: string }[]) => [...new Set(groups.map(group => group.job))].sort();
  const matrixOf = (workflow: Workflow, name: string): string[] =>
    [
      ...need(
        (jobOf(workflow, name) as Job & { strategy?: { matrix?: { part?: string[] } } }).strategy?.matrix?.part,
        `matrix.part of '${name}'`,
      ),
    ].sort();
  assert.deepEqual(
    matrixOf(ci, 'int-shards'),
    jobsOf(config.int),
    'ci.yaml int-shards must run exactly the jobs the int groups name',
  );
  assert.deepEqual(
    matrixOf(load('int-after'), 'int-shards'),
    jobsOf(config.int),
    'int-after.yaml int-shards must run exactly the jobs the int groups name',
  );
  assert.deepEqual(
    matrixOf(ci, 'quick-shards'),
    jobsOf([...config.unit, ...config.scripts]),
    'ci.yaml quick-shards must run exactly the jobs the unit groups and scripts parts name',
  );
  // Six streams a part is what an 8x16 holds (scripts/validate/test-tiers.sh refuses a part with more groups); four parts of six are 24 streams.
  assert.equal(config.int.length, 24, 'the integration set is 24 groups: 4 parts x 6 streams');
  assert.equal(config.int.filter(group => group.job === 'a').length, 6);
}
