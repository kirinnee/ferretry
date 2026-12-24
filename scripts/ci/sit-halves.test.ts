import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  deal,
  HALVES,
  HEAVY_TABLE,
  ISOLATED,
  missingRows,
  parseHeavy,
  parseSeconds,
  problems,
  sitFiles,
  TABLE,
} from './sit-halves.ts';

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

test('a row of the table that names a file which still exists names a SIT file; a row of a deleted or renamed file is harmless', () => {
  // A stale row (the file is gone) changes nothing: the deal reads the files, and the table only weighs them. It must not make a round red.
  for (const file of seconds.keys()) if (existsSync(join(ROOT, file))) expect(whole, file).toContain(file);
});

test('the SIT files are exactly the test files Bun collects with the SIT bunfig, whatever their ending, so none can fall out of both halves', () => {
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
      // EVERY ending Bun takes, spelled here on its own (not borrowed from sit-halves.ts, so a blind spot there is seen here):
      // x.test.ts, x_test.ts, x.spec.ts, x_spec.ts, each with js, jsx, ts, tsx, mjs, cjs, mts or cts.
      else if (
        /[._](test|spec)\.(js|jsx|ts|tsx|mjs|cjs|mts|cts)$/u.test(entry.name) &&
        !matchers.some(folder => path.includes(`/${folder}/`))
      )
        collected.push(path);
    }
  };
  walk('packages');
  expect(collected.sort()).toEqual(whole);
});

test('the CLI: check passes, a and b with their tails together are list, a bad half is refused', () => {
  expect(run('check').status).toBe(0);
  const a = run('a');
  const b = run('b');
  const list = run('list');
  expect(a.status).toBe(0);
  expect([...a.lines, ...b.lines, ...run('a-tail').lines, ...run('b-tail').lines].sort()).toEqual(list.lines);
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
  // the whole tier (what ready.sh runs) checks the deal too, so a file with no row is red there and not only in the train
  expect(script, 'the whole tier checks the halves').toContain('bun scripts/ci/sit-halves.ts check ||');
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

test('the real Codex is required on CI: both SIT jobs run with CI=true, test.sh installs the pin then, and a missing binary fails there', () => {
  const workflow = Bun.YAML.parse(readFileSync(join(ROOT, '.github/workflows/ci.yaml'), 'utf8')) as {
    env?: Record<string, string>;
    jobs: Record<string, { env?: Record<string, string>; steps?: { env?: Record<string, string>; run?: string }[] }>;
  };
  // GitHub sets CI=true itself; nothing in the workflow, the job or one of its steps may say otherwise.
  for (const scope of [workflow.env, workflow.jobs.sit?.env, ...(workflow.jobs.sit?.steps ?? []).map(step => step.env)])
    if (scope !== undefined && 'CI' in scope) expect(scope.CI).toBe('true');
  const script = readFileSync(join(ROOT, 'scripts/ci/test.sh'), 'utf8');
  expect(script).toContain('${CI:-} == "true"');
  expect(script).toContain('bun scripts/ci/pin-codex.ts');
  expect(script).toContain('exit 1');
  const binary = readFileSync(join(ROOT, 'packages/plugins/codex/tests/support/sit-binary.ts'), 'utf8');
  expect(binary).toContain("process.env.CI === 'true'");
  expect(binary).toContain('binary === undefined && !required');
  // The files that need it are SIT files, so they are in a half whose job installs it.
  const needing = whole.filter(file => readFileSync(join(ROOT, file), 'utf8').includes('sit-binary'));
  expect(needing.length).toBeGreaterThanOrEqual(3);
});

test('a SIT file with any ending Bun takes is found (x.spec.ts, x_test.ts, x.test.mjs, x_spec.cts), a helper is not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sit-endings-'));
  try {
    const sit = join(dir, 'packages/plugins/p/tests/sit');
    mkdirSync(sit, { recursive: true });
    const names = [
      'a.test.ts',
      'b.test.tsx',
      'c.spec.ts',
      'd_test.ts',
      'e.test.mjs',
      'f_spec.cts',
      'g.spec.jsx',
      'h_test.cjs',
      'i.test.mts',
    ];
    for (const name of [...names, 'support.ts', 'notes.md', 'latest.ts']) writeFileSync(join(sit, name), '');
    writeFileSync(join(dir, 'packages/plugins/p/tests/other.test.ts'), '');
    const found = sitFiles(dir).map(file => file.split('/').pop());
    expect(found).toEqual([...names].sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the files that run in a process of their own are in exactly one half, and the half and its tail are that half together', () => {
  const halves = deal(whole, seconds, heavy);
  for (const file of ISOLATED) expect(whole, `${file} is a SIT file`).toContain(file);
  const tails = [run('a-tail'), run('b-tail')];
  for (const [index, half] of (['a', 'b'] as const).entries()) {
    const main = run(half).lines.map(line => line.replace(/^\.\//u, ''));
    const tail = tails[index]!.lines.map(line => line.replace(/^\.\//u, ''));
    expect([...main, ...tail].sort(), `half ${half}: main + tail`).toEqual([...halves[half]].sort());
    for (const file of tail) expect(ISOLATED, `${file} is in the tail`).toContain(file);
    for (const file of main) expect(ISOLATED, `${file} is not isolated`).not.toContain(file);
  }
  expect(tails.flatMap(t => t.lines).sort(), 'every isolated file runs once').toEqual(
    ISOLATED.map(file => `./${file}`).sort(),
  );
});

const heavy = parseHeavy(readFileSync(join(ROOT, HEAVY_TABLE), 'utf8'));

test('the memory-heavy files are dealt 3 and 3 (never more than half of them in one half), whatever their seconds', () => {
  expect(heavy.length, 'the heavy table names files').toBeGreaterThan(1);
  const halves = deal(whole, seconds, heavy);
  expect(problems(halves, whole, heavy)).toEqual([]);
  for (const half of HALVES) {
    expect(halves[half].filter(file => heavy.includes(file)).length, `half ${half}`).toBeLessThanOrEqual(
      Math.ceil(heavy.length / 2),
    );
  }
  // all in one half is what a deal by seconds alone can do (the train 24l shape): the check names it
  const piled = { a: [] as string[], b: [...whole] };
  expect(problems(piled, whole, heavy).join('\n')).toContain('memory-heavy files');
});

test('every SIT file has a row in the seconds table, and every heavy row names a SIT file; each red says what to do', () => {
  expect(missingRows(whole, seconds)).toEqual([]);
  const lines = missingRows([...whole, 'packages/plugins/new/tests/sit/new.sit.test.ts'], seconds);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain(`${TABLE} has no row for packages/plugins/new/tests/sit/new.sit.test.ts`);
  expect(lines[0], 'it says what to add and how to measure').toContain('WHAT TO DO: add one line');
  expect(lines[0]).toContain('compile.sh');
  expect(lines[0]).toContain(HEAVY_TABLE);
  const stale = problems(deal(whole, seconds, heavy), whole, [...heavy, 'packages/gone/tests/sit/gone.sit.test.ts']);
  expect(stale).toHaveLength(1);
  expect(stale[0]).toContain(`${HEAVY_TABLE} names packages/gone/tests/sit/gone.sit.test.ts, which is not a SIT file`);
  expect(stale[0]).toContain('WHAT TO DO');
});
