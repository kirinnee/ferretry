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
  expect(result.stderr).toContain('no Full CI covers');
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

test('gate: a push that no Full CI covers RUNS the set, even when a green or running run of the last 22 hours exists', () => {
  for (const job of ['success', 'active']) {
    const g = gateWith(setup(), 3, job, { GITHUB_EVENT_NAME: 'push', FY_NIGHTLY_GATE_INPUT: 'false' });
    expect(g.run).toBe('true');
  }
});

// THE PUSH'S COVER. The pushed commit is the merge of a pull request into the base; it is covered when that pull request's head
// has a successful `Full CI` check whose job log says it tested exactly this push's first parent.
const SHA = 'a'.repeat(40);
const PARENT = 'b'.repeat(40);
const HEAD = 'c'.repeat(40);
const OLD_BASE = 'd'.repeat(40);
const checkRun = (job: number, conclusion: string, completed: string) => ({
  name: 'Full CI',
  conclusion,
  completed_at: completed,
  details_url: `https://github.com/o/r/actions/runs/${job + 1000}/job/${job}`,
});
const mergeLog = (head: string, base: string) =>
  `2026-12-11T13:07:46Z HEAD is now at b33b2ad Merge ${head} into ${base}\n`;
const coverWith = (
  opts: {
    parents?: string[];
    pulls?: object[] | null;
    checks?: object[] | null;
    logs?: Record<number, string>;
    env?: Record<string, string>;
  } = {},
) => {
  const t = setup();
  const {
    parents = [PARENT],
    pulls = [
      {
        merged_at: '2026-12-11T13:29:32Z',
        base: { ref: 'rebuild/5.0-after' },
        merge_commit_sha: SHA,
        head: { sha: HEAD },
      },
    ],
    checks = [checkRun(7, 'success', '2026-12-11T13:07:49Z')],
    logs = { 7: mergeLog(HEAD, PARENT) },
    env = {},
  } = opts;
  writeFileSync(join(t.dir, 'commit.json'), JSON.stringify({ parents: parents.map(sha => ({ sha })) }));
  if (pulls !== null) writeFileSync(join(t.dir, 'pulls.json'), JSON.stringify(pulls));
  if (checks !== null) writeFileSync(join(t.dir, 'checks.json'), JSON.stringify({ check_runs: checks }));
  for (const [job, text] of Object.entries(logs)) writeFileSync(join(t.dir, `log-${job}.txt`), text);
  const result = t.run(['gate'], {
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REF_NAME: 'rebuild/5.0-after',
    GITHUB_SHA: SHA,
    ...env,
  });
  return { result, output: t.output(), summary: readFileSync(join(t.dir, 'summary'), 'utf8') };
};

test("gate: a push whose pull request passed Full CI against THIS push's base is covered: skipped, names the run", () => {
  const { result, output, summary } = coverWith();
  expect(result.status).toBe(0);
  expect(output).toContain('run=false');
  expect(output).toContain('covered_by=1007');
  expect(output).toContain('covered_kind=full-ci');
  expect(summary).toContain('covered by run 1007');
});

test('gate: a later skipped or cancelled Full CI never hides an earlier pass, and an older pass on the right base is found', () => {
  const { output } = coverWith({
    checks: [
      checkRun(9, 'skipped', '2026-12-11T14:00:00Z'),
      checkRun(8, 'success', '2026-12-11T13:30:00Z'),
      checkRun(7, 'success', '2026-12-11T13:00:00Z'),
    ],
    logs: { 8: mergeLog(HEAD, OLD_BASE), 7: mergeLog(HEAD, PARENT) },
  });
  expect(output).toContain('covered_by=1007');
});

test('gate: a push is NOT covered (the set runs) with no Full CI, a Full CI against an older base, or no pull request', () => {
  const none = coverWith({ checks: [] });
  expect(none.output).toContain('run=true');
  expect(none.summary).toContain('no successful Full CI');
  // a Full CI that is not a success (failed, cancelled, skipped) is no cover
  for (const bad of ['failure', 'cancelled', 'skipped'])
    expect(coverWith({ checks: [checkRun(7, bad, '2026-12-11T13:07:49Z')] }).output).toContain('run=true');
  // passed, but against an older base
  const older = coverWith({ logs: { 7: mergeLog(HEAD, OLD_BASE) } });
  expect(older.output).toContain('run=true');
  expect(older.summary).toContain('not this push');
  // a direct push, a pull request merged into another branch, or one whose merge commit is another commit
  expect(coverWith({ pulls: [] }).output).toContain('run=true');
  const open = { merged_at: null, base: { ref: 'rebuild/5.0-after' }, merge_commit_sha: SHA, head: { sha: HEAD } };
  const other = { merged_at: 'x', base: { ref: 'main' }, merge_commit_sha: SHA, head: { sha: HEAD } };
  const elsewhere = {
    merged_at: 'x',
    base: { ref: 'rebuild/5.0-after' },
    merge_commit_sha: 'e'.repeat(40),
    head: { sha: HEAD },
  };
  for (const pull of [open, other, elsewhere]) expect(coverWith({ pulls: [pull] }).output).toContain('run=true');
  // a log of a different head
  expect(coverWith({ logs: { 7: mergeLog('f'.repeat(40), PARENT) } }).output).toContain('run=true');
});

test('gate: a push whose cover cannot be read from GitHub RUNS the set (a broken check never skips)', () => {
  // every endpoint failing
  const broken = coverWith({ env: { FAKE_GH_FAIL: '1' } });
  expect(broken.result.status).toBe(0);
  expect(broken.output).toContain('run=true');
  expect(broken.output).not.toContain('run=false');
  // the log of the Full CI job is gone (retention) or the commit has no parent
  const noLog = coverWith({ logs: {} });
  expect(noLog.output).toContain('run=true');
  expect(noLog.summary).toContain('could not read the tested base');
  expect(coverWith({ parents: [] }).output).toContain('run=true');
  // the check list is unreadable
  expect(coverWith({ checks: null }).output).toContain('run=true');
  expect(coverWith({ pulls: null }).output).toContain('run=true');
});

test('verdict and guard: a push covered by a Full CI is green, says "covered by run N", and touches no issue', () => {
  const t = setup();
  const verdict = t.run(['verdict', t.parts, 'skipped', 'skipped', 'full-ci', '1007'], { GITHUB_EVENT_NAME: 'push' });
  expect(verdict.status).toBe(0);
  expect(readFileSync(join(t.dir, 'summary'), 'utf8')).toContain('covered by run 1007');
  expect(t.calls().some(call => call.startsWith('issue'))).toBe(false);
  const guard = setup().run(['guard', 'success', 'skipped', 'false', '1007', 'full-ci'], { GITHUB_EVENT_NAME: 'push' });
  expect(guard.status).toBe(0);
  // the cover is never re-read from the integration job (a pull request run has none of the gate's shape)
  const guardT = setup();
  guardT.run(['guard', 'success', 'skipped', 'false', '1007', 'full-ci'], { GITHUB_EVENT_NAME: 'push' });
  expect(guardT.calls().filter(call => call.includes('/jobs'))).toHaveLength(0);
  // an unnamed cover, or a skip with no covered-kind, is still red
  expect(
    setup().run(['verdict', t.parts, 'skipped', 'skipped', 'full-ci', ''], { GITHUB_EVENT_NAME: 'push' }).status,
  ).toBe(1);
  expect(setup().run(['verdict', t.parts, 'skipped', 'skipped', '', ''], { GITHUB_EVENT_NAME: 'push' }).status).toBe(1);
  expect(
    setup().run(['guard', 'success', 'skipped', 'false', '', 'full-ci'], { GITHUB_EVENT_NAME: 'push' }).status,
  ).toBe(1);
});

test('the nightly dispatcher: a main workflow that dispatches int-after.yaml on the rebuild branch', () => {
  const root = join(import.meta.dir, '..', '..', '.github', 'workflows');
  const nightly = readFileSync(join(root, 'int-after-nightly.yaml'), 'utf8');
  expect(nightly).toContain("cron: '7 10 * * *'");
  expect(nightly).toContain('gh workflow run int-after.yaml');
  expect(nightly).toContain('--ref rebuild/5.0-after');
  expect(nightly).toContain('actions: write');
  // int-after.yaml itself has no schedule: it never fires from a non-default branch
  expect(/\n {2}schedule:/u.test(readFileSync(join(root, 'int-after.yaml'), 'utf8'))).toBe(false);
});

test('gate: a gated dispatch is skipped when a run has a green or still-going full set from the last 22 hours, and names it', () => {
  for (const job of ['success', 'active']) {
    const g = gateWith(setup(), 3, job);
    expect(g.run).toBe('false');
  }
  const t = setup();
  gateWith(t, 3, 'success');
  expect(t.output()).toContain('covered_by=5');
  expect(t.output()).toContain('covered_kind=day');
});

test('gate: a gated dispatch runs when the last run is older than 22 hours, its job was skipped, or it was red', () => {
  expect(gateWith(setup(), 30, 'success').run).toBe('true');
  expect(gateWith(setup(), 3, 'skipped').run).toBe('true');
  expect(gateWith(setup(), 3, null).run).toBe('true');
  // A failed, timed-out or cancelled run does not take the day: the next push proves the fix.
  for (const job of ['failure', 'cancelled', 'timed_out']) expect(gateWith(setup(), 3, job).run).toBe('true');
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
  expect(gateWith(setup(), 3, 'success', { GITHUB_EVENT_NAME: 'schedule' }).run).toBe('true');
  expect(gateWith(setup(), 3, 'success', { GITHUB_EVENT_NAME: 'push' }).run).toBe('true');
  expect(
    gateWith(setup(), 3, 'success', { GITHUB_EVENT_NAME: 'workflow_dispatch', FY_NIGHTLY_GATE_INPUT: 'false' }).run,
  ).toBe('true');
  expect(
    gateWith(setup(), 3, 'success', { GITHUB_EVENT_NAME: 'workflow_dispatch', FY_NIGHTLY_GATE_INPUT: 'true' }).run,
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
