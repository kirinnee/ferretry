#!/usr/bin/env bun
/**
 * Prints, LIVE in the job log, one line per integration test FILE as it ends, while `parallel.sh` writes every shard's
 * output to its own `<dir>/<part>.log` and prints those logs only after the LAST shard ends.
 *
 * WHY. On 2026-12-09 about forty `Integration Tests` jobs in a row were cancelled at the 60-minute cap, and the job log of
 * run 48233824032 said nothing after `bun install`: every result sat in the shard logs, which `parallel.sh` prints at the
 * end and a cancelled job never reaches. Nothing was hung (every shard was still passing tests 20 to 38 s apart); two
 * shards simply held more than 60 minutes of tests, and the log could not say which file was running.
 *
 * WHAT IT SAYS, per part (shard):
 *   `✅ shard-3 38s 12 pass 0 fail packages/…/x.test.ts`  a file ended (❌ when one test failed, ⏱ when a watchdog ended it)
 *   `❌ shard-3 FILE TIMEOUT: …`, `STALLED`, `died before writing`, `📝 chunk …` lines are repeated as they appear
 *   `⏳ shard-3 412s into packages/…/x.test.ts (12 pass, 0 fail so far), 23 files done`  every <heartbeat> seconds
 *   `🏁 shard-3 exit 0 after 2010s, 241 files`  once the part's `<part>.tsv` exists and its log is read to the end
 *   `::warning …` once a shard's summed file seconds pass FY_INT_SHARD_WARN_SECONDS (see overBudget)
 * It exits once every part has ended. A file's seconds are measured here, at the poll interval (2 s).
 *
 * Usage: `int-progress.ts <dir> <heartbeat-seconds> <part>...`
 */
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Bun's file header, bare or inside a GitHub Actions group (the same rule as scripts/test/stall-watch.ts). */
const FILE_HEADER = /([^\s:]+\.test\.[cm]?[jt]sx?):$/u;
/** The lines a watchdog or test.sh writes about a run that ended badly, repeated as they appear. */
const LOUD = /(FILE TIMEOUT:|STALLED:|died before writing its JUnit report|📝 chunk |continuing with)/u;
const WATCHDOG = /(FILE TIMEOUT:|STALLED:)/u;
/**
 * Bun's end-of-run summary: the file before it has ended. The group's own `::endgroup::` and the `N tests failed:` /
 * `skipped:` / `todo:` headings end it too, because that closing block REPEATS every `(fail)` line after the last file
 * and must not be counted against it (run 48249982976 blamed three passing files for another file's failure).
 */
const SUMMARY = /^\s*(Ran \d+ tests? across|\d+ pass$|::endgroup::|\d+ tests? (failed|skipped|todo):$)/u;
// eslint-disable-next-line no-control-regex -- an ANSI colour escape is exactly what this strips
const ANSI = /\u001b\[[0-9;]*m/gu;

export interface PartState {
  readonly part: string;
  offset: number;
  rest: string;
  file: string;
  fileStartMs: number;
  pass: number;
  fail: number;
  files: number;
  done: boolean;
  readonly decoder: TextDecoder;
  /** Seconds this shard's files have taken so far, each file's, and whether the budget warning was given. */
  totalMs: number;
  readonly timings: { file: string; ms: number }[];
  warned: boolean;
  readonly budgetSeconds: number;
}

export const newPart = (part: string, budgetSeconds = 2800): PartState => ({
  part,
  offset: 0,
  rest: '',
  file: '',
  fileStartMs: 0,
  pass: 0,
  fail: 0,
  files: 0,
  done: false,
  decoder: new TextDecoder(),
  totalMs: 0,
  timings: [],
  warned: false,
  budgetSeconds,
});

const seconds = (ms: number): string => `${String(Math.max(0, Math.round(ms / 1000)))}s`;

/** Ends the part's current file, returning its line (nothing when no file is open). */
export const endFile = (state: PartState, nowMs: number, timedOut = false): string[] => {
  if (state.file === '') return [];
  const mark = timedOut ? '⏱' : state.fail > 0 ? '❌' : '✅';
  const how = timedOut ? ' ENDED BY A WATCHDOG (see the line above)' : '';
  const line = `${mark} ${state.part} ${seconds(nowMs - state.fileStartMs)} ${String(state.pass)} pass ${String(state.fail)} fail ${state.file}${how}`;
  const ms = Math.max(0, nowMs - state.fileStartMs);
  state.timings.push({ file: state.file, ms });
  state.totalMs += ms;
  state.file = '';
  state.files += 1;
  return [line, ...overBudget(state)];
};

/**
 * THE GROWTH WARNING: once a shard's summed file seconds pass its budget (FY_INT_SHARD_WARN_SECONDS, default 2100 s,
 * 35 min: 40 % headroom under the job's 60-minute cap, setup paid), one GitHub `::warning::` naming its five slowest files. It
 * never fails the job; it is said the moment the budget is crossed, so a job later cancelled at the cap still says it.
 * agents-step.visual grew from 677 to 1180 s between two runs on 2026-12-08 with nothing saying so.
 */
export const overBudget = (state: PartState): string[] => {
  if (state.warned || state.budgetSeconds <= 0 || state.totalMs < state.budgetSeconds * 1000) return [];
  state.warned = true;
  const top = [...state.timings]
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 5)
    .map(t => `${t.file} ${seconds(t.ms)}`)
    .join(', ');
  return [
    `::warning title=Integration shard over its time budget::${state.part} has run ${seconds(state.totalMs)} of test files, past the ${String(state.budgetSeconds)} s budget (the job cap is 60 min, so a shard past ~35 min has under 40 % headroom): rebalance config/test-groups.json or speed these up. Slowest files: ${top}`,
  ];
};

/** Reads complete lines of one part's log and returns what to print for them. */
export const consume = (state: PartState, text: string, nowMs: number): string[] => {
  const out: string[] = [];
  const lines = (state.rest + text).split('\n');
  state.rest = lines.pop() ?? '';
  for (const raw of lines) {
    const line = raw.replace(ANSI, '').trimEnd();
    const header = FILE_HEADER.exec(line.trim())?.[1];
    if (header !== undefined) {
      if (header === state.file) continue;
      out.push(...endFile(state, nowMs));
      state.file = header;
      state.fileStartMs = nowMs;
      state.pass = 0;
      state.fail = 0;
      continue;
    }
    if (line.startsWith('(pass)')) state.pass += 1;
    else if (line.startsWith('(fail)')) state.fail += 1;
    else if (WATCHDOG.test(line)) {
      out.push(`❌ ${state.part} ${line.trim()}`);
      out.push(...endFile(state, nowMs, true));
    } else if (LOUD.test(line)) {
      out.push(...endFile(state, nowMs));
      out.push(`${state.part}: ${line.trim()}`);
    } else if (SUMMARY.test(line)) out.push(...endFile(state, nowMs));
  }
  return out;
};

export const heartbeat = (state: PartState, nowMs: number): string =>
  state.file === ''
    ? `⏳ ${state.part} between files, ${String(state.files)} files done`
    : `⏳ ${state.part} ${seconds(nowMs - state.fileStartMs)} into ${state.file} (${String(state.pass)} pass, ${String(state.fail)} fail so far), ${String(state.files)} files done`;

const main = async (): Promise<void> => {
  const [dir, heartbeatArg, ...parts] = process.argv.slice(2);
  const heartbeatSeconds = Number(heartbeatArg);
  if (dir === undefined || !Number.isFinite(heartbeatSeconds) || heartbeatSeconds <= 0 || parts.length === 0) {
    console.error('usage: int-progress.ts <dir> <heartbeat-seconds> <part>...');
    process.exit(2);
  }
  const budget = Number(process.env.FY_INT_SHARD_WARN_SECONDS ?? '2100');
  if (!Number.isFinite(budget) || budget < 0) {
    console.error('FY_INT_SHARD_WARN_SECONDS must be a number of seconds (0 turns the warning off)');
    process.exit(2);
  }
  const states = parts.map(part => newPart(part, budget));
  const startedMs = Date.now();
  let lastBeatMs = startedMs;
  const print = (lines: readonly string[]): void => {
    if (lines.length > 0) process.stdout.write(`${lines.join('\n')}\n`);
    const summary = process.env.GITHUB_STEP_SUMMARY;
    const warnings = lines.filter(line => line.startsWith('::warning'));
    if (summary !== undefined && summary !== '' && warnings.length > 0)
      appendFileSync(summary, warnings.map(line => `⚠️ ${line.replace(/^::warning[^:]*::/u, '')}\n`).join(''));
  };
  while (states.some(state => !state.done)) {
    const now = Date.now();
    for (const state of states) {
      if (state.done) continue;
      const log = join(dir, `${state.part}.log`);
      // The exit file is written after the log is closed, so checking it FIRST means the read below drains the log.
      const ended = existsSync(join(dir, `${state.part}.tsv`));
      if (existsSync(log) && statSync(log).size > state.offset) {
        const bytes = new Uint8Array(await Bun.file(log).slice(state.offset).arrayBuffer());
        state.offset += bytes.length;
        print(consume(state, state.decoder.decode(bytes, { stream: true }), now));
      }
      if (!ended) continue;
      print(consume(state, '\n', now));
      print(endFile(state, now));
      const [, exit = '?', took = '?'] = readFileSync(join(dir, `${state.part}.tsv`), 'utf8')
        .trim()
        .split('\t');
      print([`🏁 ${state.part} exit ${exit} after ${took}s, ${String(state.files)} files`]);
      state.done = true;
    }
    if (now - lastBeatMs >= heartbeatSeconds * 1000) {
      lastBeatMs = now;
      print([
        `⏳ ${seconds(now - startedMs)} since the shards started`,
        ...states.filter(s => !s.done).map(s => heartbeat(s, now)),
      ]);
    }
    await Bun.sleep(2000);
  }
};

if (import.meta.main) await main();
