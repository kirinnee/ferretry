import { expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The `static` job of ci.yaml is ONE job id with two matrix legs (`part: [a, b]`). Nothing may fall out of the split: a gate that
// runs in no leg is a check nobody runs, and `needs.static.result` must stay one answer for `full` and `ready`.
const ROOT = join(import.meta.dir, '..', '..');
const QUICK = join(ROOT, 'scripts/ci/quick.sh');
/** The parts the single `Static Checks` job ran before the split, in its order: pinned once, here. */
const BEFORE_THE_SPLIT = ['format', 'gates', 'typecheck', 'build', 'guards'];

type Step = { name?: string; if?: string; run?: string; env?: Record<string, string>; with?: Record<string, string> };
type Job = { name?: string; needs?: string[] | string; strategy?: { matrix?: { part?: string[] } }; steps?: Step[] };
const workflow = Bun.YAML.parse(readFileSync(join(ROOT, '.github/workflows/ci.yaml'), 'utf8')) as {
  jobs: Record<string, Job>;
};
const job = (id: string): Job => {
  const found = workflow.jobs[id];
  if (found === undefined) throw new Error(`ci.yaml has no job ${id}`);
  return found;
};
const needsOf = (id: string): string[] => {
  const needs = job(id).needs;
  return Array.isArray(needs) ? needs : needs === undefined ? [] : [needs];
};

const quick = (args: string[], env: Record<string, string> = {}) => {
  const run = spawnSync('bash', [QUICK, ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env } });
  return { status: run.status, out: run.stdout.trim(), err: run.stderr.trim() };
};
/** What `quick.sh --static --list` prints: one line `<leg>: <parts>` per leg. */
const legs = (): Record<string, string[]> => {
  const run = quick(['--static', '--list']);
  expect(run.status).toBe(0);
  return Object.fromEntries(
    run.out.split('\n').map(line => {
      const [leg, parts] = line.split(': ');
      return [leg as string, (parts ?? '').split(' ').filter(Boolean)];
    }),
  );
};

test('the matrix legs of the static job are exactly the legs quick.sh lists', () => {
  expect(job('static').strategy?.matrix?.part).toEqual(Object.keys(legs()));
  expect(job('static').strategy?.matrix?.part).toEqual(['a', 'b']);
});

test('the legs together run exactly the parts the one-job list ran, each once, none empty', () => {
  const listed = legs();
  const all = Object.values(listed).flat();
  expect([...all].sort()).toEqual([...BEFORE_THE_SPLIT].sort());
  expect(new Set(all).size).toBe(all.length);
  for (const [leg, parts] of Object.entries(listed)) expect(parts.length, `leg ${leg} runs nothing`).toBeGreaterThan(0);
});

test('typecheck (tsc) runs in its leg beside build and guards only (one at a time), and never beside the gates or format; the whole-tree guards are NOT in the 4x8 leg', () => {
  const listed = legs();
  expect(listed.a).toEqual(['typecheck', 'build', 'guards']);
  expect(listed.b).toEqual(['format', 'gates']);
});

test('the dry run of each leg, and of the whole list, names the parts that leg would run', () => {
  const dry = (args: string[]) => quick(args, { FY_CI_QUICK_DRY_RUN: '1' });
  expect(dry(['--static', '--job', 'a']).out).toContain('DRY RUN static parts: typecheck build guards');
  expect(dry(['--static', '--job', 'b']).out).toContain('DRY RUN static parts: format gates');
  expect(dry(['--static']).out).toContain(`DRY RUN static parts: ${BEFORE_THE_SPLIT.join(' ')}`);
});

test('a leg that does not exist, or an unknown flag, is refused (exit 2), never a quiet run of nothing', () => {
  for (const args of [
    ['--static', '--job', 'c'],
    ['--static', '--job'],
    ['--static', '--nope'],
  ]) {
    const run = quick(args, { FY_CI_QUICK_DRY_RUN: '1' });
    expect(run.status, args.join(' ')).not.toBe(0);
    expect(run.status, args.join(' ')).not.toBe(null);
  }
  expect(quick(['--static', '--job', 'c'], { FY_CI_QUICK_DRY_RUN: '1' }).status).toBe(2);
});

test('every part a leg names is one quick-part.sh can run', () => {
  const part = readFileSync(join(ROOT, 'scripts/ci/quick-part.sh'), 'utf8');
  for (const name of Object.values(legs()).flat()) expect(part, name).toMatch(new RegExp(`^${name}\\)`, 'mu'));
});

test('the workflow runs each leg with its own letter and uploads each under its own artifact name', () => {
  const steps = job('static').steps ?? [];
  const run = steps.find(step => step.name === 'Run the static parts');
  expect(run?.run).toContain('quick.sh --static --job ${{ matrix.part }}');
  const upload = steps.find(step => step.name === 'Upload static part results');
  expect(upload?.with?.name).toBe('static-parts-${{ matrix.part }}');
  expect(job('static').name).toBe('Static Checks (${{ matrix.part }})');
});

test('the static parts run under a soft memory limit for tsc, at least 5 GB below the 16 GB of leg a: typecheck and guards each hold a whole program', () => {
  const run = (job('static').steps ?? []).find(step => step.name === 'Run the static parts');
  const limit = /^(\d+)GiB$/u.exec(run?.env?.GOMEMLIMIT ?? '');
  expect(limit, 'GOMEMLIMIT on the step, in whole GiB').not.toBeNull();
  expect(Number(limit?.[1])).toBeLessThanOrEqual(11);
  // Below what the checked program itself needs, the collector runs without end.
  expect(Number(limit?.[1])).toBeGreaterThanOrEqual(8);
});

test('only the leg that runs tsc mounts the tsc cache', () => {
  const cache = (job('static').steps ?? []).find(step => step.name === 'Mount the tsc cache');
  expect(cache?.if).toContain("matrix.part == 'a'");
});

test('Full CI and the ready label still wait for the one static job id, so both legs must pass', () => {
  expect(needsOf('full')).toContain('static');
  expect(needsOf('ready')).toContain('static');
});

test('leg b runs on a 4x8 and leg a on an 8x16, so the two legs ask for 12 Namespace cores (the root budget stays at 62 of 64)', () => {
  const runsOn = String((job('static') as { 'runs-on'?: unknown })['runs-on']);
  expect(runsOn).toContain("matrix.part == 'b'");
  expect(runsOn).toContain('nscloud-ubuntu-24.04-amd64-4x8-with-cache');
  expect(runsOn).toContain('nscloud-ubuntu-24.04-amd64-8x16-with-cache');
  // 4x8 comes first: it is the answer for part b, the 8x16 the fallback for every other part (a).
  expect(runsOn.indexOf('4x8')).toBeLessThan(runsOn.indexOf('8x16'));
});

test('each leg prints the seconds of its parts and the job peak memory after the run, whatever the run ended as', () => {
  const steps = job('static').steps ?? [];
  const names = steps.map(step => step.name);
  const report = steps.find(step => step.name === 'Print what each part took and the peak memory');
  expect(report?.if).toBe('always()');
  expect(report?.run).toBe('./scripts/ci/static-report.sh');
  expect(report?.env?.FY_STATIC_LEG).toBe('${{ matrix.part }}');
  expect(names.indexOf('Run the static parts')).toBeLessThan(
    names.indexOf('Print what each part took and the peak memory'),
  );
});

test('static-report.sh lists every part with its exit code and seconds, and never fails without cgroup numbers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'static-report-'));
  try {
    mkdirSync(join(dir, 'coverage/ci/quick/static/guards'), { recursive: true });
    writeFileSync(
      join(dir, 'coverage/ci/quick/static/results.tsv'),
      'part\texit\tseconds\nformat\t0\t16\ngates\t1\t139\n',
    );
    writeFileSync(join(dir, 'coverage/ci/quick/static/guards/results.tsv'), 'part\texit\tseconds\nguards\t0\t37\n');
    writeFileSync(join(dir, 'coverage/ci/quick/own-memory.tsv'), '12590\t143\n');
    const run = spawnSync('bash', [join(ROOT, 'scripts/ci/static-report.sh')], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, FY_STATIC_LEG: 'b', GITHUB_STEP_SUMMARY: join(dir, 'summary.md') },
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('Static Checks (b): seconds of each part');
    expect(run.stdout).toMatch(/format\s+exit 0\s+16 s/u);
    expect(run.stdout).toMatch(/gates\s+exit 1\s+139 s/u);
    expect(run.stdout).toMatch(/guards\s+exit 0\s+37 s/u);
    expect(run.stdout).toContain('peak memory of the job:');
    expect(run.stdout).toContain("the programs' own memory, at most: 12590 MB, 143 s after the start");
    expect(readFileSync(join(dir, 'summary.md'), 'utf8')).toBe(run.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('with no results at all the report still ends 0 and says so (a leg that died before its first part)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'static-report-'));
  try {
    const run = spawnSync('bash', [join(ROOT, 'scripts/ci/static-report.sh')], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, FY_STATIC_LEG: 'a', GITHUB_STEP_SUMMARY: join(dir, 'summary.md') },
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('Static Checks (a): seconds of each part');
    expect(run.stdout).toContain("the programs' own memory, at most: unknown MB\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('own-memory.sh keeps the largest anonymous memory it saw, not the last and not the cache, and ends with the leg', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'own-memory-'));
  const leg = spawn('sleep', ['60']);
  try {
    const stat = (anon: number) =>
      writeFileSync(join(dir, 'memory.stat'), `anon ${anon * 1_048_576}\nfile ${9_000 * 1_048_576}\n`);
    writeFileSync(join(dir, 'memory.peak'), '1\n');
    stat(300);
    const out = join(dir, 'deep/own-memory.tsv');
    const seen = () => (existsSync(out) ? readFileSync(out, 'utf8').split('\t')[0] : '');
    const until = async (mb: string) => {
      for (let look = 0; look < 200 && seen() !== mb; look += 1) await Bun.sleep(20);
      expect(seen()).toBe(mb);
    };
    // Started as quick.sh starts it, by its name: a file without its run bit is red here.
    const watch = spawn(join(ROOT, 'scripts/ci/own-memory.sh'), [out, String(leg.pid)], {
      env: { ...process.env, FY_CGROUP_ROOT: dir, FY_OWN_MEMORY_EVERY: '0.02' },
    });
    const ended = new Promise<number | null>(done => watch.on('exit', done));
    await until('300');
    stat(700);
    await until('700');
    stat(200);
    await Bun.sleep(200);
    leg.kill();
    expect(await ended).toBe(0);
    expect(seen()).toBe('700');
  } finally {
    leg.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('own-memory.sh writes nothing and ends 0 where there is no cgroup to read; quick.sh starts it for a static leg', () => {
  const dir = mkdtempSync(join(tmpdir(), 'own-memory-'));
  try {
    const out = join(dir, 'own-memory.tsv');
    const run = spawnSync(join(ROOT, 'scripts/ci/own-memory.sh'), [out, String(process.pid)], {
      env: { ...process.env, FY_CGROUP_ROOT: join(dir, 'none') },
    });
    expect(run.status).toBe(0);
    expect(existsSync(out)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  expect(readFileSync(QUICK, 'utf8')).toContain('own-memory.sh coverage/ci/quick/own-memory.tsv "$$"');
});
