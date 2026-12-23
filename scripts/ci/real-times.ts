#!/usr/bin/env bun
/**
 * THE REAL TIMES OF CI (config/ci-real-times.tsv) and the one command that re-measures them.
 *
 * WHY: `segment-budget.ts` predicts how long a CI job runs. On 2026-12-23 it said 7.7 min for int job a while GitHub's own clock said 4.9 to 5.4
 * min, because one input, the per-file seconds table (config/test-seconds.tsv), had gone stale (141 of the 152 s gap sat in one group) and
 * nobody measured it again. The inputs are now MEASURED PARTS with a source, and this file is the source:
 *
 *   bun scripts/ci/real-times.ts refresh [--rounds=6]
 *       Needs `gh` (read access to the repository's Actions). Takes the newest `rounds` ci.yaml runs on a `train/*` branch that were GREEN at
 *       their first attempt, and for each reads GitHub's job and step times and the artifacts the jobs uploaded (the shard / quick part
 *       time files and the JUnit reports). It writes
 *         config/ci-real-times.tsv   the run ids and, per round, per job (total, setup, main step, tail) and per group (its real wall and
 *                                    the seconds of its files' own JUnit): the numbers the prediction and its test read, no network
 *         config/test-seconds.tsv    every file the rounds ran gets the MEDIAN of its seconds over the rounds; a file they did not run, and
 *                                    the header, stay. config/test-groups.json (the by-hand pins) is never touched.
 *       BY HAND ONLY, and run the gates afterwards (`bun scripts/ci/segment-budget.ts`, `bun scripts/ci/browser-tests.ts check`,
 *       `bun scripts/ci/slow-files.ts check`): the rows it writes can turn those red (the browser files sum 436 to 452 s from round to round
 *       against a cap with 1 s of room), so nothing may call it regularly until it runs them itself and writes nothing when one is red
 *       (a follow-up of PR 4563). The age of the newest round is said out loud by `segment-budget.ts`.
 *
 *   (the per-round "predicted against real" lines at the judges are `bun scripts/ci/segment-budget.ts report <segment>`, not a command here.)
 *
 * THE FILE: tab separated, `#` lines are comments.
 *   run    <id> <iso time the run ended> <head sha>
 *   job    <id> <job name> <total s> <setup s> <main s> <tail s>        setup = job start to the main step, tail = main step end to job end
 *   group  <id> <tier> <name> <job> <real wall s> <files' own seconds>  wall = the group's own clock in the job log, files = JUnit sum
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { junitSeconds, normalize, parseTable, renderTable, TABLE_PATH } from './test-seconds.ts';

export const REAL_PATH = 'config/ci-real-times.tsv';
/** A per-group extra is only believed over at least this many green rounds, never from one (nella, 2026-12-23). */
export const MIN_ROUNDS = 4;
/** The table is "old" past this many days: said out loud by segment-budget, never red. */
export const STALE_DAYS = 7;

export interface RunRow {
  readonly id: string;
  readonly endedAt: string;
  readonly sha: string;
}
export interface JobRow {
  readonly id: string;
  readonly name: string;
  readonly total: number;
  readonly setup: number;
  readonly main: number;
  readonly tail: number;
}
export interface GroupRow {
  readonly id: string;
  readonly tier: string;
  readonly name: string;
  readonly job: string;
  readonly wall: number;
  readonly files: number;
}
export interface Real {
  readonly runs: RunRow[];
  readonly jobs: JobRow[];
  readonly groups: GroupRow[];
}

export const median = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
};

/** A bad row throws with its line number: a half-read file would make the prediction quietly wrong. */
export const parseReal = (text: string): Real => {
  const runs: RunRow[] = [];
  const jobs: JobRow[] = [];
  const groups: GroupRow[] = [];
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const f = line.split('\t');
    const bad = (): never => {
      throw new Error(`${REAL_PATH}:${index + 1}: cannot read "${line}"`);
    };
    const n = (i: number): number => (Number.isFinite(Number(f[i])) && f[i] !== '' ? Number(f[i]) : bad());
    if (f[0] === 'run' && f.length === 4) runs.push({ id: f[1]!, endedAt: f[2]!, sha: f[3]! });
    else if (f[0] === 'job' && f.length === 7)
      jobs.push({ id: f[1]!, name: f[2]!, total: n(3), setup: n(4), main: n(5), tail: n(6) });
    else if (f[0] === 'group' && f.length === 7)
      groups.push({ id: f[1]!, tier: f[2]!, name: f[3]!, job: f[4]!, wall: n(5), files: n(6) });
    else bad();
  }
  return { runs, jobs, groups };
};

export const renderReal = (header: string, real: Real): string => {
  const rows = [
    ...real.runs.map(r => `run\t${r.id}\t${r.endedAt}\t${r.sha}`),
    ...real.jobs.map(j => `job\t${j.id}\t${j.name}\t${j.total}\t${j.setup}\t${j.main}\t${j.tail}`),
    ...real.groups.map(g => `group\t${g.id}\t${g.tier}\t${g.name}\t${g.job}\t${g.wall}\t${g.files.toFixed(1)}`),
  ];
  return `${header.trimEnd()}\n${rows.join('\n')}\n`;
};

/** The inputs a segment's prediction takes from the rounds: each one a median over the recorded rounds of one measured part. */
export interface Measured {
  /** Job start to the main step (checkout, nix, Chrome pin). */
  readonly setup: number;
  /** The main step's end after its slowest group's own clock (summary and coverage writing inside the step: measured, cause not known). */
  readonly after: number;
  /** Main step end to job end (artifact upload, post steps). */
  readonly tail: number;
  /** The judge job's own total. */
  readonly judge: number;
  /** The rounds each was taken over. */
  readonly rounds: number;
}

const SEGMENT_JOBS: Readonly<Record<string, { shards: RegExp; judge: RegExp }>> = {
  int: { shards: /^Integration Shards \(/u, judge: /^Integration Tests$/u },
  quick: { shards: /^Quick Shards \(/u, judge: /^Quick Checks$/u },
};

/** Longest-first fit of `seconds` onto `slots`: the busiest slot's total (the same fit segment-budget uses). */
export const fit = (seconds: readonly number[], slots: number): number => {
  const load = new Array<number>(Math.max(1, slots)).fill(0);
  for (const s of [...seconds].sort((a, b) => b - a)) {
    let lightest = 0;
    for (let i = 1; i < load.length; i++) if ((load[i] ?? 0) < (load[lightest] ?? 0)) lightest = i;
    load[lightest] = (load[lightest] ?? 0) + s;
  }
  return Math.max(0, ...load);
};

export const measuredFor = (real: Real, segment: string, slots: number): Measured | undefined => {
  const names = SEGMENT_JOBS[segment];
  if (names === undefined) return undefined;
  const shards = real.jobs.filter(j => names.shards.test(j.name));
  if (shards.length === 0) return undefined;
  const after: number[] = [];
  for (const job of shards) {
    const letter = /\((\w)\)$/u.exec(job.name)?.[1];
    const walls = real.groups
      .filter(g => g.id === job.id && g.job === letter && SEGMENT_TIERS[segment]?.includes(g.tier))
      .map(g => g.wall);
    if (walls.length > 0) after.push(job.main - fit(walls, slots));
  }
  const judges = real.jobs.filter(j => names.judge.test(j.name)).map(j => j.total);
  return {
    setup: median(shards.map(j => j.setup)),
    after: median(after),
    tail: median(shards.map(j => j.tail)),
    judge: median(judges),
    rounds: new Set(shards.map(j => j.id)).size,
  };
};

export const SEGMENT_TIERS: Readonly<Record<string, readonly string[]>> = { quick: ['unit', 'scripts'], int: ['int'] };

/** `tier:name` -> the median over the rounds of (the group's real wall minus its files' own seconds), and how many rounds it stands on. */
export const groupExtras = (real: Real): Map<string, { seconds: number; rounds: number }> => {
  const by = new Map<string, number[]>();
  for (const g of real.groups) {
    const key = `${g.tier}:${g.name}`;
    by.set(key, [...(by.get(key) ?? []), g.wall - g.files]);
  }
  return new Map([...by].map(([key, values]) => [key, { seconds: median(values), rounds: values.length }]));
};

/** The sentence for a table whose newest round is older than STALE_DAYS; null when it is fresh (or the clock is not given). */
export const staleNote = (real: Real, nowMs: number): string | null => {
  const newest = Math.max(0, ...real.runs.map(r => Date.parse(r.endedAt)));
  if (newest === 0) return `${REAL_PATH} records no run: measure it (bun scripts/ci/real-times.ts refresh)`;
  const days = (nowMs - newest) / 86_400_000;
  return days > STALE_DAYS
    ? `${REAL_PATH} and ${TABLE_PATH} were last measured from a round ${Math.floor(days)} days old (over ${STALE_DAYS}): bun scripts/ci/real-times.ts refresh`
    : null;
};

/** A JUnit directory's per-file seconds (every junit.xml under it), summed per file. */
const junitUnder = (dir: string, cwd: string): Map<string, number> => {
  const out = new Map<string, number>();
  const walk = (d: string): void => {
    if (!existsSync(d)) return;
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name === 'junit.xml')
        for (const [file, seconds] of junitSeconds(readFileSync(p, 'utf8'), cwd))
          out.set(file, (out.get(file) ?? 0) + seconds);
    }
  };
  walk(dir);
  return out;
};

// ---- the part that talks to GitHub (not unit tested: the numbers it produces are) -------------------------------------------------------

const gh = (args: string[]): string => {
  const r = Bun.spawnSync(['gh', ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (r.exitCode !== 0)
    throw new Error(`gh ${args.slice(0, 3).join(' ')} failed: ${r.stderr.toString().trim().split('\n').pop()}`);
  return r.stdout.toString();
};

const seconds = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / 1000);

interface ApiJob {
  name: string;
  started_at: string;
  completed_at: string;
  steps: { name: string; started_at: string; completed_at: string }[];
}

const MAIN_STEP = /integration groups|Run the quick set|Judge every/iu;

export const jobRows = (id: string, jobs: readonly ApiJob[]): JobRow[] =>
  jobs.flatMap(job => {
    if (!/^(Integration Shards|Quick Shards|Quick Checks|Integration Tests)/u.test(job.name)) return [];
    const main = job.steps.find(s => MAIN_STEP.test(s.name));
    if (main === undefined || job.completed_at === null) return [];
    return [
      {
        id,
        name: job.name,
        total: seconds(job.started_at, job.completed_at),
        setup: seconds(job.started_at, main.started_at),
        main: seconds(main.started_at, main.completed_at),
        tail: seconds(main.completed_at, job.completed_at),
      },
    ];
  });

/** `shard-1\t0\t256` or `unit-voice-app\t0\t46` -> the real wall of that group. */
const walls = (dir: string): Map<string, number> => {
  const out = new Map<string, number>();
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).filter(n => n.endsWith('.tsv'))) {
    const [part, exit, wall] = readFileSync(join(dir, name), 'utf8').trim().split('\t');
    if (
      part !== undefined &&
      exit === '0' &&
      Number.isFinite(Number(wall)) &&
      /^(shard-\d+|unit-.+|scripts-\d+)$/u.test(part)
    )
      out.set(part, Number(wall));
  }
  return out;
};

const download = (id: string, artifact: string, into: string): boolean => {
  const r = Bun.spawnSync(['gh', 'run', 'download', id, '-n', artifact, '-D', into], {
    stdout: 'ignore',
    stderr: 'ignore',
  });
  return r.exitCode === 0;
};

interface Round {
  readonly run: RunRow;
  readonly jobs: JobRow[];
  readonly groups: GroupRow[];
  readonly files: Map<string, Map<string, number>>;
}

const collect = (run: RunRow, work: string): Round => {
  const cwd = '/home/runner/work/ferretry/ferretry';
  const dir = join(work, run.id);
  mkdirSync(dir, { recursive: true });
  const api = gh([
    'api',
    '--paginate',
    `repos/{owner}/{repo}/actions/runs/${run.id}/attempts/1/jobs?per_page=100`,
    '--jq',
    '.jobs[]',
  ]);
  const jobs = jobRows(
    run.id,
    api
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(l => JSON.parse(l) as ApiJob),
  );
  const groups: GroupRow[] = [];
  const files = new Map<string, Map<string, number>>([
    ['unit', new Map()],
    ['int', new Map()],
    ['scripts', new Map()],
  ]);
  const add = (tier: string, perFile: Map<string, number>): void => {
    for (const [file, s] of perFile) files.get(tier)!.set(file, (files.get(tier)!.get(file) ?? 0) + s);
  };
  for (const letter of ['a', 'b', 'c', 'd']) {
    const parts = join(dir, `integration-parts-${letter}`);
    const cov = join(dir, `coverage-int-${letter}`);
    if (!download(run.id, `integration-parts-${letter}`, parts) || !download(run.id, `coverage-int-${letter}`, cov))
      continue;
    for (const [part, wall] of walls(parts)) {
      const perFile = junitUnder(join(cov, 'groups', part), cwd);
      add('int', perFile);
      groups.push({
        id: run.id,
        tier: 'int',
        name: part,
        job: letter,
        wall,
        files: [...perFile.values()].reduce((a, b) => a + b, 0),
      });
    }
  }
  const quickParts = join(dir, 'quick-parts');
  if (download(run.id, 'quick-parts', quickParts)) {
    for (const letter of ['a', 'b']) {
      const cov = join(dir, `coverage-quick-${letter}`);
      if (!download(run.id, `coverage-quick-${letter}`, cov)) continue;
      for (const [part, wall] of walls(quickParts)) {
        const isUnit = part.startsWith('unit-');
        const name = isUnit ? part.slice(5) : part;
        const folder = isUnit ? join(cov, 'unit', 'groups', name) : join(cov, 'scripts', name);
        if (!existsSync(folder)) continue;
        const perFile = junitUnder(folder, cwd);
        add(isUnit ? 'unit' : 'scripts', perFile);
        groups.push({
          id: run.id,
          tier: isUnit ? 'unit' : 'scripts',
          name,
          job: letter,
          wall,
          files: [...perFile.values()].reduce((a, b) => a + b, 0),
        });
      }
    }
  }
  return { run, jobs, groups, files };
};

const refresh = (rounds: number): number => {
  console.log(
    'refresh: BY HAND ONLY. Run the gates afterwards (segment-budget.ts, browser-tests.ts check, slow-files.ts check): the new rows can turn them red.',
  );
  const listed = gh([
    'api',
    'repos/{owner}/{repo}/actions/workflows/ci.yaml/runs?status=success&event=pull_request&per_page=100',
    '--jq',
    '.workflow_runs[]|select(.run_attempt==1 and (.head_branch|startswith("train/")))|[.id,.updated_at,.head_sha]|@tsv',
  ]);
  const runs = listed
    .trim()
    .split('\n')
    .filter(Boolean)
    .slice(0, rounds)
    .map(l => {
      const [id, endedAt, sha] = l.split('\t');
      return { id: id!, endedAt: endedAt!, sha: sha! };
    });
  if (runs.length < MIN_ROUNDS) {
    console.error(
      `❌ only ${runs.length} green first-attempt train rounds found; the prediction needs at least ${MIN_ROUNDS}`,
    );
    return 1;
  }
  const work = mkdtempSync(join(tmpdir(), 'fy-real-times-'));
  try {
    const got = runs.map(run => collect(run, work));
    const real: Real = {
      runs: got.map(g => g.run),
      jobs: got.flatMap(g => g.jobs),
      groups: got.flatMap(g => g.groups),
    };
    const header = [
      '# THE REAL TIMES OF CI, measured from GitHub: scripts/ci/real-times.ts documents the columns and `refresh` rewrites this file.',
      `# Rounds (green at their first attempt, train/* branches): ${runs.map(r => r.id).join(' ')}; newest ended ${runs[0]?.endedAt}.`,
    ].join('\n');
    writeFileSync(REAL_PATH, renderReal(header, real));
    // The table: each file's MEDIAN seconds over the rounds that ran it; other rows and the header stay.
    const text = readFileSync(TABLE_PATH, 'utf8');
    const old = new Map(parseTable(text));
    const kept = text
      .split('\n')
      .filter(l => l.startsWith('#') && !l.startsWith('# Measured by real-times.ts'))
      .join('\n');
    const next = new Map<string, Map<string, number>>();
    for (const tier of ['unit', 'int', 'scripts']) {
      const rows = new Map(old.get(tier) ?? []);
      const perFile = new Map<string, number[]>();
      for (const g of got)
        for (const [file, s] of g.files.get(tier) ?? []) perFile.set(file, [...(perFile.get(file) ?? []), s]);
      for (const [file, values] of perFile) rows.set(file, median(values));
      next.set(tier, rows);
    }
    writeFileSync(
      TABLE_PATH,
      renderTable(
        `${kept}\n# Measured by real-times.ts from CI runs ${runs.map(r => r.id).join(' ')} (median per file); newest ended ${runs[0]?.endedAt}.`,
        next,
      ),
    );
    console.log(
      `${REAL_PATH}: ${real.runs.length} rounds, ${real.jobs.length} job rows, ${real.groups.length} group rows; ${TABLE_PATH} refreshed`,
    );
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'refresh') {
    const rounds = Number(args.find(a => a.startsWith('--rounds='))?.slice(9) ?? 6);
    process.exit(refresh(Number.isInteger(rounds) && rounds >= MIN_ROUNDS ? rounds : 6));
  }
  console.error('usage: real-times.ts refresh [--rounds=6]');
  process.exit(2);
}

export { normalize };
