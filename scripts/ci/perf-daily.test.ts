import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// perf-daily.sh decides three things for perf-daily.yaml (the speed checks, once a day): whether a push measures (`gate`), whether the
// day is red (`verdict`), and what a timer outside GitHub should say (`watch`). Each runs against a FAKE `gh` that applies the script's
// own `--jq` filter to a fixture, so the real filters are what is under test.
const REPO = join(import.meta.dir, '..', '..');
const SCRIPT = join(import.meta.dir, 'perf-daily.sh');
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// FAKE_GH_FAIL: `all` or a comma list of `runs`, `jobs`, `logs`, `commits`, `view` makes that call fail.
const FAKE_GH = `#!/usr/bin/env bash
# one line per call, though a jq program spans several
printf '%s\\n' "\${*//$'\\n'/ }" >>"$FAKE_DIR/calls"
fails=",\${FAKE_GH_FAIL:-},"
broken() { [[ $fails == *,all,* || $fails == *,$1,* ]]; }
jq_expr="."
args=("$@")
for ((i = 0; i < \${#args[@]}; i++)); do [[ \${args[i]} == --jq ]] && jq_expr=\${args[i + 1]}; done
case "$1 $2" in
api\\ *)
  url=""
  for a in "\${args[@]:1}"; do [[ $a == --* ]] && continue; url=$a; break; done
  case "$url" in
  */actions/jobs/*/logs) broken logs && exit 1; id=\${url%/logs}; cat "$FAKE_DIR/log-\${id##*/}.txt" || exit 1 ;;
  */actions/runs/*/jobs*) broken jobs && exit 1; id=\${url#*/actions/runs/}; id=\${id%%/*}
    file="$FAKE_DIR/jobs-$id.json"; [[ -f $file ]] || file="$FAKE_DIR/jobs-none.json"
    jq -r "$jq_expr" "$file" ;;
  */actions/workflows/*/runs*) broken runs && exit 1; jq -r "$jq_expr" "$FAKE_DIR/runs.json" ;;
  */commits\\?*) broken commits && exit 1; jq -r "$jq_expr" "$FAKE_DIR/commits.json" ;;
  *) exit 1 ;;
  esac ;;
repo\\ view) broken view && exit 1; echo "o/r" ;;
issue\\ list) jq -r "$jq_expr" "$FAKE_DIR/issues.json" ;;
*) exit 0 ;;
esac
`;

const ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString().replace(/\.\d{3}Z$/u, 'Z');
type Conclusion = string | null;
const gateJob = { id: 900, name: 'Gate', conclusion: 'success' };
// The jobs of one run: the gate, then `Speed Tests (i/n)` for each given conclusion (null = still going).
const jobsOf = (conclusions: Conclusion[], total = conclusions.length, gate: Conclusion = 'success') => ({
  jobs: [
    { ...gateJob, conclusion: gate },
    ...conclusions.map((conclusion, index) => ({
      id: 1000 + index + 1,
      name: `Speed Tests (${String(index + 1)}/${String(total)})`,
      conclusion,
    })),
  ],
});
const six = (...overrides: [number, Conclusion][]) => {
  const list: Conclusion[] = ['success', 'success', 'success', 'success', 'success', 'success'];
  for (const [part, conclusion] of overrides) list[part - 1] = conclusion;
  return list;
};
// What GitHub lists for a push the gate skipped: the speed job is ONE skipped job whose name was never expanded.
const skippedPush = {
  jobs: [gateJob, { id: 2000, name: 'Speed Tests (${{ matrix.part }}/${{ matrix.parts }})', conclusion: 'skipped' }],
};

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'fy-perf-daily-'));
  dirs.push(dir);
  const bin = join(dir, 'bin');
  const work = join(dir, 'work');
  const results = join(work, 'results');
  for (const path of [bin, results]) mkdirSync(path, { recursive: true });
  writeFileSync(join(bin, 'gh'), FAKE_GH);
  chmodSync(join(bin, 'gh'), 0o755);
  const put = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value));
  put('runs.json', { workflow_runs: [] });
  put('jobs-none.json', { jobs: [] });
  put('issues.json', []);
  put('commits.json', []);
  const runs = (list: { id: number; started: string }[]) =>
    put('runs.json', {
      workflow_runs: list.map(run => ({
        id: run.id,
        run_started_at: run.started,
        html_url: `https://github.com/o/r/actions/runs/${String(run.id)}`,
      })),
    });
  const env = (extra: Record<string, string>) => ({
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    HOME: dir,
    FAKE_DIR: dir,
    GITHUB_REPOSITORY: 'o/r',
    GITHUB_RUN_ID: '100',
    GITHUB_SHA: 'abc123',
    GITHUB_REF_NAME: 'rebuild/5.0-after',
    GITHUB_EVENT_NAME: 'push',
    GITHUB_OUTPUT: join(dir, 'output'),
    GITHUB_STEP_SUMMARY: join(dir, 'summary'),
    ...extra,
  });
  const run = (args: string[], extra: Record<string, string> = {}) =>
    spawnSync('bash', [SCRIPT, ...args], { cwd: work, encoding: 'utf8', env: env(extra) });
  // The way a timer feeds it: the script text on stdin, no clone, no GITHUB_* variables.
  const piped = (extra: Record<string, string> = {}) =>
    spawnSync('bash', ['-s', 'watch'], {
      cwd: dir,
      encoding: 'utf8',
      input: readFileSync(SCRIPT, 'utf8'),
      env: { PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: dir, FAKE_DIR: dir, ...extra },
    });
  const read = (name: string) => {
    try {
      return readFileSync(join(dir, name), 'utf8');
    } catch {
      return '';
    }
  };
  const calls = () => (read('calls') === '' ? [] : read('calls').trim().split('\n'));
  return { dir, work, results, put, runs, run, piped, read, calls, output: () => read('output') };
};
type T = ReturnType<typeof setup>;

// ----- gate -----------------------------------------------------------------------------------------------------------------

test('gate: a push measures when no run of the last 24 h exists', () => {
  const t = setup();
  const result = t.run(['gate']);
  expect(result.status).toBe(0);
  expect(t.output()).toBe('run=true\n');
});

test('gate: a push skips under a run that FINISHED measuring GREEN, and says "measured by run <id> (started <time>)"', () => {
  const t = setup();
  const started = ago(5);
  t.runs([{ id: 5, started }]);
  t.put('jobs-5.json', jobsOf(six()));
  const result = t.run(['gate']);
  expect(result.status).toBe(0);
  expect(t.output()).toBe(`run=false\ncovered_by=5\ncovered_at=${started}\n`);
  expect(t.read('summary')).toContain(`measured by run 5 (started ${started})`);
});

test('gate: a RED finished run holds the day too (a dispatch proves a fix), and says it is red', () => {
  const t = setup();
  t.runs([{ id: 5, started: ago(5) }]);
  t.put('jobs-5.json', jobsOf(six([3, 'failure'])));
  t.run(['gate']);
  expect(t.output()).toContain('run=false');
  expect(t.read('summary')).toContain('measured by run 5');
  expect(t.read('summary')).toContain('RED');
});

test('gate: a run still going holds the day, a part or the gate itself', () => {
  for (const jobs of [jobsOf(six([2, null], [5, 'failure'])), jobsOf([], 0, null)]) {
    const t = setup();
    t.runs([{ id: 5, started: ago(1) }]);
    t.put('jobs-5.json', jobs);
    t.run(['gate']);
    expect(t.output()).toContain('run=false');
    expect(t.output()).toContain('covered_by=5');
    expect(t.read('summary')).toContain('still going');
  }
});

test('gate: a run whose gate just said run, before GitHub lists its parts, is going; one already judged without parts is not', () => {
  const t = setup();
  t.runs([{ id: 5, started: ago(0) }]);
  t.put('jobs-5.json', { jobs: [gateJob] });
  t.run(['gate']);
  expect(t.output()).toContain('covered_by=5');
  const judged = setup();
  judged.runs([{ id: 5, started: ago(0) }]);
  judged.put('jobs-5.json', { jobs: [gateJob, { id: 901, name: 'Verdict', conclusion: 'failure' }] });
  judged.run(['gate']);
  expect(judged.output()).toBe('run=true\n');
});

test('gate: a part cancelled, a part timed out, or a part missing holds NOTHING: the push measures', () => {
  for (const jobs of [
    jobsOf(six([4, 'cancelled'])),
    jobsOf(six([6, 'timed_out'])),
    jobsOf(six([2, 'cancelled'], [3, 'failure'])),
    jobsOf(['success', 'success', 'success', 'success', 'success'], 6),
    jobsOf(['failure', 'failure'], 6),
  ]) {
    const t = setup();
    t.runs([{ id: 5, started: ago(5) }]);
    t.put('jobs-5.json', jobs);
    t.run(['gate']);
    expect(t.output()).toBe('run=true\n');
  }
});

test('gate: a skipped push, a run that never measured and the current run hold nothing', () => {
  const t = setup();
  t.runs([
    { id: 100, started: ago(0) },
    { id: 7, started: ago(2) },
    { id: 6, started: ago(3) },
  ]);
  t.put('jobs-100.json', jobsOf(six()));
  t.put('jobs-7.json', skippedPush);
  t.put('jobs-6.json', { jobs: [{ ...gateJob, conclusion: 'failure' }] });
  t.run(['gate']);
  expect(t.output()).toBe('run=true\n');
});

test('gate: the newest run that holds the day is the one named, past a skipped one and a cancelled one', () => {
  const t = setup();
  t.runs([
    { id: 9, started: ago(1) },
    { id: 8, started: ago(2) },
    { id: 7, started: ago(3) },
    { id: 6, started: ago(4) },
  ]);
  t.put('jobs-9.json', skippedPush);
  t.put('jobs-8.json', jobsOf(six([1, 'cancelled'])));
  t.put('jobs-7.json', jobsOf(six()));
  t.put('jobs-6.json', jobsOf(six([1, 'failure'])));
  t.run(['gate']);
  expect(t.output()).toContain('covered_by=7');
});

test('gate: a run older than 24 h holds nothing, and FY_PERF_DAILY_HOURS moves the line', () => {
  const t = setup();
  t.runs([{ id: 5, started: ago(25) }]);
  t.put('jobs-5.json', jobsOf(six()));
  t.run(['gate']);
  expect(t.output()).toBe('run=true\n');
  const wider = setup();
  wider.runs([{ id: 5, started: ago(25) }]);
  wider.put('jobs-5.json', jobsOf(six()));
  wider.run(['gate'], { FY_PERF_DAILY_HOURS: '48' });
  expect(wider.output()).toContain('run=false');
});

test('gate: a gate that cannot ask GitHub MEASURES, for the run list and for the jobs, and says so', () => {
  for (const failing of ['all', 'runs', 'jobs']) {
    const t = setup();
    t.runs([{ id: 5, started: ago(1) }]);
    t.put('jobs-5.json', jobsOf(six()));
    const result = t.run(['gate'], { FAKE_GH_FAIL: failing });
    expect(result.status).toBe(0);
    expect(t.output()).toBe('run=true\n');
    expect(t.read('summary')).toContain('measuring');
  }
});

test('gate: a dispatch ALWAYS measures, whatever the day holds, and asks GitHub nothing', () => {
  const t = setup();
  t.runs([{ id: 5, started: ago(1) }]);
  t.put('jobs-5.json', jobsOf(six([1, 'failure'])));
  const result = t.run(['gate'], { GITHUB_EVENT_NAME: 'workflow_dispatch' });
  expect(result.status).toBe(0);
  expect(t.output()).toBe('run=true\n');
  expect(t.calls()).toEqual([]);
});

test('gate: it reads the runs of THIS workflow on THIS branch, 50 at most', () => {
  const t = setup();
  t.run(['gate'], { GITHUB_REF_NAME: 'zz/probe' });
  expect(t.calls()[0]).toContain('repos/o/r/actions/workflows/perf-daily.yaml/runs?branch=zz/probe&per_page=50');
});

// ----- verdict --------------------------------------------------------------------------------------------------------------

const OVER = [
  '### Performance Tests: 2 over budget in 1 file(s)',
  '- packages/x/tests/perf/hypermedia-size.test.ts',
  '    attempt 1: 9100 ms FAIL  the page stays under 10 kB',
  '↻ perf: re-running 1 failing file(s) once, one process each',
  '- packages/x/tests/perf/hypermedia-size.test.ts: re-run FAILED (exit 1)',
  '    attempt 2: 9300 ms FAIL  the page stays under 10 kB',
  '- packages/x/tests/perf/hypermedia-size.test.ts: why it failed (attempt 2):',
  '    (fail) the page stays under 10 kB [9300.00ms]',
  '    Expected: < 8000',
  '    Received: 9300',
  'perf-failed: packages/x/tests/perf/hypermedia-size.test.ts',
].join('\n');
const part = (t: T, index: number, summary: string) => {
  mkdirSync(join(t.results, `perf-results-${String(index)}`), { recursive: true });
  writeFileSync(join(t.results, `perf-results-${String(index)}`, 'summary.md'), summary);
};
const issueCalls = (t: T) => t.calls().filter(call => call.startsWith('issue ') || call.startsWith('label '));
const verdict = (t: T, gate: string, gateRun: string, speed: string, extra: Record<string, string> = {}) =>
  t.run(['verdict', 'results', gate, gateRun, speed], extra);
const body = (t: T) => readFileSync(join(t.results, 'report.md.issue'), 'utf8');

test('verdict: a green day closes the open issue by its exact title and opens nothing', () => {
  const t = setup();
  t.put('issues.json', [
    { number: 7, title: 'Daily speed check red' },
    { number: 8, title: 'Nightly full CI red' },
  ]);
  const result = verdict(t, 'success', 'true', 'success');
  expect(result.status).toBe(0);
  expect(issueCalls(t).filter(call => call.startsWith('issue close'))).toEqual([
    expect.stringContaining('issue close 7 --comment Green again:'),
  ]);
  expect(issueCalls(t).some(call => call.startsWith('issue create') || call.startsWith('issue comment'))).toBe(false);
});

test('verdict: a green day with no open issue touches nothing beyond looking', () => {
  const t = setup();
  expect(verdict(t, 'success', 'true', 'success').status).toBe(0);
  expect(issueCalls(t).map(call => call.split(' ')[1])).toEqual(['list']);
});

test('verdict: a failing file is RED, says it is over its budget, and the new issue names the file and its numbers', () => {
  const t = setup();
  part(t, 3, OVER);
  part(t, 1, '✅ perf: all 24 files within budget\n');
  const result = verdict(t, 'success', 'true', 'failure', { FY_PERF_DAILY_OWNER: 'the-owner' });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('a measurement is over its budget');
  const create = t.calls().find(call => call.startsWith('issue create'));
  expect(create).toContain('--title Daily speed check red');
  expect(create).toContain('--label speed-red');
  expect(create).toContain('--assignee the-owner');
  expect(t.calls().some(call => call.startsWith('label create speed-red'))).toBe(true);
  const text = body(t);
  expect(text).toContain('a measurement is over its budget');
  expect(text).toContain('- `packages/x/tests/perf/hypermedia-size.test.ts`');
  expect(text).toContain('attempt 2: 9300 ms FAIL');
  expect(text).toContain('Expected: < 8000');
  expect(text).toContain('Received: 9300');
  expect(text).toContain('## perf-results-3');
  expect(text).not.toContain('## perf-results-1');
  expect(t.read('summary')).toContain('Received: 9300');
});

test('verdict: a red day comments on the issue already open instead of opening a second one, and assigns it', () => {
  const t = setup();
  t.put('issues.json', [{ number: 7, title: 'Daily speed check red' }]);
  part(t, 2, OVER);
  const result = verdict(t, 'success', 'true', 'failure', { FY_PERF_DAILY_OWNER: 'the-owner' });
  expect(result.status).toBe(1);
  expect(t.calls().some(call => call.startsWith('issue comment 7 --body-file'))).toBe(true);
  expect(t.calls().some(call => call.startsWith('issue edit 7 --add-assignee the-owner'))).toBe(true);
  expect(t.calls().some(call => call.startsWith('issue create'))).toBe(false);
});

test('verdict: a cancelled speed job is RED and says "the run did not finish", naming the part', () => {
  const t = setup();
  t.put('jobs-100.json', jobsOf(six([4, 'cancelled'])));
  const result = verdict(t, 'success', 'true', 'cancelled');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('the run did not finish');
  expect(result.stderr).not.toContain('over its budget');
  expect(body(t)).toContain('Speed Tests (4/6): cancelled');
  expect(t.calls().some(call => call.startsWith('issue create'))).toBe(true);
});

test('verdict: a part that failed beside one that never finished says both', () => {
  const t = setup();
  part(t, 2, OVER);
  t.put('jobs-100.json', jobsOf(six([2, 'failure'], [5, 'cancelled'])));
  const result = verdict(t, 'success', 'true', 'failure');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('a measurement is over its budget, and the run did not finish');
  expect(body(t)).toContain('Speed Tests (5/6): cancelled');
  expect(body(t)).toContain('hypermedia-size.test.ts');
});

test('verdict: a part missing from the run is named as missing', () => {
  const t = setup();
  t.put('jobs-100.json', jobsOf(['success', 'success', 'success', 'success'], 6));
  const result = verdict(t, 'success', 'true', 'cancelled');
  expect(result.status).toBe(1);
  expect(body(t)).toContain('2 of 6 parts are missing');
});

test('verdict: speed skipped though the gate said run is RED', () => {
  const t = setup();
  const result = verdict(t, 'success', 'true', 'skipped');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('the run did not finish');
  expect(result.stderr).toContain('skipped though the gate said run');
  expect(t.calls().some(call => call.startsWith('issue create'))).toBe(true);
});

test('verdict: a failure that names no file still says so, and points at the artifacts', () => {
  const t = setup();
  const result = verdict(t, 'success', 'true', 'failure');
  expect(result.status).toBe(1);
  expect(body(t)).toContain('No failing file was named');
});

test('verdict: a gate that did not succeed is RED, whatever else is known, and files the issue', () => {
  for (const gate of ['failure', 'cancelled', 'skipped']) {
    const t = setup();
    const result = verdict(t, gate, '', 'skipped');
    expect(result.status, gate).toBe(1);
    expect(result.stderr).toContain(`the gate did not succeed (${gate})`);
    expect(t.calls().some(call => call.startsWith('issue create'))).toBe(true);
  }
  const odd = setup();
  expect(verdict(odd, 'success', '', 'skipped').status).toBe(1);
});

test('verdict: a gate cancelled by a NEWER push is superseded: green, names that run, touches no issue', () => {
  const t = setup();
  t.runs([
    { id: 102, started: ago(0) },
    { id: 101, started: ago(0) },
    { id: 100, started: ago(0) },
  ]);
  const result = verdict(t, 'cancelled', '', 'skipped');
  expect(result.status).toBe(0);
  expect(t.read('summary')).toContain('superseded by run 102');
  expect(issueCalls(t)).toEqual([]);
});

test('verdict: a cancelled gate stays RED with no newer run, when GitHub cannot be asked, and on a dispatch', () => {
  const older = setup();
  older.runs([
    { id: 100, started: ago(0) },
    { id: 99, started: ago(1) },
  ]);
  expect(verdict(older, 'cancelled', '', 'skipped').status).toBe(1);
  const cases: Record<string, string>[] = [{ FAKE_GH_FAIL: 'runs' }, { GITHUB_EVENT_NAME: 'workflow_dispatch' }];
  for (const extra of cases) {
    const t = setup();
    t.runs([{ id: 101, started: ago(0) }]);
    expect(verdict(t, 'cancelled', '', 'skipped', extra).status).toBe(1);
    expect(t.calls().some(call => call.startsWith('issue create'))).toBe(true);
  }
  // Only a CANCELLED gate can have been replaced: one that failed is red though a newer run exists.
  const failed = setup();
  failed.runs([{ id: 101, started: ago(0) }]);
  expect(verdict(failed, 'failure', '', 'skipped').status).toBe(1);
});

test('verdict: the gate said no is green, names the run that measured, and touches no issue at all', () => {
  const t = setup();
  t.put('issues.json', [{ number: 7, title: 'Daily speed check red' }]);
  const result = verdict(t, 'success', 'false', 'skipped', {});
  expect(result.status).toBe(0);
  expect(t.calls()).toEqual([]);
  const named = t.run(['verdict', 'results', 'success', 'false', 'skipped', '5', '2026-12-24T01:02:03Z']);
  expect(named.status).toBe(0);
  expect(t.read('summary')).toContain('measured by run 5 (started 2026-12-24T01:02:03Z)');
  expect(t.calls()).toEqual([]);
});

test('verdict: FY_PERF_DAILY_ISSUE_TITLE renames the issue, so a probe never touches the real one', () => {
  const t = setup();
  t.put('issues.json', [{ number: 7, title: 'Daily speed check red' }]);
  verdict(t, 'success', 'true', 'failure', { FY_PERF_DAILY_ISSUE_TITLE: 'PROBE Daily speed check red' });
  expect(t.calls().find(call => call.startsWith('issue create'))).toContain('--title PROBE Daily speed check red');
  expect(t.calls().some(call => call.startsWith('issue comment 7'))).toBe(false);
});

// ----- watch ----------------------------------------------------------------------------------------------------------------

const REPO_ENV = { FY_PERF_DAILY_REPO: 'o/r' };
const onlyReads = (t: T) =>
  expect(t.calls().every(call => call.startsWith('api ') || call.startsWith('repo view'))).toBe(true);
const pushed = (t: T) => t.put('commits.json', [{ sha: 'a' }]);
const runUrl = (id: number) => `https://github.com/o/r/actions/runs/${String(id)}`;

test('watch: all well is SILENT, exit 0, and it only reads', () => {
  const t = setup();
  pushed(t);
  t.runs([{ id: 5, started: ago(3) }]);
  t.put('jobs-5.json', jobsOf(six()));
  const result = t.piped(REPO_ENV);
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('');
  expect(result.stderr).toBe('');
  onlyReads(t);
});

test('watch: the newest measured run being red prints ONE line: run id, url and the first failing files', () => {
  const t = setup();
  pushed(t);
  t.runs([
    { id: 6, started: ago(1) },
    { id: 5, started: ago(3) },
  ]);
  t.put('jobs-6.json', skippedPush);
  t.put('jobs-5.json', jobsOf(six([2, 'failure'], [4, 'failure'])));
  writeFileSync(
    join(t.dir, 'log-1002.txt'),
    '2026-12-24T01:00:00.1Z perf-failed: packages/x/a.test.ts packages/x/b.test.ts\n',
  );
  writeFileSync(
    join(t.dir, 'log-1004.txt'),
    '2026-12-24T01:00:00.1Z perf-failed: packages/x/c.test.ts packages/x/d.test.ts\n',
  );
  const result = t.piped(REPO_ENV);
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(
    `red 5 ${runUrl(5)} packages/x/a.test.ts, packages/x/b.test.ts, packages/x/c.test.ts, +1 more\n`,
  );
  onlyReads(t);
});

test('watch: a red run whose log cannot be read still says red, naming the failed part', () => {
  const t = setup();
  pushed(t);
  t.runs([{ id: 5, started: ago(3) }]);
  t.put('jobs-5.json', jobsOf(six([2, 'failure'])));
  const result = t.piped({ ...REPO_ENV, FAKE_GH_FAIL: 'logs' });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(`red 5 ${runUrl(5)} Speed Tests (2/6) failed\n`);
});

test('watch: an UNFINISHED newest measured run (cancelled, timed out, a part missing) is red: "did not finish"', () => {
  for (const jobs of [
    jobsOf(six([3, 'cancelled'])),
    jobsOf(six([3, 'timed_out'])),
    jobsOf(['success', 'success'], 6),
  ]) {
    const t = setup();
    pushed(t);
    t.runs([
      { id: 5, started: ago(3) },
      { id: 4, started: ago(10) },
    ]);
    t.put('jobs-5.json', jobs);
    t.put('jobs-4.json', jobsOf(six()));
    const result = t.piped(REPO_ENV);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`red 5 ${runUrl(5)} did not finish\n`);
  }
});

test('watch: a run still going is not judged, and a green run newer than a red one makes it quiet again', () => {
  const going = setup();
  pushed(going);
  going.runs([
    { id: 6, started: ago(1) },
    { id: 5, started: ago(3) },
  ]);
  going.put('jobs-6.json', jobsOf(six([2, null])));
  going.put('jobs-5.json', jobsOf(six()));
  expect(going.piped(REPO_ENV).stdout).toBe('');
  const fixed = setup();
  pushed(fixed);
  fixed.runs([
    { id: 6, started: ago(1) },
    { id: 5, started: ago(3) },
  ]);
  fixed.put('jobs-6.json', jobsOf(six()));
  fixed.put('jobs-5.json', jobsOf(six([1, 'failure'])));
  expect(fixed.piped(REPO_ENV).stdout).toBe('');
});

test('watch: a push in the last 24 h and no run that FINISHED measuring in 36 h prints "silent <hours> h"', () => {
  const t = setup();
  pushed(t);
  t.runs([
    { id: 6, started: ago(2) },
    { id: 5, started: ago(40.5) },
  ]);
  t.put('jobs-6.json', skippedPush);
  t.put('jobs-5.json', jobsOf(six()));
  const result = t.piped(REPO_ENV);
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('silent 40 h\n');
});

test('watch: nothing has ever measured, with a push in the last 24 h, is silent for at least 36 h', () => {
  const t = setup();
  pushed(t);
  expect(t.piped(REPO_ENV).stdout).toBe('silent 36 h\n');
});

test('watch: a run that finished measuring inside 36 h is not silence, and an unfinished one is not a finished one', () => {
  const fresh = setup();
  pushed(fresh);
  fresh.runs([{ id: 5, started: ago(30) }]);
  fresh.put('jobs-5.json', jobsOf(six()));
  expect(fresh.piped(REPO_ENV).stdout).toBe('');
  const cancelled = setup();
  pushed(cancelled);
  cancelled.runs([{ id: 5, started: ago(30) }]);
  cancelled.put('jobs-5.json', jobsOf(six([1, 'cancelled'])));
  expect(cancelled.piped(REPO_ENV).stdout).toBe(`red 5 ${runUrl(5)} did not finish\nsilent 36 h\n`);
});

test('watch: NO push in the last 24 h is quiet, however long ago the last measure finished', () => {
  const t = setup();
  t.runs([{ id: 5, started: ago(100) }]);
  t.put('jobs-5.json', jobsOf(six()));
  const result = t.piped(REPO_ENV);
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('');
  expect(t.calls().some(call => call.includes('/commits?sha=rebuild/5.0-after&since='))).toBe(true);
});

test('watch: red AND silent are two lines, one per bad state', () => {
  const t = setup();
  pushed(t);
  t.runs([{ id: 5, started: ago(50) }]);
  t.put('jobs-5.json', jobsOf(six([1, 'failure'])));
  writeFileSync(join(t.dir, 'log-1001.txt'), 'perf-failed: packages/x/a.test.ts\n');
  expect(t.piped(REPO_ENV).stdout).toBe(`red 5 ${runUrl(5)} packages/x/a.test.ts\nsilent 50 h\n`);
});

test('watch: GitHub that cannot be asked is exit 1, ONE stderr line, nothing on stdout, whichever call broke', () => {
  for (const failing of ['all', 'runs', 'jobs', 'commits']) {
    const t = setup();
    pushed(t);
    t.runs([{ id: 5, started: ago(3) }]);
    t.put('jobs-5.json', jobsOf(six([1, 'cancelled'])));
    const result = t.piped({ ...REPO_ENV, FAKE_GH_FAIL: failing });
    expect(result.status, failing).toBe(1);
    expect(result.stdout, failing).toBe('');
    expect(result.stderr.trim().split('\n'), failing).toHaveLength(1);
  }
  const noRepo = setup();
  const result = noRepo.piped({ FAKE_GH_FAIL: 'view' });
  expect(result.status).toBe(1);
  expect(result.stderr.trim().split('\n')).toHaveLength(1);
});

test('watch: the repository comes from `gh repo view` and the branch from rebuild/5.0-after unless env says otherwise', () => {
  const t = setup();
  t.piped();
  expect(t.calls()[0]).toBe('repo view --json nameWithOwner --jq .nameWithOwner');
  expect(t.calls()[1]).toContain(
    'repos/o/r/actions/workflows/perf-daily.yaml/runs?branch=rebuild/5.0-after&per_page=50',
  );
  const other = setup();
  other.piped({ FY_PERF_DAILY_REPO: 'x/y', FY_PERF_DAILY_BRANCH: 'zz/probe', GITHUB_REF_NAME: 'ignored' });
  expect(other.calls().some(call => call.includes('repo view'))).toBe(false);
  expect(other.calls()[0]).toContain('repos/x/y/actions/workflows/perf-daily.yaml/runs?branch=zz/probe&per_page=50');
});

// ----- the files around it --------------------------------------------------------------------------------------------------

const read = (path: string) => readFileSync(join(REPO, path), 'utf8');
type Workflow = {
  on: Record<string, { branches?: string[] } | null>;
  jobs: Record<
    string,
    {
      name?: string;
      needs?: unknown;
      if?: string;
      permissions?: Record<string, string>;
      steps?: { run?: string; uses?: string }[];
      'timeout-minutes'?: number;
      strategy?: { matrix: Record<string, unknown> };
      concurrency?: { 'cancel-in-progress': boolean };
    }
  >;
};

test('perf-daily.yaml: a push to the base branch and a dispatch, NO schedule, a gate, the six parts and a verdict that alone can write issues', () => {
  const workflow = Bun.YAML.parse(read('.github/workflows/perf-daily.yaml')) as Workflow;
  expect(workflow.on.push?.branches).toEqual(['rebuild/5.0-after']);
  expect(Object.keys(workflow.on).sort()).toEqual(['push', 'workflow_dispatch']);
  expect(Object.keys(workflow.jobs)).toEqual(['gate', 'speed', 'verdict']);
  const { gate, speed, verdict: judge } = workflow.jobs;
  expect(gate?.steps?.some(step => step.uses?.includes('install-nix'))).toBe(false);
  expect(gate?.concurrency?.['cancel-in-progress']).toBe(false);
  expect(gate?.steps?.map(step => step.run).filter(Boolean)).toEqual(['./scripts/ci/perf-daily.sh gate']);
  expect(speed?.name).toBe('Speed Tests (${{ matrix.part }}/${{ matrix.parts }})');
  expect(speed?.['timeout-minutes']).toBe(15);
  expect(speed?.needs).toBe('gate');
  expect(judge?.if).toBe('${{ always() }}');
  expect(judge?.needs).toEqual(['gate', 'speed']);
  const writers = Object.entries(workflow.jobs).filter(([, job]) =>
    Object.values(job.permissions ?? {}).includes('write'),
  );
  expect(writers.map(([name]) => name)).toEqual(['verdict']);
  expect(judge?.permissions?.issues).toBe('write');
  expect(read('.github/workflows/perf-daily.yaml')).not.toMatch(/secrets\.|contents: write|schedule:/u);
});

test('perf-daily.yaml: the speed job is the one int-after.yaml had (same runner, same limits), and the verdict names every argument', () => {
  const text = read('.github/workflows/perf-daily.yaml');
  expect(text).toContain('nscloud-ubuntu-24.04-amd64-4x8-with-cache');
  for (const line of [
    "FY_CI_PERF_PARALLEL: '2'",
    "FY_PERF_FILE_SECONDS: '360'",
    'name: perf-results-${{ matrix.part }}',
  ])
    expect(text).toContain(line);
  expect(text).toContain(
    './scripts/ci/perf-daily.sh verdict results "${{ needs.gate.result }}" "${{ needs.gate.outputs.run }}" "${{ needs.speed.result }}"',
  );
});

test('the speed checks left int-after.yaml and the nightly verdict: no perf job, no perf result, no perf state', () => {
  const intAfter = read('.github/workflows/int-after.yaml');
  expect(intAfter).not.toMatch(/FY_NIGHTLY_PERF|Performance Tests|\n {2}perf:\n/u);
  expect(intAfter).toContain('perf-daily.yaml');
  const nightly = read('scripts/ci/nightly-int-verdict.sh');
  expect(nightly).not.toMatch(/FY_NIGHTLY_PERF|perf-incomplete|Performance Tests/u);
  // ci.yaml's own `perf` job (main, and the report-only run on a pull request) stays
  expect(read('.github/workflows/ci.yaml')).toContain('    name: Performance Tests\n');
});
