import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCases } from './perf-junit';

// scripts/ci/perf-tier.sh with a FAKE one-process runner (FY_PERF_RUN_FILES), so the verdict policy is proved without
// timing anything: a pull request reports and exits 0; main re-runs only the failing files once and fails on a second miss.
const REPO = join(import.meta.dir, '..', '..');
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// Behaviour by file name: `ok` always passes, `flaky` fails its FIRST run only, `bad` always fails, `crash` dies with
// no report, `noload` fails to load (no case in the report, the process fails). A run's tests take 0.5 s when they pass and 2.5 s when they fail, so the times are visible in the output.
const FAKE = `#!/usr/bin/env bash
out="$1"; shift; mkdir -p "$out"
status=0; crash=false
{ echo '<testsuites>'; } >"$out/junit.xml"
for f in "$@"; do
  f="\${f#./}"; base="$(basename "$f")"
  count=$(( $(cat "$FY_FAKE_STATE/$base" 2>/dev/null || echo 0) + 1 )); echo "$count" >"$FY_FAKE_STATE/$base"
  failed=false
  rm -f "$out/.failing.$base"
  case "$base" in
    flaky*) [[ $count -eq 1 ]] && failed=true ;;
    bad*) failed=true ;;
    slowbad*) failed=true; echo $(( $(cat "$FY_FAKE_STATE/clock") + 2 )) >"$FY_FAKE_STATE/clock" ;; # takes 2 s on the fake clock, none on the real one
    killed*) failed=true; printf '124\\tx\\t%s\\n' "$f" >>"$out/exits.tsv" ;;
    crash*) crash=true ;;
    noload*) # a file that fails to load: no test case at all, the process fails
      status=1; continue ;;
  esac
  # A passing test AFTER the file's verdict test: a report whose last case passed must not end the script (errexit).
  echo "  <testcase name=\\"$base first\\" classname=\\"s\\" time=\\"0.1\\" file=\\"$f\\" line=\\"0\\" />" >>"$out/junit.xml"
  if [[ $failed == true ]]; then
    status=1; echo "$count" >"$out/.failing.$base"
    echo "  <testcase name=\\"$base is under budget\\" classname=\\"s\\" time=\\"2.5\\" file=\\"$f\\" line=\\"1\\"><failure type=\\"AssertionError\\" /></testcase>" >>"$out/junit.xml"
  else
    echo "  <testcase name=\\"$base is under budget\\" classname=\\"s\\" time=\\"0.5\\" file=\\"$f\\" line=\\"1\\" />" >>"$out/junit.xml"
  fi
  echo "  <testcase name=\\"$base last\\" classname=\\"s\\" time=\\"0.2\\" file=\\"$f\\" line=\\"9\\" />" >>"$out/junit.xml"
done
echo '</testsuites>' >>"$out/junit.xml"
if [[ $crash == true ]]; then rm -f "$out/junit.xml"; echo "boom" >"$out/console.log"; exit 1; fi
echo "ran $*" >"$out/console.log"
# The real runner's markers (printed to the job log AND appended to console.log, as scripts/ci/perf-run-files.sh does), and what bun prints
# for a failed test: the section of ONE file sits between its ▶ and ■ lines.
share="$(basename "$out")"; i=0
for f in "$@"; do
  i=$((i + 1)); f="\${f#./}"; base="$(basename "$f")"
  echo "▶ perf $share file $i/$#: $f" | tee -a "$out/console.log"
  if [[ -f "$out/.failing.$base" ]]; then
    printf 'error: expect(received).toBeLessThan(expected)\\n\\nExpected: < 60\\nReceived: %s run %s\\n(fail) %s is under budget [2500.00ms]\\n' "$base" "$(cat "$out/.failing.$base")" "$base" >>"$out/console.log"
  fi
  echo "■ perf $share file $i/$#: $f exit 0 in 1 s" | tee -a "$out/console.log"
done
for f in "$@"; do case "$(basename "$f")" in warn*) echo "perf-warn: \${f#./}:12: p99 90.0 ms over budget 60 ms (n=200; p90 2.0 ms, 4 gaps over)" >>"$out/console.log" ;; esac; done
exit $status
`;

// The script's clock is `date +%s`, whole seconds: with the real one a 1 s budget that starts at x.99 is spent before the first
// re-run, on any busy runner. This one stands still until a `slowbad` file moves it.
const FAKE_DATE = `#!/usr/bin/env bash
[[ "$*" == "+%s" ]] && exec cat "$FY_FAKE_STATE/clock"
echo "the fake date knows only +%s, asked: $*" >&2; exit 64
`;

const tier = (files: string[], env: Record<string, string> = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'fy-perf-tier-'));
  roots.push(root);
  mkdirSync(join(root, 'state'));
  const runner = join(root, 'fake-runner.sh');
  writeFileSync(runner, FAKE);
  chmodSync(runner, 0o755);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'date'), FAKE_DATE);
  chmodSync(join(bin, 'date'), 0o755);
  writeFileSync(join(root, 'state', 'clock'), '1000\n');
  const summary = join(root, 'summary.md');
  writeFileSync(summary, '');
  const result = spawnSync(join(REPO, 'scripts/ci/perf-tier.sh'), files, {
    cwd: REPO,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      FY_PERF_RUN_FILES: runner,
      FY_PERF_OUT: join(root, 'out'),
      FY_FAKE_STATE: join(root, 'state'),
      GITHUB_STEP_SUMMARY: summary,
      FY_CI_PERF_PARALLEL: '2',
      ...env,
    },
  });
  const runs = (base: string): number => {
    try {
      return Number(readFileSync(join(root, 'state', base), 'utf8'));
    } catch {
      return 0;
    }
  };
  return {
    status: result.status,
    out: `${result.stdout}${result.stderr}`,
    summary: readFileSync(summary, 'utf8'),
    // The same lines in the uploaded artifact: perf-daily.sh reads a red day's numbers from it.
    artifact: readFileSync(join(root, 'out', 'summary.md'), 'utf8'),
    runs,
  };
};

const files = [
  'packages/x/tests/perf/ok.test.ts',
  'packages/x/tests/perf/flaky.test.ts',
  'packages/x/tests/perf/ok2.test.ts',
];

test('main, everything within budget: passes with no re-run', () => {
  const r = tier(['packages/x/tests/perf/ok.test.ts', 'packages/x/tests/perf/ok2.test.ts']);
  expect(r.status).toBe(0);
  expect(r.summary).toContain('perf: all 2 files within budget');
  expect(r.runs('ok.test.ts')).toBe(1);
});

test('main, a file fails then passes on the re-run: passes, re-runs ONLY the failing file, prints both attempts', () => {
  const r = tier(files);
  expect(r.status).toBe(0);
  expect(r.runs('flaky.test.ts')).toBe(2);
  expect(r.runs('ok.test.ts')).toBe(1);
  expect(r.runs('ok2.test.ts')).toBe(1);
  expect(r.summary).toContain('attempt 1: 2500 ms FAIL');
  expect(r.summary).toContain('attempt 2: 500 ms pass');
  expect(r.summary).toContain('perf-flaked (failed once, passed on the re-run): packages/x/tests/perf/flaky.test.ts');
  expect(r.summary).not.toContain('perf-failed:');
});

test('main, a file fails twice in a row: exit 1 and `perf-failed:` names it', () => {
  const r = tier([...files, 'packages/x/tests/perf/bad.test.ts']);
  expect(r.status).toBe(1);
  expect(r.runs('bad.test.ts')).toBe(2);
  expect(r.summary).toContain('perf-failed: packages/x/tests/perf/bad.test.ts');
  expect(r.summary).toContain('attempt 2: 2500 ms FAIL');
  expect(r.summary).not.toContain('perf-failed: packages/x/tests/perf/flaky.test.ts');
});

test('main, a process that dies with no report fails its whole share, never a pass', () => {
  const r = tier(['packages/x/tests/perf/crash.test.ts']);
  expect(r.status).toBe(1);
  expect(r.summary).toContain('perf-failed: packages/x/tests/perf/crash.test.ts');
  expect(r.runs('crash.test.ts')).toBe(2);
});

test('main, a file that failed to load beside a file that named its failure: both are retried, never a pass by omission', () => {
  const r = tier(['packages/x/tests/perf/bad.test.ts', 'packages/x/tests/perf/noload.test.ts'], {
    FY_CI_PERF_PARALLEL: '1',
  });
  expect(r.status).toBe(1);
  expect(r.runs('noload.test.ts')).toBe(2);
  expect(r.runs('bad.test.ts')).toBe(2);
  expect(r.summary).toContain('perf-failed: packages/x/tests/perf/bad.test.ts packages/x/tests/perf/noload.test.ts');
});

test('main, the re-run phase has a time budget: a failing file not started when it is spent is NOT re-run, stays failed and is named', () => {
  const r = tier(['packages/x/tests/perf/slowbad1.test.ts', 'packages/x/tests/perf/slowbad2.test.ts'], {
    FY_PERF_RERUN_SECONDS: '1',
    FY_CI_PERF_PARALLEL: '1',
  });
  expect(r.status).toBe(1);
  // the first re-run starts inside the budget; the second finds it spent
  expect(r.runs('slowbad1.test.ts') + r.runs('slowbad2.test.ts')).toBe(3);
  expect(r.summary).toContain('NOT re-run (out of time');
  expect(r.summary).toContain(
    'perf-failed: packages/x/tests/perf/slowbad1.test.ts packages/x/tests/perf/slowbad2.test.ts',
  );
});

test('main, a file the first attempt KILLED at its cap is not run again: it stays failed and is named', () => {
  const r = tier(['packages/x/tests/perf/killed.test.ts', 'packages/x/tests/perf/flaky.test.ts']);
  expect(r.status).toBe(1);
  expect(r.runs('killed.test.ts')).toBe(1);
  expect(r.runs('flaky.test.ts')).toBe(2);
  expect(r.summary).toContain('NOT re-run (its first attempt was KILLED');
  expect(r.summary).toContain('perf-failed: packages/x/tests/perf/killed.test.ts');
});

test('FY_PERF_RERUN_SECONDS must be a whole number', () => {
  const r = tier(['packages/x/tests/perf/bad.test.ts'], { FY_PERF_RERUN_SECONDS: 'soon' });
  expect(r.status).toBe(2);
  expect(r.out).toContain('FY_PERF_RERUN_SECONDS must be a whole number');
});

test('pull request: report-only exits 0, shows the over-budget line, the files and the times, re-runs nothing', () => {
  const r = tier([...files, 'packages/x/tests/perf/bad.test.ts'], { FY_PERF_REPORT_ONLY: 'true' });
  expect(r.status).toBe(0);
  expect(r.summary).toContain('⚠ perf: 2 over budget (report-only on PRs)');
  expect(r.summary).toContain('perf-failed: packages/x/tests/perf/bad.test.ts packages/x/tests/perf/flaky.test.ts');
  expect(r.summary).toContain('attempt 1: 2500 ms FAIL');
  expect(r.out).toContain('::warning title=Performance Tests (report-only on PRs)::');
  expect(r.runs('bad.test.ts')).toBe(1);
  expect(r.runs('flaky.test.ts')).toBe(1);
});

test('pull request, everything within budget: says so', () => {
  const r = tier(['packages/x/tests/perf/ok.test.ts'], { FY_PERF_REPORT_ONLY: 'true' });
  expect(r.status).toBe(0);
  expect(r.summary).toContain('perf: all 1 files within budget');
});

test('perf-junit reads bun reports: failures, skips, escapes and times', () => {
  const cases = parseCases(`<testsuites><testsuite name="a">
    <testcase name="a &lt; b" classname="c" time="0.25" file="f.ts" line="1" />
    <testcase name="boom" classname="c" time="1.5" file="f.ts" line="2"><failure type="x">no</failure></testcase>
    <testcase name="later" classname="c" time="0" file="g.ts" line="3"><skipped /></testcase>
  </testsuite></testsuites>`);
  expect(cases).toEqual([
    { file: 'f.ts', name: 'a < b', ms: 250, verdict: 'pass' },
    { file: 'f.ts', name: 'boom', ms: 1500, verdict: 'FAIL' },
    { file: 'g.ts', name: 'later', ms: 0, verdict: 'skip' },
  ]);
});

test('a p99 over budget is REPORTED in the summary and never changes the verdict', () => {
  const r = tier(['packages/x/tests/perf/ok.test.ts', 'packages/x/tests/perf/warn-a.test.ts']);
  expect(r.status).toBe(0);
  expect(r.summary).toContain('perf: all 2 files within budget');
  expect(r.summary).toContain('perf-warn: 1 p99 over budget (reported, not blocking)');
  expect(r.summary).toContain('- perf-warn: packages/x/tests/perf/warn-a.test.ts:12: p99 90.0 ms over budget 60 ms');
  expect(tier(['packages/x/tests/perf/ok.test.ts']).summary).not.toContain('perf-warn:');
});

// The processes split by measured seconds (scripts/ci/perf-split.ts), and a split that fails never drops a file.
const splitRoot = (weights: string) => {
  const root = mkdtempSync(join(tmpdir(), 'fy-perf-weights-'));
  roots.push(root);
  const path = join(root, 'weights.tsv');
  writeFileSync(path, weights);
  return path;
};

test('the files are split across the processes by the weights file, heaviest first, each file once', () => {
  const heavy = 'packages/x/tests/perf/heavy.test.ts';
  const names = ['a', 'b', 'c', 'd'].map(name => `packages/x/tests/perf/ok-${name}.test.ts`);
  const weights = splitRoot([`${heavy}\t100`, ...names.map(name => `${name}\t30`)].join('\n'));
  const r = tier([heavy, ...names], { FY_PERF_WEIGHTS: weights, FY_PERF_REPORT_ONLY: 'true' });
  expect(r.status).toBe(0);
  // heavy alone in one process, the four 30 s files (120 s) in the other: 100 against 120, not 3 against 2 by count.
  expect(r.out).toContain(`ran ./${heavy}\n`);
  expect(r.out).toContain(`ran ${names.map(name => `./${name}`).join(' ')}\n`);
  for (const base of ['heavy', 'ok-a', 'ok-b', 'ok-c', 'ok-d']) expect(r.runs(`${base}.test.ts`)).toBe(1);
});

test('a weights file that does not parse never drops a file: the tier splits round-robin and says so', () => {
  const weights = splitRoot('this is not a row\n');
  const r = tier(files.slice(0, 2), { FY_PERF_WEIGHTS: weights, FY_PERF_REPORT_ONLY: 'true' });
  expect(r.status).toBe(0);
  expect(r.out).toContain('the split by seconds did not assign all 2 files (0); splitting round-robin');
  expect(r.runs('ok.test.ts')).toBe(1);
  expect(r.runs('flaky.test.ts')).toBe(1);
});

// THE NUMBERS OF A RED DAY (scripts/ci/perf-daily.sh): every line the tier says also lands in ${out}/summary.md, which is in the uploaded
// artifact, and under each file that failed twice sit its (fail), Expected and Received lines from the attempt-2 console output.
test('everything the tier says is also written to summary.md in its output folder', () => {
  const r = tier([...files, 'packages/x/tests/perf/bad.test.ts']);
  expect(r.status).toBe(1);
  expect(r.artifact).toBe(r.summary);
  expect(r.artifact).toContain('perf-failed: packages/x/tests/perf/bad.test.ts');
  const green = tier(['packages/x/tests/perf/ok.test.ts']);
  expect(green.artifact).toBe(green.summary);
  expect(green.artifact).toContain('perf: all 1 files within budget');
});

test('a file that failed twice carries its (fail), Expected and Received lines from the SECOND attempt', () => {
  const r = tier(['packages/x/tests/perf/bad.test.ts']);
  expect(r.status).toBe(1);
  expect(r.artifact).toContain('- packages/x/tests/perf/bad.test.ts: why it failed (attempt 2):');
  expect(r.artifact).toContain('    Expected: < 60');
  expect(r.artifact).toContain('    Received: bad.test.ts run 2');
  expect(r.artifact).toContain('    (fail) bad.test.ts is under budget [2500.00ms]');
  expect(r.artifact).not.toContain('Received: bad.test.ts run 1');
  // the lines come before the verdict line, so the verdict is still the last word
  expect(r.artifact.indexOf('why it failed')).toBeLessThan(r.artifact.indexOf('perf-failed:'));
});

test('a file that was not re-run carries the lines of the FIRST attempt, and only its own share of a shared process log', () => {
  const r = tier(['packages/x/tests/perf/flaky.test.ts', 'packages/x/tests/perf/killed.test.ts'], {
    FY_CI_PERF_PARALLEL: '1',
  });
  expect(r.status).toBe(1);
  expect(r.artifact).toContain('- packages/x/tests/perf/killed.test.ts: why it failed (attempt 1):');
  expect(r.artifact).toContain('    Received: killed.test.ts run 1');
  // flaky failed in the same process and passed on its re-run: it is not a failed file and its lines are nowhere
  expect(r.artifact).not.toContain('flaky.test.ts run');
  expect(r.artifact).not.toContain('flaky.test.ts: why it failed');
});

test('a file that failed once and passed on the re-run has no why-lines, and a green run writes none', () => {
  const r = tier(files);
  expect(r.status).toBe(0);
  expect(r.artifact).not.toContain('why it failed');
});

// THE REAL RUNNER'S MARKERS (scripts/ci/perf-run-files.sh). The fake above writes them where the real one once did not: a killed file had no
// `(fail)`/Expected/Received lines in the issue because the real runner printed ▶ and ■ to stdout only. This runs the REAL runner over a
// stand-in `bun` and `swept.sh`, so the proof is the markers' real path.
const STUB_BUN = `#!/usr/bin/env bash
case "$1" in
scripts/test/stall-watch.ts) shift; while [[ $1 != -- ]]; do shift; done; shift; exec "$@" ;;
scripts/ci/perf-junit.ts) echo '<testsuites></testsuites>' >"$3"; exit 0 ;;
test)
  file="\${@: -1}"
  case "$(basename "$file")" in
  killed*) printf 'GROUP TIMEOUT: group %s\\n(fail) killed is under budget [9100.00ms]\\nExpected: < 60\\nReceived: 9100\\n' "$file"; exit 124 ;;
  *) echo "ok $file"; exit 0 ;;
  esac ;;
esac
echo "stub bun: unexpected $*" >&2; exit 64
`;

const realRunner = () => {
  const root = mkdtempSync(join(tmpdir(), 'fy-perf-real-'));
  roots.push(root);
  const tree = join(root, 'tree');
  mkdirSync(join(tree, 'scripts', 'test'), { recursive: true });
  writeFileSync(join(tree, 'scripts', 'test', 'swept.sh'), '#!/usr/bin/env bash\nexec "$@"\n');
  chmodSync(join(tree, 'scripts', 'test', 'swept.sh'), 0o755);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'bun'), STUB_BUN);
  chmodSync(join(bin, 'bun'), 0o755);
  const disk = join(root, 'disk.txt');
  writeFileSync(disk, '');
  const wrapper = join(root, 'wrapper.sh');
  writeFileSync(
    wrapper,
    `#!/usr/bin/env bash\ncd "${tree}" && PATH="${bin}:$PATH" FY_PERF_DISK_LIST="${disk}" exec "${join(REPO, 'scripts/ci/perf-run-files.sh')}" "$@"\n`,
  );
  chmodSync(wrapper, 0o755);
  return { root, wrapper };
};

test('the real runner appends its ▶ and ■ lines to console.log as well as the job log', () => {
  const { root, wrapper } = realRunner();
  const out = join(root, 'out');
  const result = spawnSync(
    wrapper,
    [out, './packages/x/tests/perf/ok.test.ts', './packages/x/tests/perf/killed.test.ts'],
    {
      encoding: 'utf8',
    },
  );
  expect(result.status).toBe(124);
  const log = readFileSync(join(out, 'console.log'), 'utf8');
  for (const text of [log, result.stdout]) {
    expect(text).toContain('▶ perf out file 1/2: packages/x/tests/perf/ok.test.ts');
    expect(text).toContain('■ perf out file 1/2: packages/x/tests/perf/ok.test.ts exit 0 in');
    expect(text).toContain('▶ perf out file 2/2: packages/x/tests/perf/killed.test.ts');
    expect(text).toContain('■ perf out file 2/2: packages/x/tests/perf/killed.test.ts exit 124 in');
  }
});

test("a file the REAL runner killed carries its (fail), Expected and Received lines into the day's summary", () => {
  const { wrapper } = realRunner();
  const r = tier(['packages/x/tests/perf/ok.test.ts', 'packages/x/tests/perf/killed.test.ts'], {
    FY_PERF_RUN_FILES: wrapper,
    FY_CI_PERF_PARALLEL: '1',
  });
  expect(r.status).toBe(1);
  expect(r.artifact).toContain('- packages/x/tests/perf/killed.test.ts: why it failed (attempt 1):');
  expect(r.artifact).toContain('    Received: 9100');
  expect(r.artifact).toContain('    (fail) killed is under budget [9100.00ms]');
  expect(r.artifact).toContain('perf-failed: packages/x/tests/perf/killed.test.ts');
});
