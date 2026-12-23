import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// nightly-int-verdict.sh decides two things for int-after.yaml: whether the full integration set runs (`gate`), and
// whether the night is red (`verdict`). Both run in a throwaway git repository with two shards and a fake `gh` that
// applies the script's own `--jq` filter to a fixture, so the real filters are what is under test.
const SCRIPT = join(import.meta.dir, 'nightly-int-verdict.sh');
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const FAKE_GH = `#!/usr/bin/env bash
# Records every call; \`api\` and \`issue list\` answer from a fixture through the caller's own --jq filter.
echo "$*" >>"$FAKE_DIR/calls"
[[ -n \${FAKE_GH_FAIL:-} ]] && exit 1
jq_expr=""
args=("$@")
for ((i = 0; i < \${#args[@]}; i++)); do [[ \${args[i]} == --jq ]] && jq_expr=\${args[i + 1]}; done
case "$1 $2" in
api\\ *)
  url=""
  for a in "\${args[@]:1}"; do [[ $a == --* ]] && continue; url=$a; break; done
  case "$url" in
  */actions/jobs/*/logs) job=\${url%/logs}; cat "$FAKE_DIR/log-\${job##*/}.txt" ;exit ;;
  */actions/runs/9) cat "$FAKE_DIR/proofrun.json" ;exit ;;
  */commits/*/pulls*) jq -r "$jq_expr" "$FAKE_DIR/pulls.json" ;exit ;;
  */commits/*/check-runs*) jq -r "$jq_expr" "$FAKE_DIR/checks.json" ;exit ;;
  */commits/*) jq -r "$jq_expr" "$FAKE_DIR/commit.json" ;exit ;;
  esac
  if [[ $2 == */jobs ]]; then
    fixture=jobs.json
    # jobs.seq: one answer per read (a conclusion, "active" for a job still going, "error" for a failed read); the last
    # answer repeats once the list is spent. Lets a test play a covering run that is running, then ends.
    if [[ -s $FAKE_DIR/jobs.seq ]]; then
      first=$(head -1 "$FAKE_DIR/jobs.seq")
      if [[ $(wc -l <"$FAKE_DIR/jobs.seq") -gt 1 ]]; then tail -n +2 "$FAKE_DIR/jobs.seq" >"$FAKE_DIR/jobs.seq.next" && mv "$FAKE_DIR/jobs.seq.next" "$FAKE_DIR/jobs.seq"; fi
      [[ $first == error ]] && exit 1
      conclusion="\\"$first\\""; [[ $first == active ]] && conclusion=null
      echo "{\\"jobs\\":[{\\"name\\":\\"Integration Tests\\",\\"conclusion\\":$conclusion}]}" >"$FAKE_DIR/jobs.json"
    fi
  else fixture=runs.json; fi
  jq -r "$jq_expr" "$FAKE_DIR/$fixture" ;;
issue\\ list) jq -r "$jq_expr" "$FAKE_DIR/issues.json" ;;
*) exit 0 ;;
esac
`;

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'fy-nightly-'));
  dirs.push(dir);
  const repo = join(dir, 'repo');
  const bin = join(dir, 'bin');
  const parts = join(dir, 'parts');
  for (const path of [join(repo, 'scripts/ci'), join(repo, 'config'), bin, parts]) mkdirSync(path, { recursive: true });
  copyFileSync(SCRIPT, join(repo, 'scripts/ci/nightly-int-verdict.sh'));
  // The verdict job has NO Bun and no group-files.sh: the integration job uploads each shard's file list
  // (integration.sh writes <shard>.expected), and that list is all the verdict reads. The repo here holds none of the
  // scripts that list files, so a verdict that tried to run them would fail the same way the real job did.
  writeFileSync(
    join(parts, 'shard-1.expected'),
    ['x', 'y', 'z'].map(f => `./packages/plugins/a/tests/integration/${f}.test.ts\n`).join(''),
  );
  writeFileSync(join(parts, 'shard-2.expected'), './packages/plugins/b/tests/integration/w.test.ts\n');
  writeFileSync(
    join(repo, 'config/test-groups.json'),
    JSON.stringify({
      schemaVersion: 1,
      unit: [],
      int: [
        { name: 'shard-1', prefixes: ['packages/plugins/a/'] },
        { name: 'shard-2', prefixes: ['packages/plugins/b/'] },
      ],
    }),
  );
  spawnSync('git', ['init', '-q'], { cwd: repo });
  writeFileSync(join(dir, 'gh'), FAKE_GH);
  copyFileSync(join(dir, 'gh'), join(bin, 'gh'));
  chmodSync(join(bin, 'gh'), 0o755);
  writeFileSync(join(dir, 'issues.json'), '[]');
  writeFileSync(join(dir, 'runs.json'), '{"workflow_runs":[]}');
  writeFileSync(join(dir, 'jobs.json'), '{"jobs":[]}');
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync('bash', ['scripts/ci/nightly-int-verdict.sh', ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: dir,
        FAKE_DIR: dir,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_RUN_ID: '100',
        GITHUB_SHA: 'abc',
        GITHUB_OUTPUT: join(dir, 'output'),
        GITHUB_STEP_SUMMARY: join(dir, 'summary'),
        ...env,
      },
    });
  const calls = () => {
    try {
      return readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n');
    } catch {
      return [];
    }
  };
  const output = () => {
    try {
      return readFileSync(join(dir, 'output'), 'utf8');
    } catch {
      return '';
    }
  };
  return { dir, parts, run, calls, output };
};
const group = (file: string, ...lines: string[]) => [
  `::group::packages/plugins/${file}.test.ts:`,
  ...lines,
  '::endgroup::',
];
const finishedShard1 = [
  ...group('a/tests/integration/x', '(pass) one'),
  ...group('a/tests/integration/y', '(pass) two'),
  ...group('a/tests/integration/z', '(pass) three'),
  'Ran 3 tests across 3 files.',
];
const finishedShard2 = [...group('b/tests/integration/w', '(pass) one'), 'Ran 1 tests across 1 files.'];

test('a green night closes the open issue and opens nothing', () => {
  const t = setup();
  writeFileSync(join(t.parts, 'shard-1.log'), finishedShard1.join('\n'));
  writeFileSync(join(t.parts, 'shard-2.log'), finishedShard2.join('\n'));
  for (const shard of ['shard-1', 'shard-2']) writeFileSync(join(t.parts, `${shard}.tsv`), `${shard}\t0\t10\n`);
  writeFileSync(
    join(t.dir, 'issues.json'),
    '[{"number":7,"title":"Nightly full CI red"},{"number":8,"title":"other"}]',
  );
  const result = t.run(['verdict', t.parts, 'success']);
  expect(result.stderr).not.toContain('❌');
  expect(result.stderr).toContain('shard-1: exit 0, all 3 files started and finished');
  expect(readFileSync(join(t.parts, 'shard-1.files.tsv'), 'utf8').trim().split('\n')).toHaveLength(3);
  expect(result.status).toBe(0);
  expect(t.calls().some(call => call.startsWith('issue close 7 '))).toBe(true);
  expect(t.calls().some(call => call.startsWith('issue create') || call.startsWith('issue comment'))).toBe(false);
});

test('a shard with no file list is red and loud, never an empty list that blinds the never-started check', () => {
  const t = setup();
  rmSync(join(t.parts, 'shard-1.expected'));
  writeFileSync(join(t.parts, 'shard-1.log'), finishedShard1.join('\n'));
  writeFileSync(join(t.parts, 'shard-2.log'), finishedShard2.join('\n'));
  for (const shard of ['shard-1', 'shard-2']) writeFileSync(join(t.parts, `${shard}.tsv`), `${shard}\t0\t10\n`);
  const result = t.run(['verdict', t.parts, 'success']);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('❌ shard-1: no list of the files of the group');
  expect(result.stderr).not.toContain('❌ shard-2');
});

test('an EMPTY file list is red too: a shard that crashed before listing never looks green', () => {
  const t = setup();
  writeFileSync(join(t.parts, 'shard-1.expected'), '');
  writeFileSync(join(t.parts, 'shard-1.log'), finishedShard1.join('\n'));
  writeFileSync(join(t.parts, 'shard-2.log'), finishedShard2.join('\n'));
  for (const shard of ['shard-1', 'shard-2']) writeFileSync(join(t.parts, `${shard}.tsv`), `${shard}\t0\t10\n`);
  const result = t.run(['verdict', t.parts, 'success']);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('❌ shard-1: no list of the files of the group');
});

test('integration.sh writes every shard list BEFORE the first test starts, so a shard that dies mid-run still has one', () => {
  const script = readFileSync(join(import.meta.dir, 'integration.sh'), 'utf8');
  const listed = script.indexOf('group-files.sh int');
  const started = script.indexOf('./scripts/ci/parallel.sh');
  expect(listed).toBeGreaterThan(-1);
  expect(started).toBeGreaterThan(listed);
  expect(script.indexOf('./scripts/ci/test.sh int')).toBeGreaterThan(listed);
});

test('a skipped integration job on a push is RED: the verdict fails, no issue is touched', () => {
  const t = setup();
  writeFileSync(join(t.dir, 'issues.json'), '[{"number":7,"title":"Nightly full CI red"}]');
  const result = t.run(['verdict', t.parts, 'skipped'], { GITHUB_EVENT_NAME: 'push' });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('no covering run');
  expect(t.calls().some(call => call.startsWith('issue'))).toBe(false);
});

// A newer push replaces the WAITING run of the shard concurrency group: its shards end `cancelled` before any file started.
// With a newer run on the branch that is "superseded" (neutral); with none, or once a file started, it stays red.
const supersededWith = (newerRunIds: number[], env: Record<string, string> = {}, log = '') => {
  const t = setup();
  writeFileSync(join(t.dir, 'issues.json'), '[{"number":7,"title":"Nightly full CI red"}]');
  writeFileSync(
    join(t.dir, 'runs.json'),
    JSON.stringify({ workflow_runs: [{ id: 100 }, { id: 99 }, ...newerRunIds.map(id => ({ id }))] }),
  );
  if (log) writeFileSync(join(t.parts, 'shard-1.log'), log);
  const result = t.run(['verdict', t.parts, 'cancelled', 'cancelled'], {
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REF_NAME: 'rebuild/5.0-after',
    ...env,
  });
  return { result, t, summary: readFileSync(join(t.dir, 'summary'), 'utf8') };
};

test('a push superseded by a newer run is neutral: "superseded by run N", exit 0, no issue touched', () => {
  const { result, t, summary } = supersededWith([101, 103]);
  expect(result.status).toBe(0);
  expect(result.stderr).not.toContain('❌');
  expect(summary).toContain('superseded by run 103');
  expect(t.calls().some(call => call.startsWith('issue'))).toBe(false);
  // the run list is asked for THIS branch and THIS workflow
  expect(t.calls().some(call => call.includes('workflows/int-after.yaml/runs?branch=rebuild/5.0-after'))).toBe(true);
});

test('a cancel with NO newer run stays red and files the issue', () => {
  const { result, t } = supersededWith([]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('RED');
  expect(t.calls().some(call => call.startsWith('issue comment 7 '))).toBe(true);
});

test('a cancel after a file started (a timeout reads cancelled) stays red even with a newer run', () => {
  const { result, t } = supersededWith([101], {}, group('a/tests/integration/x', '(pass) one').slice(0, 2).join('\n'));
  expect(result.status).toBe(1);
  expect(t.calls().some(call => call.startsWith('issue comment 7 '))).toBe(true);
});

test('a cancel that cannot ask GitHub about newer runs stays red, and a non-push cancel is never superseded', () => {
  expect(supersededWith([101], { FAKE_GH_FAIL: '1' }).result.status).toBe(1);
  expect(supersededWith([101], { GITHUB_EVENT_NAME: 'workflow_dispatch' }).result.status).toBe(1);
});

test('a skipped integration job on a gated dispatch is no night: exit 0, no issue opened, commented on or closed', () => {
  const t = setup();
  writeFileSync(join(t.dir, 'issues.json'), '[{"number":7,"title":"Nightly full CI red"}]');
  const result = t.run(['verdict', t.parts, 'skipped'], { GITHUB_EVENT_NAME: 'workflow_dispatch' });
  expect(result.status).toBe(0);
  expect(result.stderr).not.toContain('❌');
  expect(t.calls().some(call => call.startsWith('issue'))).toBe(false);
});

test('a timeout is red: it names the files that never started, per shard, and opens the issue', () => {
  const t = setup();
  // shard-1 started x (finished) and y (never finished) and never reached z; its exit file was never written.
  writeFileSync(
    join(t.parts, 'shard-1.log'),
    [
      ...group('a/tests/integration/x', '(pass) one'),
      '::group::packages/plugins/a/tests/integration/y.test.ts:',
      '(pass) two',
    ].join('\n'),
  );
  writeFileSync(join(t.parts, 'shard-2.log'), finishedShard2.join('\n'));
  writeFileSync(join(t.parts, 'shard-2.tsv'), 'shard-2\t0\t10\n');
  const result = t.run(['verdict', t.parts, 'cancelled']);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('shard-1: exit missing, files never started: 1');
  expect(result.stderr).toContain('shard-2: exit 0, all 1 files started and finished');
  const files = readFileSync(join(t.parts, 'shard-1.files.tsv'), 'utf8').trim().split('\n').sort();
  expect(files).toEqual([
    'packages/plugins/a/tests/integration/x.test.ts\tfinished',
    'packages/plugins/a/tests/integration/y.test.ts\tinterrupted',
    'packages/plugins/a/tests/integration/z.test.ts\tnever-started',
  ]);
  expect(readFileSync(join(t.dir, 'summary'), 'utf8')).toContain('Files never started (1):');
  const create = t.calls().find(call => call.startsWith('issue create'));
  expect(create).toContain('--title Nightly full CI red');
  expect(create).toContain('--label nightly-red');
});

test('a red night comments on the open issue instead of opening a second one', () => {
  const t = setup();
  writeFileSync(join(t.parts, 'shard-1.log'), '');
  writeFileSync(join(t.dir, 'issues.json'), '[{"number":7,"title":"Nightly full CI red"}]');
  const result = t.run(['verdict', t.parts, 'failure']);
  expect(result.status).toBe(1);
  expect(t.calls().some(call => call.startsWith('issue comment 7 '))).toBe(true);
  expect(t.calls().some(call => call.startsWith('issue create'))).toBe(false);
});

test('a failing test is counted once: the summary bun prints after the last file repeats it', () => {
  const t = setup();
  writeFileSync(
    join(t.parts, 'shard-1.log'),
    [
      ...group('a/tests/integration/x', '(fail) it breaks [5ms]'),
      ...group('a/tests/integration/y'),
      ...group('a/tests/integration/z'),
      '1 tests failed:',
      '(fail) it breaks [5ms]',
    ].join('\n'),
  );
  writeFileSync(join(t.parts, 'shard-2.log'), finishedShard2.join('\n'));
  for (const shard of ['shard-1', 'shard-2'])
    writeFileSync(join(t.parts, `${shard}.tsv`), `${shard}\t${shard === 'shard-1' ? 1 : 0}\t10\n`);
  const result = t.run(['verdict', t.parts, 'failure']);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('files with a failing test: 1');
  expect(readFileSync(join(t.parts, 'shard-1.files.tsv'), 'utf8')).toContain('x.test.ts\tfailed');
});

test('a killed job reports the memory low point and the last sample from integration.sh memory log', () => {
  const t = setup();
  writeFileSync(join(t.parts, 'shard-1.log'), group('a/tests/integration/x', '(pass) one').slice(0, 2).join('\n'));
  writeFileSync(join(t.parts, 'shard-2.log'), '');
  writeFileSync(
    join(t.parts, 'memory.log'),
    [
      '10:15:58\tavail_mb=12000\toom_kill=0\ttop=bun:2000MB',
      '10:40:13\tavail_mb=310\toom_kill=3\ttop=bun:7000MB,chrome:5000MB',
      '10:48:28\tavail_mb=1020\toom_kill=4\ttop=bun:6000MB',
    ].join('\n'),
  );
  const result = t.run(['verdict', t.parts, 'failure']);
  expect(result.status).toBe(1);
  const report = readFileSync(join(t.parts, 'report.md'), 'utf8');
  expect(report).toContain('## Memory');
  expect(report).toContain('lowest available: `10:40:13\tavail_mb=310\toom_kill=3');
  expect(report).toContain('last sample: `10:48:28\tavail_mb=1020');
});

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const gateWith = (
  t: ReturnType<typeof setup>,
  startedHoursAgo: number,
  job: string | null,
  env: Record<string, string> = {},
) => {
  writeFileSync(
    join(t.dir, 'runs.json'),
    JSON.stringify({ workflow_runs: [{ id: 5, run_started_at: hoursAgo(startedHoursAgo) }] }),
  );
  writeFileSync(
    join(t.dir, 'jobs.json'),
    JSON.stringify({
      jobs: [
        { name: 'Gate', conclusion: 'success' },
        ...(job === null ? [] : [{ name: 'Integration Tests', conclusion: job === 'active' ? null : job }]),
      ],
    }),
  );
  const result = t.run(['gate'], {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    FY_NIGHTLY_GATE_INPUT: 'true',
    GITHUB_REF_NAME: 'rebuild/5.0-after',
    ...env,
  });
  return { result, run: /run=(true|false)/.exec(t.output())?.[1] };
};

// THE 2 HOUR WINDOW. A push (and a dispatch with gate: true) is skipped when another run of the workflow on the branch STARTED its
// integration part in the last 2 hours and that part is green or still going; the skip names the run and when it started.
const pushGate = (
  t: ReturnType<typeof setup>,
  startedHoursAgo: number,
  job: string | null,
  env: Record<string, string> = {},
) => gateWith(t, startedHoursAgo, job, { GITHUB_EVENT_NAME: 'push', FY_NIGHTLY_GATE_INPUT: 'false', ...env });

test('gate: a push inside the 2 h window of a green or running run is skipped, and names that run and its start', () => {
  for (const job of ['success', 'active']) {
    const t = setup();
    const g = pushGate(t, 1.5, job);
    expect(g.run).toBe('false');
    expect(t.output()).toContain('covered_by=5');
    expect(t.output()).toMatch(/covered_at=\d{4}-\d\d-\d\dT/u);
    const summary = readFileSync(join(t.dir, 'summary'), 'utf8');
    expect(summary).toMatch(/covered by run 5 \(started \d{4}-\d\d-\d\dT/u);
  }
});

test('gate: a push outside the 2 h window runs, whatever the older run was', () => {
  for (const job of ['success', 'active', 'failure', null]) expect(pushGate(setup(), 2.5, job).run).toBe('true');
  expect(pushGate(setup(), 20, 'success').run).toBe('true');
});

test('gate: a red, timed-out, cancelled or skipped run inside the window never takes the slot: the push runs', () => {
  for (const job of ['failure', 'cancelled', 'timed_out', 'skipped', null]) {
    const t = setup();
    expect(pushGate(t, 0.5, job).run).toBe('true');
    expect(t.output()).not.toContain('covered_by');
  }
});

test('gate: the window is 2 h by default and FY_NIGHTLY_GATE_HOURS changes it', () => {
  expect(pushGate(setup(), 4, 'success').run).toBe('true');
  expect(pushGate(setup(), 4, 'success', { FY_NIGHTLY_GATE_HOURS: '6' }).run).toBe('false');
  expect(pushGate(setup(), 1, 'success', { FY_NIGHTLY_GATE_HOURS: '0' }).run).toBe('true');
});

test('gate: a later red run does not hide an earlier green one inside the window', () => {
  const t = setup();
  writeFileSync(
    join(t.dir, 'runs.json'),
    JSON.stringify({
      workflow_runs: [
        { id: 7, run_started_at: hoursAgo(0.2) },
        { id: 5, run_started_at: hoursAgo(1) },
      ],
    }),
  );
  // the fake gh answers one jobs fixture for every run: seven red, then five green
  writeFileSync(join(t.dir, 'jobs.seq'), 'failure\nsuccess\n');
  t.run(['gate'], { GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: 'rebuild/5.0-after' });
  expect(t.output()).toContain('run=false');
  expect(t.output()).toContain('covered_by=5');
});

test('gate: a push that cannot ask GitHub for the runs or their jobs RUNS the set (a broken gate never skips)', () => {
  const t = setup();
  const result = t.run(['gate'], {
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REF_NAME: 'rebuild/5.0-after',
    FAKE_GH_FAIL: '1',
  });
  expect(result.status).toBe(0);
  expect(t.output()).toContain('run=true');
  expect(t.output()).not.toContain('run=false');
  // the run list answers, the jobs of a run inside the window do not
  const u = setup();
  writeFileSync(join(u.dir, 'runs.json'), JSON.stringify({ workflow_runs: [{ id: 5, run_started_at: hoursAgo(1) }] }));
  writeFileSync(join(u.dir, 'jobs.seq'), 'error\n');
  u.run(['gate'], { GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: 'rebuild/5.0-after' });
  expect(u.output()).toContain('run=true');
});

test('verdict and guard: a push skipped under a covering run says "covered by run N (started T)", exit 0, no issue; the Guard holds it to that run', () => {
  const t = setup();
  const verdict = t.run(['verdict', t.parts, 'skipped', 'skipped', '5', '2026-12-11T13:00:00Z'], {
    GITHUB_EVENT_NAME: 'push',
  });
  expect(verdict.status).toBe(0);
  expect(readFileSync(join(t.dir, 'summary'), 'utf8')).toContain('covered by run 5 (started 2026-12-11T13:00:00Z)');
  expect(t.calls().some(call => call.startsWith('issue'))).toBe(false);
  // the verdict only names the run: it never reads it, the Guard does
  expect(t.calls().filter(call => call.includes('/jobs'))).toHaveLength(0);
  // a skipped push that names no covering run is red
  expect(setup().run(['verdict', t.parts, 'skipped', 'skipped', '', ''], { GITHUB_EVENT_NAME: 'push' }).status).toBe(1);
  // the Guard passes only when that run ENDED green, and says which run and when it started
  const green = setup();
  writeFileSync(
    join(green.dir, 'jobs.json'),
    JSON.stringify({ jobs: [{ name: 'Integration Tests', conclusion: 'success' }] }),
  );
  const ok = green.run(['guard', 'success', 'skipped', 'false', '5', '2026-12-11T13:00:00Z'], {
    GITHUB_EVENT_NAME: 'push',
  });
  expect(ok.status).toBe(0);
  expect(readFileSync(join(green.dir, 'summary'), 'utf8')).toContain('covered by run 5 (started 2026-12-11T13:00:00Z)');
  expect(green.calls().filter(call => call.includes('/runs/5/jobs'))).toHaveLength(1);
  const red = setup();
  writeFileSync(
    join(red.dir, 'jobs.json'),
    JSON.stringify({ jobs: [{ name: 'Integration Tests', conclusion: 'cancelled' }] }),
  );
  expect(
    red.run(['guard', 'success', 'skipped', 'false', '5', '2026-12-11T13:00:00Z'], { GITHUB_EVENT_NAME: 'push' })
      .status,
  ).toBe(1);
});

test('the workflow has no Full-CI cover left: the gate sets the 2 h window and reads no checks or pull requests', () => {
  const workflow = readFileSync(join(import.meta.dir, '..', '..', '.github', 'workflows', 'int-after.yaml'), 'utf8');
  expect(workflow).toContain('FY_NIGHTLY_GATE_HOURS: 2');
  expect(workflow).not.toContain('covered_kind');
  // the 2 h window reads no checks; `pull-requests: read` and `statuses: read` belong to the gate's train-proof step alone
  expect(workflow).not.toMatch(/checks: read/u);
  expect(readFileSync(SCRIPT, 'utf8')).not.toMatch(/full_ci_cover|covered_kind|check-runs/u);
});

test('int-after.yaml schedules the night at 3 AM Pacific (inert until the file is on main) and Full Counts never runs on a push', () => {
  const root = join(import.meta.dir, '..', '..', '.github', 'workflows');
  const workflow = readFileSync(join(root, 'int-after.yaml'), 'utf8');
  expect(workflow).toMatch(/\n {2}schedule:\n {4}- cron: '0 11 \* \* \*'/u);
  const full = workflow.slice(workflow.indexOf('\n  full-counts:'), workflow.indexOf('\n  int:'));
  expect(full).toContain("github.event_name == 'workflow_dispatch' || github.event_name == 'schedule'");
  expect(full).not.toContain("'push'");
});

test('gate: a gated dispatch is skipped when a run has a green or still-going full set from the last 2 hours, and names it', () => {
  for (const job of ['success', 'active']) {
    const g = gateWith(setup(), 1, job);
    expect(g.run).toBe('false');
  }
  const t = setup();
  gateWith(t, 1, 'success');
  expect(t.output()).toContain('covered_by=5');
  expect(t.output()).toContain('covered_at=');
});

test('gate: a gated dispatch runs when the last run is older than 2 hours, its job was skipped, or it was red', () => {
  expect(gateWith(setup(), 3, 'success').run).toBe('true');
  expect(gateWith(setup(), 1, 'skipped').run).toBe('true');
  expect(gateWith(setup(), 1, null).run).toBe('true');
  // A failed, timed-out or cancelled run does not take the slot: the next push proves the fix.
  for (const job of ['failure', 'cancelled', 'timed_out']) expect(gateWith(setup(), 1, job).run).toBe('true');
});

const guardWith = (job: string | null, args: [string, string, string, string]) => {
  const t = setup();
  writeFileSync(
    join(t.dir, 'jobs.json'),
    JSON.stringify({
      jobs: job === null ? [] : [{ name: 'Integration Tests', conclusion: job === 'active' ? null : job }],
    }),
  );
  return t.run(['guard', ...args], { GITHUB_EVENT_NAME: 'push' });
};

test('guard: a job that ran passes (the verdict job judges it), whatever it concluded', () => {
  for (const ran of ['success', 'failure', 'cancelled'])
    expect(guardWith(null, ['success', ran, 'true', '']).status).toBe(0);
});

// The covering run is still RUNNING: the guard WAITS for it and judges what it ends as. A push whose covering run was
// then cancelled (push 217c8d1762, run 48629912947) was green and covered by nothing.
const GUARD_FAST = { FY_GUARD_POLL_SECONDS: '0', FY_GUARD_WAIT_SECONDS: '30' };
const guardWaiting = (seq: string[], env: Record<string, string> = {}) => {
  const t = setup();
  writeFileSync(join(t.dir, 'jobs.seq'), seq.join('\n') + '\n');
  const result = t.run(['guard', 'success', 'skipped', 'false', '5'], {
    GITHUB_EVENT_NAME: 'push',
    ...GUARD_FAST,
    ...env,
  });
  return {
    result,
    reads: t.calls().filter(call => call.startsWith('api repos/o/r/actions/runs/5/jobs')).length,
    summary: readFileSync(join(t.dir, 'summary'), 'utf8'),
  };
};

test('guard: a skip vouched for by a green covering run passes, without waiting', () => {
  const { result, reads } = guardWaiting(['success']);
  expect(result.status).toBe(0);
  expect(reads).toBe(1);
});

test('guard: a covering run still running is waited for, and a green end passes the push', () => {
  const { result, reads, summary } = guardWaiting(['active', 'active', 'active', 'success']);
  expect(result.status).toBe(0);
  expect(reads).toBe(4);
  expect(summary).toContain('waiting for it');
});

test('guard: a covering run that ends failed, cancelled, timed out or skipped turns the push red', () => {
  for (const end of ['failure', 'cancelled', 'timed_out', 'skipped']) {
    const { result, reads, summary } = guardWaiting(['active', 'active', end]);
    expect(result.status).toBe(1);
    expect(reads).toBe(3);
    expect(summary).toContain(end);
  }
});

test('guard: a covering run that never ends within the bound is red, and the bound fits the Guard job timeout', () => {
  const { result, summary } = guardWaiting(['active'], { FY_GUARD_POLL_SECONDS: '1', FY_GUARD_WAIT_SECONDS: '2' });
  expect(result.status).toBe(1);
  expect(summary).toContain('did not finish');
  // 55 minutes of waiting inside the Guard job's 60-minute timeout (the job-ceiling contract allows no more).
  expect(readFileSync(SCRIPT, 'utf8')).toContain('FY_GUARD_WAIT_SECONDS:-3300');
  const workflow = readFileSync(join(import.meta.dir, '..', '..', '.github', 'workflows', 'int-after.yaml'), 'utf8');
  expect(/\n  guard:\n(?:.*\n)*?    timeout-minutes: 60\n/u.test(workflow)).toBe(true);
});

test('guard: one failed read while waiting is tolerated, three in a row are red', () => {
  expect(guardWaiting(['active', 'error', 'active', 'success']).result.status).toBe(0);
  expect(guardWaiting(['active', 'error', 'error', 'error', 'success']).result.status).toBe(1);
  // the very first read failing is red at once: a skip nobody can vouch for
  expect(guardWaiting(['error', 'success']).result.status).toBe(1);
});

test('guard: a skip nobody can vouch for fails the push', () => {
  // the gate itself failed or was cancelled
  for (const gate of ['failure', 'cancelled']) expect(guardWith(null, [gate, 'skipped', '', '']).status).toBe(1);
  // the gate said run, the job was skipped anyway
  expect(guardWith(null, ['success', 'skipped', 'true', '']).status).toBe(1);
  // the gate skipped and cites nothing
  expect(guardWith(null, ['success', 'skipped', 'false', '']).status).toBe(1);
  // the cited run is red, or has no integration job at all
  for (const job of ['failure', 'cancelled', 'skipped', null])
    expect(guardWith(job, ['success', 'skipped', 'false', '5']).status).toBe(1);
});

test('guard: a covering run GitHub cannot be asked about is red, not assumed green', () => {
  const t = setup();
  expect(t.run(['guard', 'success', 'skipped', 'false', '5'], { FAKE_GH_FAIL: '1' }).status).toBe(1);
});

test('gate: the current run never counts, and a schedule or a plain dispatch always runs', () => {
  const t = setup();
  writeFileSync(
    join(t.dir, 'runs.json'),
    JSON.stringify({ workflow_runs: [{ id: 100, run_started_at: hoursAgo(1) }] }),
  );
  writeFileSync(
    join(t.dir, 'jobs.json'),
    JSON.stringify({ jobs: [{ name: 'Integration Tests', conclusion: 'success' }] }),
  );
  t.run(['gate'], {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    FY_NIGHTLY_GATE_INPUT: 'true',
    GITHUB_REF_NAME: 'rebuild/5.0-after',
  });
  expect(t.output()).toContain('run=true');
  expect(gateWith(setup(), 1, 'success', { GITHUB_EVENT_NAME: 'schedule' }).run).toBe('true');
  expect(
    gateWith(setup(), 1, 'success', { GITHUB_EVENT_NAME: 'workflow_dispatch', FY_NIGHTLY_GATE_INPUT: 'false' }).run,
  ).toBe('true');
  expect(
    gateWith(setup(), 1, 'success', { GITHUB_EVENT_NAME: 'workflow_dispatch', FY_NIGHTLY_GATE_INPUT: 'true' }).run,
  ).toBe('false');
});

test('gate: a gate that cannot ask GitHub runs the set rather than skip a night', () => {
  const t = setup();
  const result = t.run(['gate'], {
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REF_NAME: 'rebuild/5.0-after',
    FAKE_GH_FAIL: '1',
  });
  expect(result.status).toBe(0);
  expect(t.output()).toContain('run=true');
});

// THE MATRIX. The integration set is two `Integration Shards (<part>)` jobs and one judge job named `Integration Tests`
// that needs them; a run that is mid-way has the shards going and the judge not started (GitHub may not list it yet).
const gateOverParts = (shards: (string | null)[], judge: string | null | undefined) => {
  const t = setup();
  writeFileSync(join(t.dir, 'runs.json'), JSON.stringify({ workflow_runs: [{ id: 5, run_started_at: hoursAgo(1) }] }));
  const listed = (conclusion: string | null) => (conclusion === null ? null : conclusion);
  writeFileSync(
    join(t.dir, 'jobs.json'),
    JSON.stringify({
      jobs: [
        { name: 'Gate', conclusion: 'success' },
        ...shards.map((c, i) => ({ name: `Integration Shards (${'ab'[i]})`, conclusion: listed(c) })),
        ...(judge === undefined ? [] : [{ name: 'Integration Tests', conclusion: listed(judge) }]),
      ],
    }),
  );
  t.run(['gate'], {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    FY_NIGHTLY_GATE_INPUT: 'true',
    GITHUB_REF_NAME: 'rebuild/5.0-after',
  });
  return t.output().includes('run=false') ? 'covered' : 'runs';
};

test('gate: a run whose shards are going or green, judge not listed or going, covers the day', () => {
  expect(gateOverParts([null, null], undefined)).toBe('covered');
  expect(gateOverParts(['success', null], undefined)).toBe('covered');
  expect(gateOverParts(['success', 'success'], undefined)).toBe('covered'); // the judge has not started: not over yet
  expect(gateOverParts(['success', 'success'], null)).toBe('covered');
  expect(gateOverParts(['success', 'success'], 'success')).toBe('covered');
});

test('gate: a shard that ended red, or a red judge, does not cover the day, even while the rest still runs', () => {
  for (const bad of ['failure', 'cancelled', 'timed_out']) {
    expect(gateOverParts([bad, null], null)).toBe('runs');
    expect(gateOverParts(['success', 'success'], bad)).toBe('runs');
  }
  // a judge skipped by the workflow is not green either
  expect(gateOverParts(['success', 'success'], 'skipped')).toBe('runs');
});

// A skip under a TRAIN PROOF (scripts/ci/int-after-reuse.sh): the gate cites the green ci.yaml pull_request run that proved
// this tree; the verdict names it and the Guard re-reads it. Run 9 is the fixture's proof run.
const proofUrl = 'https://github.com/o/r/actions/runs/9';
const guardProof = (run: unknown | null, url = proofUrl, env: Record<string, string> = {}) => {
  const t = setup();
  if (run !== null) writeFileSync(join(t.dir, 'proofrun.json'), JSON.stringify(run));
  return {
    t,
    result: t.run(['guard', 'success', 'skipped', 'false', '', '', url], { GITHUB_EVENT_NAME: 'push', ...env }),
  };
};
const proofRun = { path: '.github/workflows/ci.yaml', event: 'pull_request', conclusion: 'success' };

test('verdict: a push skipped under a train proof says "proved by train run URL", exit 0, no issue, nothing read', () => {
  const t = setup();
  const verdict = t.run(['verdict', t.parts, 'skipped', 'skipped', '', '', proofUrl], { GITHUB_EVENT_NAME: 'push' });
  expect(verdict.status).toBe(0);
  expect(readFileSync(join(t.dir, 'summary'), 'utf8')).toContain(`proved by train run ${proofUrl}`);
  expect(t.calls()).toHaveLength(0);
  // no proof and no covering run is still red, and a proof does not excuse a job that RAN red
  expect(
    setup().run(['verdict', t.parts, 'skipped', 'skipped', '', '', ''], { GITHUB_EVENT_NAME: 'push' }).status,
  ).toBe(1);
  expect(
    setup().run(['verdict', t.parts, 'failure', 'failure', '', '', proofUrl], { GITHUB_EVENT_NAME: 'push' }).status,
  ).toBe(1);
});

test("guard: a skip under a train proof passes only when the cited run is this repository's successful ci.yaml pull_request run", () => {
  const ok = guardProof(proofRun);
  expect(ok.result.status).toBe(0);
  expect(readFileSync(join(ok.t.dir, 'summary'), 'utf8')).toContain(`proved by train run ${proofUrl}`);
  // the run is READ, never trusted from the output alone
  expect(ok.t.calls().filter(call => call.includes('/actions/runs/9'))).toHaveLength(1);
  for (const wrong of [
    { ...proofRun, conclusion: 'failure' },
    { ...proofRun, conclusion: null },
    { ...proofRun, conclusion: 'cancelled' },
    { ...proofRun, event: 'push' },
    { ...proofRun, event: 'workflow_dispatch' },
    { ...proofRun, path: '.github/workflows/int-after.yaml' },
    { path: '.github/workflows/ci.yaml' },
    {},
  ])
    expect(guardProof(wrong).result.status).toBe(1);
});

test('guard: a train proof that is not a run of this repository, not a plain run URL, or cannot be read is red', () => {
  for (const url of [
    'https://github.com/other/repo/actions/runs/9',
    'https://github.com/o/r/actions/runs/9/attempts/2',
    'https://github.com/o/r/actions/runs/abc',
    'https://evil.example/o/r/actions/runs/9',
    'run-9',
  ])
    expect(guardProof(proofRun, url).result.status).toBe(1);
  // a failed read of the run is red, never assumed green
  expect(guardProof(proofRun, proofUrl, { FAKE_GH_FAIL: '1' }).result.status).toBe(1);
  // an unreadable document is red too
  const t = setup();
  writeFileSync(join(t.dir, 'proofrun.json'), 'not json');
  expect(t.run(['guard', 'success', 'skipped', 'false', '', '', proofUrl], { GITHUB_EVENT_NAME: 'push' }).status).toBe(
    1,
  );
});

test('guard: a train proof never rescues a gate that failed, said run=true, or a job that is not skipped', () => {
  const t = setup();
  writeFileSync(join(t.dir, 'proofrun.json'), JSON.stringify(proofRun));
  for (const [gate, gateRun] of [
    ['failure', ''],
    ['cancelled', ''],
    ['success', 'true'],
    ['success', ''],
  ] as [string, string][])
    expect(t.run(['guard', gate, 'skipped', gateRun, '', '', proofUrl], { GITHUB_EVENT_NAME: 'push' }).status).toBe(1);
  // a covering run still wins when both are named: the stricter wait applies
  const both = setup();
  writeFileSync(join(both.dir, 'proofrun.json'), JSON.stringify(proofRun));
  writeFileSync(
    join(both.dir, 'jobs.json'),
    JSON.stringify({ jobs: [{ name: 'Integration Tests', conclusion: 'cancelled' }] }),
  );
  expect(
    both.run(['guard', 'success', 'skipped', 'false', '5', '2026-12-11T13:00:00Z', proofUrl], {
      GITHUB_EVENT_NAME: 'push',
    }).status,
  ).toBe(1);
});

const greenNight = (t: ReturnType<typeof setup>) => {
  writeFileSync(join(t.parts, 'shard-1.log'), finishedShard1.join('\n'));
  writeFileSync(join(t.parts, 'shard-2.log'), finishedShard2.join('\n'));
  for (const shard of ['shard-1', 'shard-2']) writeFileSync(join(t.parts, `${shard}.tsv`), `${shard}\t0\t10\n`);
};

test('a red perf tier makes an otherwise green night red, and says so in the issue', () => {
  const t = setup();
  greenNight(t);
  const result = t.run(['verdict', t.parts, 'success'], { FY_NIGHTLY_PERF_RESULT: 'failure' });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('performance tests: failure');
  expect(t.calls().some(call => call.startsWith('issue create'))).toBe(true);
});

test('a red full-counts job makes an otherwise green night red, and says so in the issue', () => {
  const t = setup();
  greenNight(t);
  const result = t.run(['verdict', t.parts, 'success'], { FY_NIGHTLY_FULL_RESULT: 'failure' });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('full-count tests: failure');
  expect(t.calls().some(call => call.startsWith('issue create'))).toBe(true);
});

test('a green or skipped full-counts job changes nothing', () => {
  for (const full of ['success', 'skipped', '']) {
    const t = setup();
    greenNight(t);
    expect(t.run(['verdict', t.parts, 'success'], { FY_NIGHTLY_FULL_RESULT: full }).status).toBe(0);
  }
});

test('a green or skipped perf tier changes nothing', () => {
  for (const perf of ['success', 'skipped', '']) {
    const t = setup();
    greenNight(t);
    expect(t.run(['verdict', t.parts, 'success'], { FY_NIGHTLY_PERF_RESULT: perf }).status).toBe(0);
  }
});

test('a red night is assigned to the named owner: on a new issue and on one already open', () => {
  const fresh = setup();
  writeFileSync(join(fresh.parts, 'shard-1.log'), '');
  fresh.run(['verdict', fresh.parts, 'failure'], { FY_NIGHTLY_OWNER: 'night-owner' });
  expect(fresh.calls().find(call => call.startsWith('issue create'))).toContain('--assignee night-owner');
  const open = setup();
  writeFileSync(join(open.parts, 'shard-1.log'), '');
  writeFileSync(join(open.dir, 'issues.json'), '[{"number":7,"title":"Nightly full CI red"}]');
  open.run(['verdict', open.parts, 'failure'], { FY_NIGHTLY_OWNER: 'night-owner' });
  expect(open.calls().some(call => call.startsWith('issue edit 7 --add-assignee night-owner'))).toBe(true);
});

test('a covering run whose integration is green but whose performance tests failed does not vouch for a skipped push', () => {
  for (const [perf, status] of [
    ['failure', 1],
    ['timed_out', 1],
    ['success', 0],
    ['skipped', 0],
  ] as const) {
    const t = setup();
    writeFileSync(
      join(t.dir, 'jobs.json'),
      JSON.stringify({
        jobs: [
          { name: 'Integration Tests', conclusion: 'success' },
          { name: 'Performance Tests', conclusion: perf },
        ],
      }),
    );
    const result = t.run(['guard', 'success', 'skipped', 'false', '5'], { GITHUB_EVENT_NAME: 'push', ...GUARD_FAST });
    expect(result.status, `${perf}: ${result.stderr}`).toBe(status);
  }
});

test('the perf tier is a matrix of parts: any part that did not end green, or is missing, keeps a green integration from vouching', () => {
  for (const [listed, total, status] of [
    [['success', 'success', 'success'], 3, 0],
    [['success', 'skipped', 'success'], 3, 0],
    [['success', 'cancelled', 'success'], 3, 1],
    [['success', 'failure', 'success'], 3, 1],
    [['success', 'success', 'timed_out'], 3, 1],
    // a part ABSENT from the list reads as not green, never as success
    [['success'], 3, 1],
    [['success', 'success'], 3, 1],
  ] as const) {
    const t = setup();
    writeFileSync(
      join(t.dir, 'jobs.json'),
      JSON.stringify({
        jobs: [
          { name: 'Integration Tests', conclusion: 'success' },
          ...listed.map((conclusion, index) => ({
            name: `Performance Tests (${String(index + 1)}/${String(total)})`,
            conclusion,
          })),
        ],
      }),
    );
    const result = t.run(['guard', 'success', 'skipped', 'false', '5'], { GITHUB_EVENT_NAME: 'push', ...GUARD_FAST });
    expect(result.status, `${listed.join(',')} of ${String(total)}: ${result.stderr}`).toBe(status);
  }
});
