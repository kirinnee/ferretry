#!/usr/bin/env bun
/**
 * THE 30-SECOND FILE GATE. A test file over 30 s of measured test time must be split, given a fake clock, or cut (owner order,
 * 2026-12-21: "each of this should be under 10 minute"; one slow file sets a whole group's wall time). Measured seconds live in
 * config/test-seconds.tsv; the files already over the line when this gate landed are listed in config/slow-files.txt, each with the
 * seconds it may NOT grow past, so the list is a ratchet: it can only shrink.
 *
 *   check              the table vs the list. FAILS (names the file) when a file is over 30 s and not listed, or a listed file
 *                      grew past its cap. A listed file now under 30 s, or deleted, is a warning: delete its line.
 *   junit <xml...>     the same rule over a real run's JUnit reports (so a new file the table has never seen is caught on its
 *                      first slow run). `quick.sh --judge`, `integration.sh` (the judge) and `preflight.ts` run it over the reports.
 *                      A file OVER ITS LINE in that run is run ONCE MORE ALONE (nothing else of the caller's is running by then:
 *                      the judge runs after every test) and only that second number judges it: still over = red with both
 *                      numbers; under = a warning with both numbers (and a line in the step summary), never silent. The second
 *                      run itself red, killed or without a report is red. More than MAX_RERUNS files over in one run is red
 *                      with no second run (that is no accident). The second run writes no coverage and no report where a
 *                      ledger or the guarantee proof reads, and counts for neither.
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

/** What a second run alone said: its seconds, or why it cannot judge. */
export type Alone = { readonly seconds: number } | { readonly failed: string };

/**
 * The same verdict, with a file that is over its line looked at once more ALONE: `rerun` runs it again by itself and the second
 * number is the only one that judges it. `beside` is the first (shared) number. The warning for a file the second run cleared names
 * both numbers; it is also returned in `summary` for the step summary (a gate that stayed quiet about a slow file would hide the next one).
 */
export const judgeAlone = async (
  measured: ReadonlyMap<string, number>,
  allow: ReadonlyMap<string, number>,
  rerun: (file: string) => Promise<Alone>,
  exists: (file: string) => boolean = () => true,
): Promise<Verdict & { readonly summary: string[] }> => {
  const first = judge(measured, allow, exists);
  if (first.over.length === 0) return { ...first, summary: [] };
  if (first.over.length > MAX_RERUNS)
    return {
      ...first,
      failures: [
        ...first.failures,
        `${first.over.length} test files are over their line in this one run (${first.over.join(', ')}): more than ${MAX_RERUNS} is no slow runner, so none of them is run again alone`,
      ],
      summary: [],
    };
  const failures: string[] = [];
  const warnings = [...first.warnings];
  const summary: string[] = [];
  const kept = new Set(first.over);
  // The other files' lines stay exactly as the first look judged them (a failure that is not about an `over` file cannot exist today).
  for (const line of first.failures) if (![...kept].some(file => line.startsWith(file))) failures.push(line);
  for (const file of first.over) {
    const beside = measured.get(file) ?? 0;
    const alone = await rerun(file);
    if ('failed' in alone) {
      failures.push(
        `${file} took ${Math.round(beside)} s beside others, and its second run alone could not judge it: ${alone.failed}`,
      );
      continue;
    }
    const again = judge(new Map([[file, alone.seconds]]), allow, exists);
    if (again.over.length > 0)
      failures.push(
        `${file} takes ${Math.round(beside)} s beside others and ${Math.round(alone.seconds)} s alone, over the ${SLOW_FILE_SECONDS} s a test file may take (or the cap ${ALLOW_PATH} gives it): split it, give it a fake clock, or cut it`,
      );
    else {
      const line = `${file}: ${Math.round(beside)} s beside others, ${Math.round(alone.seconds)} s alone (under the line alone, so only the runner was slow)`;
      warnings.push(line);
      summary.push(line);
    }
  }
  return { failures, warnings, over: first.over, summary };
};

/** Which test tier a file belongs to, from its path (the same split the groups use); undefined when it is none of them. */
export const tierOf = (file: string): 'unit' | 'int' | 'scripts' | undefined => {
  if (/\/tests\/unit\//u.test(file)) return 'unit';
  if (/\/tests\/integration\//u.test(file)) return 'int';
  if (file.startsWith('scripts/')) return 'scripts';
  return undefined;
};

/**
 * The command that runs ONE file again, the way its group runs it (scripts/ci/test.sh): the same sealed `swept.sh`, the tier's own
 * bunfig and timeout, no `--coverage`, and its JUnit report in `dir` (a folder of its own under the temporary directory, never under
 * `coverage/`, where a ledger or the guarantee proof would read it).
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
      'test',
      `./${file}`,
      ...config,
      ...timeout,
      '--reporter=junit',
      `--reporter-outfile=${report}`,
    ],
    report,
    env: { FY_MODEL_CATALOG: 'off', FY_LOCAL_MODELS: 'off', FY_RELAY_DIRECTORY_ORIGIN: 'off', FY_UPDATE_CHECK: 'off' },
  };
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
      timeout: RERUN_TIMEOUT_MS,
    });
    if (child.exitCode !== 0) {
      const tail = child.stderr.toString().trim().split('\n').slice(-3).join(' | ');
      const how = child.signalCode ? `was killed (${child.signalCode})` : `ended red (exit ${child.exitCode})`;
      return { failed: `the second run ${how}${tail ? `: ${tail}` : ''}` };
    }
    if (!existsSync(plan.report)) return { failed: 'the second run left no report' };
    const seconds = [...junitSeconds(readFileSync(plan.report, 'utf8'))]
      .filter(([name]) => normalize(name) === file)
      .reduce((sum, [, value]) => sum + value, 0);
    return seconds > 0 ? { seconds } : { failed: "the second run's report holds no test of this file" };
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
    const measured = new Map<string, number>();
    for (const xml of args)
      for (const [file, seconds] of junitSeconds(readFileSync(xml, 'utf8')))
        measured.set(normalize(file), (measured.get(normalize(file)) ?? 0) + seconds);
    // a run only measures the files it ran: a listed file it did not run is not stale
    // and a real run is noisier than the committed table, so a listed file gets RUN_HEADROOM over its cap before it fails
    const ran = new Map(
      [...allow].filter(([file]) => measured.has(file)).map(([file, cap]) => [file, cap * RUN_HEADROOM] as const),
    );
    const verdict = await judgeAlone(measured, ran, runAlone, existsSync);
    return report(verdict, verdict.summary);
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
  console.error('usage: slow-files.ts check | junit <xml...> | prune | init');
  return 2;
};

if (import.meta.main) process.exit(await main());
