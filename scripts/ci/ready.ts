#!/usr/bin/env bun
/**
 * THE READY CHECK, side by side: ONE command (`./scripts/ci/ready.sh`) for what a lead used to run one part after the other
 * (preflight, then tsc, then both knips, then SIT where asked). Nothing is dropped and nothing is copied: every part is the script
 * it already was.
 *
 *   P1 preflight   `scripts/ci/preflight.ts` (static gates, counter gates, int and unit groups, ledgers, slow files), unchanged
 *   P2 tsc         every hook of `gate-hooks.ts alone`  (today: typecheck), through `scripts/ci/gate-hook.sh`, as CI runs it
 *   P3 knip        every hook of `gate-hooks.ts full`   (today: both knip runs), through the same `gate-hook.sh`
 *   P4 SIT         `scripts/ci/test.sh sit`, only when the diff touches packages/cli, a *.sit.test.* file or a compile script
 *                  (or FY_READY_SIT=1 asks for it), and the table says which file asked
 *
 * ORDER. P1 starts at once. P2 and P3 start beside it only while the 1-minute load average is below the cores, looked at again every
 * 15 s; otherwise they start when P1 ends, in any case (never worse than one after the other). The table says `waited N s: server full`.
 * The tsc slot (a per-user lock, scripts/local/typecheck-lock.sh) stays with typecheck.sh: this script never takes it.
 *
 * VERDICT. One table (part, seconds, GREEN / RED / KILLED / NOT RUN / SKIPPED) and a last line `READY: GREEN` or `READY: RED (parts)`.
 * Exit 0 ONLY when every part that must run ran to its end and was green. A part with no result (never started, killed, crashed)
 * is red. A red part does not stop the others. A preflight that exits 0 without printing its READY line is red too.
 */
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';

export type State = 'green' | 'red' | 'killed' | 'not-run' | 'skipped';

export interface Part {
  readonly id: string;
  readonly title: string;
  /** What starts it; absent for a part that is not asked this time (then `skipped` says why). */
  readonly command?: readonly string[];
  /** `now`: starts at once. `beside`: starts beside the groups while the server has room, else after them. */
  readonly start: 'now' | 'beside';
  /** For a part that is not asked: the reason shown in the table. */
  readonly skipped?: string;
  /** A line the log must contain for a zero exit to count (the preflight's READY line). */
  readonly mustSay?: RegExp;
  /** Why it runs (SIT: which file asked). */
  readonly note?: string;
}

export interface Result {
  /** Undefined: the part left no result at all. */
  readonly code?: number;
  /** Set when the process ended by a signal. */
  readonly signal?: string;
  readonly seconds?: number;
  /** Seconds this part waited for room beside the groups, when a look found the server full. */
  readonly waited?: number;
  /** True when the log held the line the part must say. */
  readonly said?: boolean;
}

/** The file that makes the SIT lane run, or undefined: packages/cli, a SIT test, or a compile script. */
export const sitReason = (changed: readonly string[]): string | undefined =>
  changed.find(
    file =>
      /^packages\/cli\//u.test(file) ||
      /\.sit\.test\.[cm]?[jt]sx?$/u.test(file) ||
      /^scripts\/compile[^/]*(\/|\.)/u.test(file),
  );

/** The parts of one run, from the hooks CI keeps in `gate-hooks.ts` (`alone`, `full`) and the changed files. */
export const planParts = (input: {
  readonly alone: readonly string[];
  readonly full: readonly string[];
  readonly changed: readonly string[];
  readonly forceSit: boolean;
  readonly preflightArgs: readonly string[];
}): readonly Part[] => {
  const sit = input.forceSit ? 'FY_READY_SIT=1' : sitReason(input.changed);
  /** Every hook of a list through CI's own runner; one red hook does not stop the next, and the part is red if any was. */
  const chain = (ids: readonly string[]): readonly string[] => [
    'bash',
    '-c',
    'fail=0; for id in "$@"; do ./scripts/ci/gate-hook.sh "$id" || fail=1; done; exit "$fail"',
    'ready',
    ...ids,
  ];
  return [
    {
      id: 'preflight',
      title: 'preflight (static gates, groups, ledgers)',
      start: 'now',
      command: ['bun', 'scripts/ci/preflight.ts', ...input.preflightArgs],
      mustSay: /✅ READY/u,
    },
    input.alone.length === 0
      ? { id: 'tsc', title: 'tsc', start: 'beside', skipped: 'the hook list names no alone hook' }
      : { id: 'tsc', title: `tsc (${input.alone.join(', ')})`, start: 'beside', command: chain(input.alone) },
    input.full.length === 0
      ? { id: 'knip', title: 'knip', start: 'beside', skipped: 'the hook list names no full hook' }
      : { id: 'knip', title: `knip (${input.full.join(', ')})`, start: 'beside', command: chain(input.full) },
    sit === undefined
      ? {
          id: 'sit',
          title: 'SIT',
          start: 'beside',
          skipped: 'not asked: no packages/cli, *.sit.test or compile script in the diff',
        }
      : { id: 'sit', title: 'SIT', start: 'beside', command: ['./scripts/ci/test.sh', 'sit'], note: `asked by ${sit}` },
  ];
};

/** The state of one part from what it left behind. A part that must run and left nothing is NOT RUN, and that is red. */
export const stateOf = (part: Part, result: Result | undefined): State => {
  if (part.command === undefined) return 'skipped';
  if (result === undefined || result.code === undefined) return result?.signal === undefined ? 'not-run' : 'killed';
  if (result.signal !== undefined) return 'killed';
  if (result.code !== 0) return 'red';
  if (part.mustSay !== undefined && result.said !== true) return 'red';
  return 'green';
};

const LABEL: Record<State, string> = {
  green: 'GREEN',
  red: 'RED',
  killed: 'KILLED',
  'not-run': 'NOT RUN',
  skipped: 'SKIPPED',
};

export interface Verdict {
  readonly ok: boolean;
  readonly table: string;
  readonly last: string;
  readonly red: readonly string[];
}

export const judge = (parts: readonly Part[], results: ReadonlyMap<string, Result>): Verdict => {
  const rows = parts.map(part => {
    const result = results.get(part.id);
    const state = stateOf(part, result);
    const extra = [
      part.note,
      state === 'skipped' ? part.skipped : undefined,
      result?.waited !== undefined ? `waited ${String(result.waited)} s: server full` : undefined,
      state === 'red' && result?.code === 0 ? 'exit 0 but its READY line is missing' : undefined,
      state === 'red' && result?.code !== undefined && result.code !== 0 ? `exit ${String(result.code)}` : undefined,
      state === 'killed' ? `signal ${result?.signal ?? '?'}` : undefined,
    ].filter(Boolean);
    return { part, state, seconds: result?.seconds, extra: extra.join('; ') };
  });
  const wide = Math.max(...rows.map(row => row.part.title.length));
  const table = rows
    .map(
      row =>
        `${row.state === 'green' ? '✅' : row.state === 'skipped' ? '➖' : '❌'} ${row.part.title.padEnd(wide)}  ${(row.seconds === undefined ? '-' : `${String(row.seconds)} s`).padStart(7)}  ${LABEL[row.state].padEnd(7)}${row.extra === '' ? '' : `  ${row.extra}`}`,
    )
    .join('\n');
  const red = rows.filter(row => row.state !== 'green' && row.state !== 'skipped').map(row => row.part.id);
  return {
    ok: red.length === 0,
    table,
    last: red.length === 0 ? 'READY: GREEN' : `READY: RED (${red.join(', ')})`,
    red,
  };
};

/** Whether a part that may start beside the groups can start now: the 1-minute load is below the cores. */
export const hasRoom = (load1: number, cores: number): boolean => load1 < cores;

const tail = (file: string, lines: number): string => {
  try {
    return readFileSync(file, 'utf8').split('\n').slice(-lines).join('\n');
  } catch {
    return '(no log)';
  }
};

const sh = (args: readonly string[]): string => {
  const run = Bun.spawnSync([...args], { stdout: 'pipe', stderr: 'pipe' });
  return run.exitCode === 0 ? run.stdout.toString() : '';
};

/** The files this diff changes (the preflight's own base), for the SIT decision only. */
const changedFiles = (): readonly string[] => {
  const base = process.env.FY_PREFLIGHT_BASE ?? 'origin/rebuild/5.0-after';
  const mergeBase = sh(['git', 'merge-base', base, 'HEAD']).trim();
  return mergeBase === ''
    ? []
    : sh(['git', 'diff', '--name-only', `${mergeBase}...HEAD`])
        .split('\n')
        .filter(Boolean);
};

const listOf = (mode: 'alone' | 'full'): readonly string[] =>
  sh(['bun', 'scripts/ci/gate-hooks.ts', mode]).split('\n').filter(Boolean);

export interface RunOptions {
  /** Where this run's own log folder is made (a fresh `ready-XXXXXX` inside it). */
  readonly root: string;
  readonly cores: number;
  /** The 1-minute load average, read at every look. */
  readonly load: () => number;
  /** How long between two looks. */
  readonly lookMs: number;
  readonly log: (line: string) => void;
}

export interface Run {
  readonly dir: string;
  readonly verdict: Verdict;
  readonly loadMax: number;
  readonly seconds: number;
}

/** Runs the parts side by side and judges them. Never throws for a part: a part that cannot start or dies is a red row. */
export const runParts = async (parts: readonly Part[], options: RunOptions): Promise<Run> => {
  const started = Date.now();
  mkdirSync(options.root, { recursive: true });
  // Its own log folder, named by this run: two checks on one machine share no path.
  const dir = mkdtempSync(join(options.root, 'ready-'));
  options.log(
    `🛫 ready: ${parts
      .filter(p => p.command !== undefined)
      .map(p => p.id)
      .join(' | ')} side by side; logs in ${dir}`,
  );
  for (const part of parts) if (part.command === undefined) options.log(`➖ ${part.id}: ${part.skipped ?? ''}`);

  const results = new Map<string, Result>();
  const running = new Map<string, Promise<void>>();
  let loadMax = 0;
  const launch = (part: Part, waited: number | undefined): void => {
    if (part.command === undefined) return;
    const log = join(dir, `${part.id}.log`);
    const fd = openSync(log, 'w');
    const at = Date.now();
    options.log(`▶️  ${part.id} starts${waited === undefined ? '' : ` (after ${String(waited)} s: server full)`}`);
    let child: ReturnType<typeof Bun.spawn>;
    try {
      child = Bun.spawn([...part.command], {
        env: { ...process.env, FY_CI_SETUP_DONE: '1', CI: 'true' },
        stdout: fd,
        stderr: fd,
      });
    } catch (error) {
      // A part that cannot even start leaves no result: the table says NOT RUN and the run is red.
      closeSync(fd);
      options.log(`❌ ${part.id} could not start: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    running.set(
      part.id,
      child.exited.then(code => {
        closeSync(fd);
        const signal = child.signalCode ?? undefined;
        const seconds = Math.round((Date.now() - at) / 1000);
        results.set(part.id, {
          code,
          ...(signal === undefined || signal === null ? {} : { signal }),
          seconds,
          ...(waited === undefined ? {} : { waited }),
          said: part.mustSay === undefined ? true : part.mustSay.test(readFileSync(log, 'utf8')),
        });
        options.log(
          `${code === 0 && (signal === undefined || signal === null) ? '✅' : '❌'} ${part.id} ended in ${String(seconds)} s`,
        );
      }),
    );
  };

  const first = parts.find(part => part.start === 'now');
  const t0 = Date.now();
  if (first !== undefined) launch(first, undefined);
  let sawFull = false;
  // The others start beside the groups while the server has room (looked at at every look, one start per look, since a start changes
  // the load), and in any case the moment the groups end.
  const waiting = parts.filter(part => part.start === 'beside' && part.command !== undefined);
  while (waiting.length > 0) {
    const load = options.load();
    loadMax = Math.max(loadMax, load);
    const groups = first === undefined ? undefined : running.get(first.id);
    const groupsDone = first === undefined || groups === undefined || results.has(first.id);
    const waited = sawFull ? Math.round((Date.now() - t0) / 1000) : undefined;
    if (groupsDone) for (const part of waiting.splice(0)) launch(part, waited);
    else if (hasRoom(load, options.cores)) {
      const next = waiting.shift();
      if (next !== undefined) launch(next, waited);
    } else sawFull = true;
    if (waiting.length > 0) await Promise.race([Bun.sleep(options.lookMs), groups ?? Bun.sleep(options.lookMs)]);
  }
  const sampler = setInterval(() => {
    loadMax = Math.max(loadMax, options.load());
  }, options.lookMs);
  await Promise.all(running.values());
  clearInterval(sampler);

  const verdict = judge(parts, results);
  for (const id of verdict.red)
    options.log(
      `\n──── ${id}: the end of its log (${join(dir, `${id}.log`)}${results.has(id) ? '' : ', never ran'})\n${tail(join(dir, `${id}.log`), id === 'preflight' ? 160 : 60)}`,
    );
  const seconds = Math.round((Date.now() - started) / 1000);
  writeFileSync(join(dir, 'verdict.txt'), `${verdict.last}\n`);
  return { dir, verdict, loadMax, seconds };
};

const main = async (): Promise<number> => {
  const parts = planParts({
    alone: listOf('alone'),
    full: listOf('full'),
    changed: changedFiles(),
    forceSit: process.env.FY_READY_SIT === '1',
    preflightArgs: process.argv.slice(2),
  });
  const cores = cpus().length;
  const run = await runParts(parts, {
    root: process.env.FY_READY_DIR ?? tmpdir(),
    cores,
    load: () => loadavg()[0] ?? 0,
    lookMs: 15_000,
    log: line => console.log(line),
  });
  console.log(`\n${run.verdict.table}`);
  console.log(
    `load: 1-minute maximum ${run.loadMax.toFixed(1)} on ${String(cores)} cores; whole run ${String(run.seconds)} s; logs ${run.dir}`,
  );
  console.log(run.verdict.last);
  return run.verdict.ok ? 0 : 1;
};

if (import.meta.main) process.exit(await main());
