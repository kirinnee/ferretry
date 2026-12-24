#!/usr/bin/env bun
/**
 * THE 30-SECOND FILE GATE. A test file over 30 s of measured test time must be split, given a fake clock, or cut (owner order,
 * 2026-12-21: "each of this should be under 10 minute"; one slow file sets a whole group's wall time). Measured seconds live in
 * config/test-seconds.tsv; the files already over the line when this gate landed are listed in config/slow-files.txt, each with the
 * seconds it may NOT grow past, so the list is a ratchet: it can only shrink.
 *
 *   check              the table vs the list. FAILS (names the file) when a file is over 30 s and not listed, or a listed file
 *                      grew past its cap. A listed file now under 30 s, or deleted, is a warning: delete its line.
 *   junit [--recorded] [--alone=<file>]... <xml...>
 *                      the same rule over a real run's JUnit reports (so a new file the table has never seen is caught on its
 *                      first slow run). A file OVER ITS LINE is looked at once more ALONE, and only that second number judges it:
 *                      still over = red with both numbers; under = a warning with both numbers (and a line in the step summary),
 *                      never silent. The second run red, killed, hung, without a report, or SKIPPING tests the first run ran (a
 *                      skipped test takes 0 s, so its seconds say nothing) is red. More than MAX_RERUNS files over in one job is
 *                      red with no second run (that is no accident). The second run writes no coverage and no report where a
 *                      ledger or the guarantee proof reads, and counts for neither.
 *                      WHERE the second run happens: at the END OF EACH TEST JOB (`record`), on the machine and in the setup that
 *                      ran the file; a JUDGE job (`--recorded`: `quick.sh --judge`, `integration.sh ledger`) never runs a test, it
 *                      reads the records the jobs uploaded (`--alone=<file>`), and a file over its line with no record is red.
 *                      Anywhere else (`preflight.ts`, a local `quick.sh`) this machine ran the tests, so the second run happens in
 *                      `junit` itself, after them. Inside `ready.sh`/preflight "alone" can still have tsc, knip or SIT running beside
 *                      it: that can only turn a pass red too often, never a red green.
 *   record --out=<file> <xml...>
 *                      the end of a test job: run each file over its line again alone and write what it said (one row per file)
 *                      into the folder the job uploads. Always exits 0 unless it cannot write: the verdict is the judge's.
 *   prune              delete the lines whose file is gone or now measures 30 s or less (what the warnings ask for).
 *   init               rewrite config/slow-files.txt from the table (one-time; a cut shrinks it by deleting lines by hand).
 */
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { junitSeconds, normalize, parseTable, TABLE_PATH } from './test-seconds.ts';

export const SLOW_FILE_SECONDS = 30;
/** A shared runner's noise: a listed file fails a real run only past this multiple of its cap (the table gate is exact). */
export const RUN_HEADROOM = 1.5;
export const ALLOW_PATH = 'config/slow-files.txt';
/** More files than this over their line in ONE run is red without a second look: that is a slow runner no more, it is the tests. */
export const MAX_RERUNS = 3;
/** The longest a second run alone may take before it is killed and counts as red (the file is over 30 s, so this is generous). */
export const RERUN_TIMEOUT_MS = 300_000;

/** file -> the most seconds it may take; a bad row throws. */
export const parseAllow = (text: string): Map<string, number> => {
  const out = new Map<string, number>();
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const [cap, file] = line.split('\t');
    if (!file || !Number.isFinite(Number(cap)))
      throw new Error(`${ALLOW_PATH}:${index + 1}: expected "<seconds><TAB><file>", got "${line}"`);
    out.set(file, Number(cap));
  }
  return out;
};

/** The allow list's text without the lines of files that are gone or no longer slow (comments and the rest are kept as they are). */
export const prune = (
  text: string,
  measured: ReadonlyMap<string, number>,
  exists: (file: string) => boolean,
): { text: string; dropped: string[] } => {
  const dropped: string[] = [];
  const kept = text.split('\n').filter(line => {
    if (line.trim() === '' || line.startsWith('#')) return true;
    const file = line.split('\t')[1] ?? '';
    const seconds = measured.get(file);
    const stale = !exists(file) || (seconds !== undefined && seconds <= SLOW_FILE_SECONDS);
    if (stale) dropped.push(file);
    return !stale;
  });
  return { text: kept.join('\n'), dropped };
};

export interface Verdict {
  readonly failures: string[];
  readonly warnings: string[];
  /** The files that are over their line (each also has a failure line); the ones a second run alone may clear. */
  readonly over: string[];
}

/** `measured`: file -> seconds from a table or a run. `exists` says whether a file is still in the tree. */
export const judge = (
  measured: ReadonlyMap<string, number>,
  allow: ReadonlyMap<string, number>,
  exists: (file: string) => boolean = () => true,
): Verdict => {
  const failures: string[] = [];
  const warnings: string[] = [];
  const over: string[] = [];
  for (const [file, seconds] of [...measured].sort((a, b) => b[1] - a[1])) {
    if (seconds <= SLOW_FILE_SECONDS || !exists(file)) continue;
    const cap = allow.get(file);
    if (cap === undefined || seconds > cap) over.push(file);
    if (cap === undefined)
      failures.push(
        `${file} takes ${Math.round(seconds)} s, over the ${SLOW_FILE_SECONDS} s a test file may take: split it, give it a fake clock, or cut it (no sleeps where a condition can be waited for)`,
      );
    else if (seconds > cap)
      failures.push(
        `${file} grew to ${Math.round(seconds)} s; ${ALLOW_PATH} lets it take ${cap} s at most, and that number only goes down`,
      );
  }
  for (const [file] of allow) {
    const seconds = measured.get(file);
    if (!exists(file)) warnings.push(`${file} is gone: delete its line from ${ALLOW_PATH}`);
    else if (seconds !== undefined && seconds <= SLOW_FILE_SECONDS)
      warnings.push(`${file} is now ${Math.round(seconds)} s: delete its line from ${ALLOW_PATH}`);
  }
  return { failures, warnings, over };
};

/**
 * What ONE second run alone said: its seconds and how many of its tests really RAN (a skipped test takes 0 s, so a second run
 * that skips would look fast: the count is what tells), or why it cannot judge, or that the job had too many files to try.
 */
export type Alone =
  | { readonly seconds: number; readonly ran: number }
  | { readonly failed: string }
  | { readonly tooMany: number };

/**
 * The second looks of the files over their line in ONE run: each file run again alone, once. More than MAX_RERUNS files over in one
 * run is no slow runner (it is the tests), so none is run again and each is marked.
 */
export const secondLooks = async (
  over: readonly string[],
  run: (file: string) => Promise<Alone>,
): Promise<Map<string, Alone>> => {
  const out = new Map<string, Alone>();
  if (over.length > MAX_RERUNS) {
    for (const file of over) out.set(file, { tooMany: over.length });
    return out;
  }
  for (const file of over) out.set(file, await run(file));
  return out;
};

/**
 * The same verdict, with each file that is over its line judged by its SECOND look alone: only that number counts. `ranFirst` is how
 * many of the file's tests ran in the judged run. A file over its line with no second look recorded is red (a job that was cut, or
 * lost, left none). A second look that ran fewer tests than the first is red ("skipped N tests": it measured nothing).
 * The warning of a file the second look cleared names both numbers; it is also in `summary` for the step summary.
 */
export const judgeAlone = (
  measured: ReadonlyMap<string, number>,
  allow: ReadonlyMap<string, number>,
  looks: ReadonlyMap<string, Alone>,
  ranFirst: ReadonlyMap<string, number>,
  exists: (file: string) => boolean = () => true,
): Verdict & { readonly summary: string[] } => {
  const first = judge(measured, allow, exists);
  const failures: string[] = [];
  const warnings = [...first.warnings];
  const summary: string[] = [];
  const over = new Set(first.over);
  // A failure that is not about an `over` file cannot exist today; whatever the first look said about another file stays as it was.
  for (const line of first.failures) if (![...over].some(file => line.startsWith(file))) failures.push(line);
  for (const file of first.over) {
    const beside = measured.get(file) ?? 0;
    const look = looks.get(file);
    if (look === undefined) {
      failures.push(
        `${file} takes ${Math.round(beside)} s beside others and no second run alone was recorded for it: its test job ends with one, so a job that was cut or lost leaves none, and that is red`,
      );
      continue;
    }
    if ('tooMany' in look) {
      failures.push(
        `${file}: ${look.tooMany} test files were over their line in this one job (more than ${MAX_RERUNS}), which is no slow runner: none was run again alone`,
      );
      continue;
    }
    if ('failed' in look) {
      failures.push(
        `${file} took ${Math.round(beside)} s beside others, and its second run alone could not judge it: ${look.failed}`,
      );
      continue;
    }
    const before = ranFirst.get(file) ?? 0;
    if (look.ran === 0 || look.ran < before) {
      failures.push(
        `${file} took ${Math.round(beside)} s beside others and ${Math.round(look.seconds)} s alone, but the second run skipped ${Math.max(before - look.ran, 1)} tests (${look.ran} of ${before} ran): a skipped test takes no time, so those seconds say nothing`,
      );
      continue;
    }
    const again = judge(new Map([[file, look.seconds]]), allow, exists);
    if (again.over.length > 0)
      failures.push(
        `${file} takes ${Math.round(beside)} s beside others and ${Math.round(look.seconds)} s alone, over the ${SLOW_FILE_SECONDS} s a test file may take (or the cap ${ALLOW_PATH} gives it): split it, give it a fake clock, or cut it`,
      );
    else {
      const line = `${file}: ${Math.round(beside)} s beside others, ${Math.round(look.seconds)} s alone (under the line alone, so only the runner was slow)`;
      warnings.push(line);
      summary.push(line);
    }
  }
  return { failures, warnings, over: first.over, summary };
};

/** The records a test job leaves for the judge: `file<TAB>status<TAB>seconds<TAB>ran<TAB>detail`, status ok | failed | toomany. */
export const formatLooks = (looks: ReadonlyMap<string, Alone>): string =>
  [...looks]
    .map(([file, look]) => {
      const detail = (text: string): string => text.replaceAll(/[\t\r\n]+/gu, ' ');
      if ('tooMany' in look) return `${file}\ttoomany\t0\t0\t${look.tooMany}`;
      if ('failed' in look) return `${file}\tfailed\t0\t0\t${detail(look.failed)}`;
      return `${file}\tok\t${look.seconds}\t${look.ran}\t`;
    })
    .join('\n')
    .concat(looks.size > 0 ? '\n' : '');

/** Reads the records back; a bad row throws (a damaged record must not be taken for "nothing over"). */
export const parseLooks = (text: string, into: Map<string, Alone> = new Map()): Map<string, Alone> => {
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '') continue;
    const [file, status, seconds, ran, detail = ''] = line.split('\t');
    if (!file || !status) throw new Error(`slow-alone record line ${index + 1}: expected 5 columns, got "${line}"`);
    if (status === 'toomany') into.set(file, { tooMany: Number(detail) || MAX_RERUNS + 1 });
    else if (status === 'failed') into.set(file, { failed: detail || 'the second run failed' });
    else if (status === 'ok' && Number.isFinite(Number(seconds)) && Number.isFinite(Number(ran)))
      into.set(file, { seconds: Number(seconds), ran: Number(ran) });
    else throw new Error(`slow-alone record line ${index + 1}: bad status or number in "${line}"`);
  }
  return into;
};

/** How many of each file's tests really RAN in a JUnit report: a test with a `<skipped>` child did not run (and took 0 s). */
export const junitRan = (xml: string, cwd = process.cwd()): Map<string, number> => {
  const out = new Map<string, number>();
  for (const match of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/gu)) {
    const file = /\bfile="([^"]*)"/u.exec(match[1] ?? '')?.[1];
    if (!file) continue;
    const name = normalize(file, cwd);
    if (/<skipped\b/u.test(match[2] ?? '')) out.set(name, out.get(name) ?? 0);
    else out.set(name, (out.get(name) ?? 0) + 1);
  }
  return out;
};

/** Which test tier a file belongs to, from its path (the same split the groups use); undefined when it is none of them. */
export const tierOf = (file: string): 'unit' | 'int' | 'scripts' | undefined => {
  if (/\/tests\/unit\//u.test(file)) return 'unit';
  if (/\/tests\/integration\//u.test(file)) return 'int';
  if (file.startsWith('scripts/')) return 'scripts';
  return undefined;
};

/** How long a second run may print nothing before `stall-watch.ts` ends it (and its whole tree) loudly. */
export const RERUN_STALL_SECONDS = 120;

/**
 * The command that runs ONE file again, the way its group runs it (scripts/ci/test.sh): the same sealed `swept.sh`, `stall-watch.ts`
 * (a file that hangs is ended, not waited on: a TERM to swept.sh alone would wait for its child), the tier's own bunfig and timeout, no
 * `--coverage`, and its JUnit report in `dir` (a folder of its own under the temporary directory, never under `coverage/`, where a
 * ledger or the guarantee proof would read it).
 */
export const rerunPlan = (
  file: string,
  dir: string,
): { readonly argv: string[]; readonly report: string; readonly env: Record<string, string> } | undefined => {
  const tier = tierOf(file);
  if (tier === undefined) return undefined;
  const report = join(dir, 'junit.xml');
  const config = tier === 'scripts' ? [] : [`--config=bunfig.${tier}.toml`];
  const timeout = tier === 'int' ? ['--timeout', '120000'] : [];
  return {
    argv: [
      './scripts/test/swept.sh',
      'bun',
      'scripts/test/stall-watch.ts',
      String(RERUN_STALL_SECONDS),
      '--',
      'bun',
      'test',
      `./${file}`,
      ...config,
      ...timeout,
      '--reporter=junit',
      `--reporter-outfile=${report}`,
    ],
    report,
    env: {
      FY_MODEL_CATALOG: 'off',
      FY_LOCAL_MODELS: 'off',
      FY_RELAY_DIRECTORY_ORIGIN: 'off',
      FY_UPDATE_CHECK: 'off',
      // One file may not run longer than the generous cap whatever it prints (stall-watch.ts's own per-file limit).
      FY_TEST_FILE_SECONDS: String(RERUN_TIMEOUT_MS / 1000),
    },
  };
};

/**
 * The plain sentence for a second run that did not end 0. A run the system killed (a signal, or the shell's 128 + signal, e.g. 137 =
 * SIGKILL, 143 = SIGTERM) says "was killed" with the code and NOTHING from its log: what a killed run last printed is a random log line
 * (the `::group::` line of the file it was in), not a reason. A run that ended red says its exit code and the last lines it printed,
 * without the `::group::` / `::endgroup::` markers the runner adds.
 */
export const secondRunFailure = (
  exitCode: number | null,
  signalCode: string | number | null | undefined,
  stderr: string,
): string => {
  if (signalCode) return `the second run was killed (${signalCode}, exit ${String(exitCode)})`;
  if (exitCode !== null && exitCode > 128 && exitCode < 160)
    return `the second run was killed (signal ${exitCode - 128}, exit ${exitCode})`;
  const tail = stderr
    .trim()
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '' && !/^::(end)?group::/u.test(line))
    .slice(-3)
    .join(' | ');
  return `the second run ended red (exit ${String(exitCode)})${tail ? `: ${tail}` : ''}`;
};

/** Runs one file alone for real. Everything that goes wrong is a `failed` answer, never a thrown error and never a pass. */
export const runAlone = async (file: string): Promise<Alone> => {
  const dir = mkdtempSync(join(tmpdir(), 'fy-slow-alone-'));
  try {
    const plan = rerunPlan(file, dir);
    if (plan === undefined) return { failed: `no test tier is known for ${file}` };
    let path = process.env.PATH ?? '';
    // An integration file may need the pinned Chrome the shards put first on PATH (scripts/ci/integration.sh).
    if (tierOf(file) === 'int') {
      const pinned = Bun.spawnSync(['bun', 'scripts/ci/pin-chrome.ts'], { stdout: 'pipe', stderr: 'ignore' });
      const dirOfChrome = pinned.exitCode === 0 ? pinned.stdout.toString().trim() : '';
      if (dirOfChrome !== '') path = `${dirOfChrome}:${path}`;
      // The same one warm start the shards pay before any test's clock starts (a cold first Chrome is the slow part of a second run too).
      Bun.spawnSync(['./scripts/ci/warm-chrome.sh'], {
        env: { ...process.env, PATH: path },
        stdout: 'ignore',
        stderr: 'ignore',
      });
    }
    const child = Bun.spawnSync(plan.argv, {
      env: { ...process.env, ...plan.env, PATH: path, ...(tierOf(file) === 'int' ? { FY_CI_CHROME_WARM: '1' } : {}) },
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: RERUN_TIMEOUT_MS + 30_000,
    });
    if (child.exitCode !== 0)
      return { failed: secondRunFailure(child.exitCode, child.signalCode, child.stderr.toString()) };
    if (!existsSync(plan.report)) return { failed: 'the second run left no report' };
    const xml = readFileSync(plan.report, 'utf8');
    const seconds = [...junitSeconds(xml)]
      .filter(([name]) => normalize(name) === file)
      .reduce((sum, [, value]) => sum + value, 0);
    const ran = junitRan(xml).get(file) ?? 0;
    return ran > 0 ? { seconds, ran } : { failed: "the second run's report holds no test of this file that ran" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const tableSeconds = (): Map<string, number> => {
  const table = parseTable(readFileSync(TABLE_PATH, 'utf8'));
  const out = new Map<string, number>();
  for (const rows of table.values()) for (const [file, seconds] of rows) out.set(file, (out.get(file) ?? 0) + seconds);
  return out;
};

const report = (verdict: Verdict, summary: readonly string[] = []): number => {
  const out = process.env.GITHUB_STEP_SUMMARY;
  if (out && summary.length > 0)
    appendFileSync(
      out,
      `\n**Slow files cleared by a second run alone** (the runner was slow, not the file):\n${summary.map(line => `- ${line}`).join('\n')}\n`,
    );
  for (const warning of verdict.warnings) console.warn(`⚠️  ${warning}`);
  for (const failure of verdict.failures) console.error(`❌ ${failure}`);
  if (verdict.failures.length === 0)
    console.log(`✅ no test file is over ${SLOW_FILE_SECONDS} s except the ones ${ALLOW_PATH} caps`);
  return verdict.failures.length === 0 ? 0 : 1;
};

const main = async (): Promise<number> => {
  const [command, ...args] = process.argv.slice(2);
  const allow = existsSync(ALLOW_PATH) ? parseAllow(readFileSync(ALLOW_PATH, 'utf8')) : new Map<string, number>();
  if (command === 'check') return report(judge(tableSeconds(), allow, existsSync));
  if (command === 'junit' && args.length > 0) {
    const recorded = args.includes('--recorded');
    const alone = args.filter(arg => arg.startsWith('--alone=')).map(arg => arg.slice('--alone='.length));
    const reports = args.filter(arg => !arg.startsWith('--'));
    if (reports.length === 0) {
      console.error('usage: slow-files.ts junit [--recorded] [--alone=<file>]... <xml...>');
      return 2;
    }
    const measured = new Map<string, number>();
    for (const xml of reports)
      for (const [file, seconds] of junitSeconds(readFileSync(xml, 'utf8')))
        measured.set(normalize(file), (measured.get(normalize(file)) ?? 0) + seconds);
    // a run only measures the files it ran: a listed file it did not run is not stale
    // and a real run is noisier than the committed table, so a listed file gets RUN_HEADROOM over its cap before it fails
    const ran = new Map(
      [...allow].filter(([file]) => measured.has(file)).map(([file, cap]) => [file, cap * RUN_HEADROOM] as const),
    );
    const ranFirst = new Map<string, number>();
    for (const xml of reports)
      for (const [file, count] of junitRan(readFileSync(xml, 'utf8')))
        ranFirst.set(file, (ranFirst.get(file) ?? 0) + count);
    // A JUDGE JOB (--recorded) never runs a test: the second looks were made at the end of the job that ran each file (same machine,
    // same setup) and ride in the uploaded folder (--alone=<file>). Anywhere else (preflight, a local run) the machine that ran the
    // tests is this one, and the second run happens here, now.
    const looks = recorded
      ? alone.reduce((all, path) => parseLooks(readFileSync(path, 'utf8'), all), new Map<string, Alone>())
      : await secondLooks(judge(measured, ran, existsSync).over, runAlone);
    const verdict = judgeAlone(measured, ran, looks, ranFirst, existsSync);
    return report(verdict, verdict.summary);
  }
  if (command === 'record') {
    // The end of a TEST job: run each file over its line again alone and leave the answer where the judge will download it.
    const out = args.find(arg => arg.startsWith('--out='))?.slice('--out='.length);
    const reports = args.filter(arg => !arg.startsWith('--'));
    if (out === undefined || reports.length === 0) {
      console.error('usage: slow-files.ts record --out=<file> <xml...>');
      return 2;
    }
    const measured = new Map<string, number>();
    for (const xml of reports)
      for (const [file, seconds] of junitSeconds(readFileSync(xml, 'utf8')))
        measured.set(normalize(file), (measured.get(normalize(file)) ?? 0) + seconds);
    const ran = new Map(
      [...allow].filter(([file]) => measured.has(file)).map(([file, cap]) => [file, cap * RUN_HEADROOM] as const),
    );
    const looks = await secondLooks(judge(measured, ran, existsSync).over, runAlone);
    writeFileSync(out, formatLooks(looks));
    console.log(`slow files: ${looks.size} over their line in this job; second looks written to ${out}`);
    return 0;
  }
  if (command === 'prune') {
    const result = prune(readFileSync(ALLOW_PATH, 'utf8'), tableSeconds(), existsSync);
    writeFileSync(ALLOW_PATH, result.text);
    console.log(`${ALLOW_PATH}: dropped ${result.dropped.length} lines`);
    return 0;
  }
  if (command === 'init') {
    const rows = [...tableSeconds()]
      .filter(([file, seconds]) => seconds > SLOW_FILE_SECONDS && existsSync(file))
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([file, seconds]) => `${Math.ceil(seconds)}\t${file}`);
    writeFileSync(
      ALLOW_PATH,
      `# Test files over ${SLOW_FILE_SECONDS} s of measured test time when scripts/ci/slow-files.ts landed: <seconds it may NOT grow past><TAB><file>.\n# A ratchet. A cut or a fake clock deletes a line; nothing is ever added (split the file instead). Refresh the seconds from a real run with\n# scripts/ci/test-seconds.ts refresh; a file that fell under ${SLOW_FILE_SECONDS} s is a warning until its line is gone.\n${rows.join('\n')}\n`,
    );
    console.log(`${ALLOW_PATH}: ${rows.length} files`);
    return 0;
  }
  console.error(
    'usage: slow-files.ts check | junit [--recorded] [--alone=<file>]... <xml...> | record --out=<file> <xml...> | prune | init',
  );
  return 2;
};

if (import.meta.main) process.exit(await main());
