import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  deal,
  HALVES,
  HEAVY_TABLE,
  heavyTableProblems,
  ISOLATED,
  missingRows,
  parseHeavy,
  parseSeconds,
  problems,
  sitFiles,
  TABLE,
  unlistedStarters,
} from './sit-halves.ts';

// SIT runs as three parts (the jobs `SIT (a)`, `SIT (b)` and `SIT (c)`; the code keeps the word "half"). A file in NO half is a SIT test that runs nowhere and still reads green,
// so these tests hold the halves to the whole list, the whole list to what Bun would really collect, and the CI wiring to both.
const ROOT = join(import.meta.dir, '..', '..');
const seconds = parseSeconds(readFileSync(join(ROOT, TABLE), 'utf8'));
const whole = sitFiles(ROOT);

const run = (...args: string[]) => {
  const result = spawnSync('bun', [join(ROOT, 'scripts/ci/sit-halves.ts'), ...args], { cwd: ROOT, encoding: 'utf8' });
  return { status: result.status, lines: result.stdout.split('\n').filter(Boolean), err: result.stderr };
};

test('the three parts together are exactly the whole SIT list, each file in ONE part (a row that counts them), no part empty', () => {
  const halves = deal(whole, seconds);
  expect(problems(halves, whole)).toEqual([]);
  expect([...halves.a, ...halves.b, ...halves.c].sort()).toEqual(whole);
  expect(HALVES, 'three parts').toEqual(['a', 'b', 'c']);
  // The row that counts them: every file is in exactly one part, so the three counts add up to the whole list and no file is twice.
  expect(halves.a.length + halves.b.length + halves.c.length).toBe(whole.length);
  expect(new Set([...halves.a, ...halves.b, ...halves.c]).size).toBe(whole.length);
  expect(whole.length).toBeGreaterThan(30);
});

test('the parts are dealt by the measured seconds and come out within the longest single file of each other', () => {
  const halves = deal(whole, seconds);
  const weight = (file: string) => seconds.get(file) ?? 0;
  const sum = (files: readonly string[]) => files.reduce((total, file) => total + weight(file), 0);
  const longest = Math.max(...whole.map(weight));
  const sums = HALVES.map(half => sum(halves[half]));
  expect(Math.max(...sums) - Math.min(...sums)).toBeLessThanOrEqual(longest);
  // Not one part holding nearly everything: each is 25-42 % of the whole.
  const all = sum(whole);
  for (const half of HALVES) {
    expect(sum(halves[half]) / all).toBeGreaterThan(0.25);
    expect(sum(halves[half]) / all).toBeLessThan(0.42);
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
  expect([...halves.a, ...halves.b, ...halves.c]).toContain('packages/plugins/new/tests/sit/new.sit.test.ts');
  const lost = {
    a: halves.a.filter(file => !file.includes('new.sit')),
    b: halves.b.filter(file => !file.includes('new.sit')),
    c: halves.c.filter(file => !file.includes('new.sit')),
  };
  expect(problems(lost, extra)).toEqual(['packages/plugins/new/tests/sit/new.sit.test.ts is in no half']);
  expect(problems({ a: [...halves.a, halves.b[0] as string], b: halves.b, c: halves.c }, extra).join()).toContain(
    'is in half',
  );
  expect(problems({ a: extra, b: [], c: [] }, extra)).toEqual(['half b runs no file', 'half c runs no file']);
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

test('the CLI: check passes, a, b and c with their tails together are list, a bad part is refused', () => {
  expect(run('check').status).toBe(0);
  const a = run('a');
  const b = run('b');
  const c = run('c');
  const list = run('list');
  expect(a.status).toBe(0);
  expect(
    [...a.lines, ...b.lines, ...c.lines, ...run('a-tail').lines, ...run('b-tail').lines, ...run('c-tail').lines].sort(),
  ).toEqual(list.lines);
  expect(list.lines).toEqual(whole.map(file => `./${file}`));
  expect(run('d').status).toBe(2);
  expect(run('d-tail').status).toBe(2);
  expect(run().status).toBe(2);
});

test('test.sh sit takes a, b or c, nothing else, and says so before it installs anything', () => {
  const refused = spawnSync('bash', [join(ROOT, 'scripts/ci/test.sh'), 'sit', 'd'], { cwd: ROOT, encoding: 'utf8' });
  expect(refused.status).toBe(2);
  expect(refused.stderr).toContain('the sit tier runs whole or as part a, b or c');
  const script = readFileSync(join(ROOT, 'scripts/ci/test.sh'), 'utf8');
  expect(script).toContain('bun scripts/ci/sit-halves.ts "${group}"');
  // the whole tier (what ready.sh runs) checks the deal too, so a file with no row is red there and not only in the train
  expect(script, 'the whole tier checks the halves').toContain('bun scripts/ci/sit-halves.ts check ||');
  expect(script).toContain('"${timeout_flag[@]}" "${sit_files[@]}"');
});

test('ci.yaml runs one SIT job per part, each with its own letter, and the parts are the ones sit-halves.ts deals', () => {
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

test('the real Codex is required on CI: all three SIT jobs run with CI=true, test.sh installs the pin then, and a missing binary fails there', () => {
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
  const tails = [run('a-tail'), run('b-tail'), run('c-tail')];
  for (const [index, half] of (['a', 'b', 'c'] as const).entries()) {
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

test('the in-process daemon starters are dealt apart (never more than a third of them, rounded up, in one part), whatever their seconds', () => {
  expect(heavy.length, 'the heavy table names files').toBeGreaterThan(1);
  const halves = deal(whole, seconds, heavy);
  expect(problems(halves, whole, heavy)).toEqual([]);
  for (const half of HALVES) {
    expect(halves[half].filter(file => heavy.includes(file)).length, `half ${half}`).toBeLessThanOrEqual(
      Math.ceil(heavy.length / HALVES.length),
    );
  }
  // all in one half is what a deal by seconds alone can do (the train 24l shape): the check names it
  const piled = { a: [] as string[], b: [...whole], c: [] as string[] };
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

test('every SIT file that boots the daemon in the test process (two-release) is in the heavy table or isolated; a new one in neither is red and says what to do', () => {
  const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
  expect(unlistedStarters(whole, heavy, read)).toEqual([]);
  // the real starters are exactly the ones named: a listed or isolated file is accepted, an unlisted one is red
  const starters = whole.filter(file => read(file).includes('two-release'));
  expect(starters.length).toBeGreaterThan(0);
  for (const file of starters) expect([...heavy, ...ISOLATED], `${file} is listed`).toContain(file);
  const lines = unlistedStarters([...whole, 'packages/x/tests/sit/new.sit.test.ts'], heavy, file =>
    file === 'packages/x/tests/sit/new.sit.test.ts'
      ? "import { startDaemon } from 'scripts/test/two-release';"
      : read(file),
  );
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('packages/x/tests/sit/new.sit.test.ts boots the daemon inside the test process');
  expect(lines[0]).toContain('WHAT TO DO');
});

test('an empty or missing heavy table is red, never a deal with the memory rule switched off', () => {
  expect(heavyTableProblems(true, heavy)).toEqual([]);
  expect(heavyTableProblems(false, [])[0]).toContain(`${HEAVY_TABLE} is missing`);
  expect(heavyTableProblems(true, [])[0]).toContain(`${HEAVY_TABLE} names no file`);
});

/** A tiny project with two SIT files, the tables, and the one real starter, so the CLI can be run against a table that is wrong. */
const project = (files: { seconds: string; heavy: string | null; starterText?: string }) => {
  const dir = mkdtempSync(join(tmpdir(), 'sit-halves-cli-'));
  for (const name of ['one', 'two', 'three']) {
    const folder = join(dir, 'packages', 'p', 'tests', 'sit');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${name}.sit.test.ts`), name === 'two' ? (files.starterText ?? '// plain') : '// plain');
  }
  mkdirSync(join(dir, 'config'), { recursive: true });
  writeFileSync(join(dir, TABLE), files.seconds);
  if (files.heavy !== null) writeFileSync(join(dir, HEAVY_TABLE), files.heavy);
  return dir;
};
const cli = (dir: string, command: string) => {
  const result = spawnSync('bun', [join(ROOT, 'scripts/ci/sit-halves.ts'), command], { cwd: dir, encoding: 'utf8' });
  return { status: result.status, err: result.stderr };
};
const ONE = 'packages/p/tests/sit/one.sit.test.ts';
const TWO = 'packages/p/tests/sit/two.sit.test.ts';
const THREE = 'packages/p/tests/sit/three.sit.test.ts';

test('the CLI: a table with no row for a SIT file makes check, a, b, c and their tails all exit 1 and say what to do', () => {
  const dir = project({ seconds: `5\t${ONE}\n`, heavy: `${ONE}\tx\n` });
  try {
    for (const command of ['check', 'a', 'b', 'c', 'a-tail', 'b-tail', 'c-tail']) {
      const result = cli(dir, command);
      expect(result.status, command).toBe(1);
      expect(result.err, command).toContain('WHAT TO DO');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI: a missing or empty heavy table, and a starter in neither table, make every command exit 1', () => {
  const rows = `5\t${ONE}\n5\t${TWO}\n5\t${THREE}\n`;
  const cases = [
    { label: 'missing heavy table', dir: project({ seconds: rows, heavy: null }), text: 'is missing' },
    { label: 'empty heavy table', dir: project({ seconds: rows, heavy: '# nothing\n' }), text: 'names no file' },
    {
      label: 'an unlisted starter',
      dir: project({ seconds: rows, heavy: `${ONE}\tx\n`, starterText: "import 'scripts/test/two-release';" }),
      text: 'boots the daemon inside the test process',
    },
  ];
  try {
    for (const { label, dir, text } of cases) {
      for (const command of ['check', 'a', 'b', 'c', 'a-tail', 'b-tail', 'c-tail']) {
        const result = cli(dir, command);
        expect(result.status, `${label}: ${command}`).toBe(1);
        expect(result.err, `${label}: ${command}`).toContain(text);
      }
    }
    // and the same project made right is green, so the reds above come from the table and nothing else
    const good = project({
      seconds: rows,
      heavy: `${ONE}\tx\n${TWO}\ty\n`,
      starterText: "import 'scripts/test/two-release';",
    });
    cases.push({ label: 'good', dir: good, text: '' });
    expect(cli(good, 'check').status).toBe(0);
  } finally {
    for (const { dir } of cases) rmSync(dir, { recursive: true, force: true });
  }
});
