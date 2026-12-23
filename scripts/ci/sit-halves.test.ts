import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { deal, HALVES, parseSeconds, problems, sitFiles, TABLE } from './sit-halves.ts';

// SIT runs as two halves (the jobs `SIT (a)` and `SIT (b)`). A file in NO half is a SIT test that runs nowhere and still reads green,
// so these tests hold the halves to the whole list, the whole list to what Bun would really collect, and the CI wiring to both.
const ROOT = join(import.meta.dir, '..', '..');
const seconds = parseSeconds(readFileSync(join(ROOT, TABLE), 'utf8'));
const whole = sitFiles(ROOT);

const run = (...args: string[]) => {
  const result = spawnSync('bun', [join(ROOT, 'scripts/ci/sit-halves.ts'), ...args], { cwd: ROOT, encoding: 'utf8' });
  return { status: result.status, lines: result.stdout.split('\n').filter(Boolean), err: result.stderr };
};

test('both halves together are exactly the whole SIT list, each file in one half, neither half empty', () => {
  const halves = deal(whole, seconds);
  expect(problems(halves, whole)).toEqual([]);
  expect([...halves.a, ...halves.b].sort()).toEqual(whole);
  expect(whole.length).toBeGreaterThan(30);
});

test('the halves are dealt by the measured seconds and come out within the longest single file of each other', () => {
  const halves = deal(whole, seconds);
  const weight = (file: string) => seconds.get(file) ?? 0;
  const sum = (files: readonly string[]) => files.reduce((total, file) => total + weight(file), 0);
  const longest = Math.max(...whole.map(weight));
  expect(Math.abs(sum(halves.a) - sum(halves.b))).toBeLessThanOrEqual(longest);
  // Not one half holding nearly everything: each is 40-60 % of the whole.
  const all = sum(whole);
  for (const half of HALVES) {
    expect(sum(halves[half]) / all).toBeGreaterThan(0.4);
    expect(sum(halves[half]) / all).toBeLessThan(0.6);
  }
});

test('the deal is the same every time, and does not depend on the order the files are listed in', () => {
  expect(deal([...whole].reverse(), seconds)).toEqual(deal(whole, seconds));
  expect(deal(whole, seconds)).toEqual(deal(whole, seconds));
});

test('a file with no measured row still lands in a half (at the mean weight), and a deal with a file lost is reported', () => {
  const extra = [...whole, 'packages/plugins/new/tests/sit/new.sit.test.ts'];
  const halves = deal(extra, seconds);
  expect(problems(halves, extra)).toEqual([]);
  expect([...halves.a, ...halves.b]).toContain('packages/plugins/new/tests/sit/new.sit.test.ts');
  const lost = {
    a: halves.a.filter(file => !file.includes('new.sit')),
    b: halves.b.filter(file => !file.includes('new.sit')),
  };
  expect(problems(lost, extra)).toEqual(['packages/plugins/new/tests/sit/new.sit.test.ts is in no half']);
  expect(problems({ a: [...halves.a, halves.b[0] as string], b: halves.b }, extra).join()).toContain('is in half');
  expect(problems({ a: extra, b: [] }, extra)).toEqual(['half b runs no file']);
});

test('every row of the table names a SIT file that exists (a deleted file leaves no stale row)', () => {
  for (const file of seconds.keys()) {
    expect(existsSync(join(ROOT, file)), file).toBe(true);
    expect(whole, file).toContain(file);
  }
});

test('the SIT files are exactly the test files Bun collects with the SIT bunfig, so none can fall out of both halves', () => {
  const ignore = [...readFileSync(join(ROOT, 'bunfig.sit.toml'), 'utf8').matchAll(/"(\*\*\/[^"]+)"/gu)].map(
    m => m[1] as string,
  );
  expect(ignore.length).toBeGreaterThan(0);
  const matchers = ignore.filter(pattern => pattern.endsWith('/**')).map(pattern => pattern.slice(3, -3));
  const collected: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.test\.tsx?$/u.test(entry.name) && !matchers.some(folder => path.includes(`/${folder}/`)))
        collected.push(path);
    }
  };
  walk('packages');
  expect(collected.sort()).toEqual(whole);
});

test('the CLI: check passes, a and b together are list, a bad half is refused', () => {
  expect(run('check').status).toBe(0);
  const a = run('a');
  const b = run('b');
  const list = run('list');
  expect(a.status).toBe(0);
  expect([...a.lines, ...b.lines].sort()).toEqual(list.lines);
  expect(list.lines).toEqual(whole.map(file => `./${file}`));
  expect(run('c').status).toBe(2);
  expect(run().status).toBe(2);
});

test('test.sh sit takes a or b, nothing else, and says so before it installs anything', () => {
  const refused = spawnSync('bash', [join(ROOT, 'scripts/ci/test.sh'), 'sit', 'c'], { cwd: ROOT, encoding: 'utf8' });
  expect(refused.status).toBe(2);
  expect(refused.stderr).toContain('the sit tier runs whole or as half a or b');
  const script = readFileSync(join(ROOT, 'scripts/ci/test.sh'), 'utf8');
  expect(script).toContain('bun scripts/ci/sit-halves.ts "${group}"');
  expect(script).toContain('"${timeout_flag[@]}" "${sit_files[@]}"');
});

test('ci.yaml runs one SIT job per half, each with its own letter, and the halves are the ones sit-halves.ts deals', () => {
  const workflow = Bun.YAML.parse(readFileSync(join(ROOT, '.github/workflows/ci.yaml'), 'utf8')) as {
    jobs: Record<string, { strategy?: { matrix?: { part?: string[] } }; steps?: { run?: string }[] }>;
  };
  expect(workflow.jobs.sit?.strategy?.matrix?.part).toEqual([...HALVES]);
  const runs = (workflow.jobs.sit?.steps ?? []).map(step => step.run ?? '');
  expect(runs.some(text => text.includes('test.sh sit ${{ matrix.part }}'))).toBe(true);
  // No other job runs SIT whole: a second copy would be a second 230 s.
  for (const [id, job] of Object.entries(workflow.jobs))
    if (id !== 'sit')
      expect(
        (job.steps ?? []).some(step => /test\.sh sit\b/u.test(step.run ?? '')),
        id,
      ).toBe(false);
});
