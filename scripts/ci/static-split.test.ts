import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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

test('typecheck (tsc) runs alone in its leg beside build only, and never beside the gates or format', () => {
  const listed = legs();
  expect(listed.a).toEqual(['typecheck', 'build']);
  expect(listed.b).toEqual(['format', 'gates', 'guards']);
});

test('the dry run of each leg, and of the whole list, names the parts that leg would run', () => {
  const dry = (args: string[]) => quick(args, { FY_CI_QUICK_DRY_RUN: '1' });
  expect(dry(['--static', '--job', 'a']).out).toContain('DRY RUN static parts: typecheck build');
  expect(dry(['--static', '--job', 'b']).out).toContain('DRY RUN static parts: format gates guards');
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

test('only the leg that runs tsc mounts the tsc cache', () => {
  const cache = (job('static').steps ?? []).find(step => step.name === 'Mount the tsc cache');
  expect(cache?.if).toContain("matrix.part == 'a'");
});

test('Full CI and the ready label still wait for the one static job id, so both legs must pass', () => {
  expect(needsOf('full')).toContain('static');
  expect(needsOf('ready')).toContain('static');
});
