import { afterAll, describe, expect, test, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { problems } from '../ci/unit-real-allow.ts';

setDefaultTimeout(30_000); // each case is a child `bun test` or two, on a machine that may be busy

/** The guard is a preload, so it is proven the way it runs: a child `bun test` over planted files. */
const GUARD = resolve(import.meta.dir, 'unit-real-guard.ts');
const ROOT = resolve(import.meta.dir, '../..');
const made: string[] = [];
afterAll(() => {
  for (const directory of made) rmSync(directory, { force: true, recursive: true });
});

const run = (body: string, allow: 'process' | 'server' | 'wait' | '' = '', env: Record<string, string> = {}) => {
  const directory = mkdtempSync(join(tmpdir(), 'unit-real-'));
  made.push(directory);
  mkdirSync(join(directory, 'tests'));
  const file = join(directory, 'tests/planted.test.ts');
  writeFileSync(file, body);
  writeFileSync(join(directory, 'bunfig.toml'), `[test]\npreload = [${JSON.stringify(GUARD)}]\n`);
  writeFileSync(join(directory, 'allow.txt'), `# a list\n${allow === '' ? '' : `${allow}\t${relative(ROOT, file)}\n`}`);
  const child = Bun.spawnSync(['bun', 'test'], {
    cwd: directory,
    env: { ...process.env, UNIT_REAL_RECORD: '', UNIT_REAL_ALLOW: join(directory, 'allow.txt'), ...env },
    stderr: 'pipe',
    stdout: 'pipe',
  });
  return { status: child.exitCode, said: child.stderr.toString() + child.stdout.toString() };
};
const one = (code: string, imports = '') =>
  `import { jest, test } from 'bun:test';\n${imports}\ntest('planted', async () => {\n${code}\n});\n`;

describe('unit-real-guard', () => {
  test.each([
    ['Bun.spawn', one(`Bun.spawn(['true']);`)],
    ['spawnSync', one(`spawnSync('true');`, `import { spawnSync } from 'node:child_process';`)],
    ['execFile', one(`cp.execFile('true');`, `import * as cp from 'child_process';`)],
    ['Bun.spawnSync', one(`spawnSync(['true']);`, `import { spawnSync } from 'bun';`)],
    ['Bun.$', one(`await $\`true\`;`, `import { $ } from 'bun';`)],
  ])('refuses a real process: %s', (name, body) => {
    const { status, said } = run(body);
    expect(status).toBe(1);
    expect(said).toContain(`a unit test may not use a real process: ${name}`);
    expect(run(body, 'process').status).toBe(0);
  });

  test.each([
    ['installed by hand', 'const now = Date.now(); Date.now = () => now; globalThis.setTimeout = (() => 1) as never;'],
    ['of jest', 'jest.useFakeTimers();'],
  ])(
    'a fake clock %s that a file leaves is put back for the next file, which fails naming the first',
    (_kind, leak) => {
      const directory = mkdtempSync(join(tmpdir(), 'unit-real-'));
      made.push(directory);
      writeFileSync(join(directory, 'bunfig.toml'), `[test]\npreload = [${JSON.stringify(GUARD)}]\n`);
      writeFileSync(join(directory, 'allow.txt'), '# a list\n');
      writeFileSync(join(directory, 'a.test.ts'), one(leak));
      writeFileSync(
        join(directory, 'b.test.ts'),
        `import { test } from 'bun:test';\ntest('first', () => {});\ntest('second', async () => { await new Promise(done => setTimeout(done, 1)); });\n`,
      );
      const child = Bun.spawnSync(['bun', 'test', './a.test.ts', './b.test.ts'], {
        cwd: directory,
        env: { ...process.env, UNIT_REAL_RECORD: '', UNIT_REAL_ALLOW: join(directory, 'allow.txt') },
        stderr: 'pipe',
        stdout: 'pipe',
      });
      const said = child.stderr.toString() + child.stdout.toString();
      expect(child.exitCode).toBe(1);
      expect(said).toMatch(/a\.test\.ts left its fake clock installed/u);
      expect(said).toContain('2 pass'); // the file that left it, and the next file's second test: its timers are real again
    },
  );

  test('with the preloads of the unit tier, a refused row is still cleaned up: the next row does not find what it left', () => {
    const directory = mkdtempSync(join(tmpdir(), 'unit-real-'));
    made.push(directory);
    const tier = Bun.TOML.parse(readFileSync(join(ROOT, 'bunfig.unit.toml'), 'utf8')) as {
      test: { preload: string[] };
    };
    const preload = tier.test.preload.map(file => resolve(ROOT, file));
    writeFileSync(join(directory, 'bunfig.toml'), `[test]\npreload = ${JSON.stringify(preload)}\n`);
    writeFileSync(join(directory, 'allow.txt'), '# a list\n');
    writeFileSync(
      join(directory, 'planted.test.ts'),
      `import { expect, test } from 'bun:test';
const kept = new Map<string, string>();
Reflect.set(globalThis, 'localStorage', { removeItem: (key: string) => kept.delete(key) });
test('refused', async () => { kept.set('fy:agenda:kept', 'left'); await new Promise(done => setTimeout(done, 60)); });
test('next', () => { expect(kept.size).toBe(0); });
`,
    );
    const child = Bun.spawnSync(['bun', 'test'], {
      cwd: directory,
      env: { ...process.env, UNIT_REAL_RECORD: '', UNIT_REAL_ALLOW: join(directory, 'allow.txt') },
      stderr: 'pipe',
      stdout: 'pipe',
    });
    const said = child.stderr.toString() + child.stdout.toString();
    expect(said).toContain('a unit test may not use a real wait: setTimeout of 60 ms');
    expect(said).toMatch(/\(fail\) refused/u);
    expect(said).toMatch(/\(pass\) next/u);
  });

  test('a refusal the code under test swallowed still fails its test', () => {
    const { status, said } = run(one(`try { Bun.spawn(['true']); } catch {}`));
    expect(status).toBe(1);
    expect(said).toContain('real process: Bun.spawn(true)');
  });

  test.each([
    ['Bun.serve', one(`Bun.serve({ port: 0, fetch: () => new Response('') }).stop(true);`)],
    [
      'net.Server.listen',
      one(`const s = createServer(); s.listen(0); s.close();`, `import { createServer } from 'node:net';`),
    ],
  ])('refuses a real server: %s', (name, body) => {
    const { status, said } = run(body);
    expect(status).toBe(1);
    expect(said).toContain(`a unit test may not use a real server: ${name}`);
    expect(run(body, 'server').status).toBe(0);
  });

  test.each([
    ['one timer', one(`await new Promise(done => setTimeout(done, 60));`), 'setTimeout of 60 ms'],
    ['a timer names where it was armed', one(`await new Promise(done => setTimeout(done, 60));`), 'armed at:'],
    ['one sleep', one(`await Bun.sleep(60);`), 'Bun.sleep of 60 ms'],
    [
      'a sleep from node',
      one(`await setTimeout(60);`, `import { setTimeout } from 'node:timers/promises';`),
      'setTimeout of 60 ms',
    ],
    [
      'a poll of short waits',
      one(`for (let i = 0; i < 52; i += 1) await new Promise(done => setTimeout(done, 40));`),
      'more than 2000 ms of short waits',
    ],
  ])('refuses a real wait: %s', (_name, body, sentence) => {
    const { status, said } = run(body);
    expect(status).toBe(1);
    expect(said).toContain('a unit test may not use a real wait');
    expect(said).toContain(sentence);
    expect(run(body, 'wait').status).toBe(0);
  });

  test('lets a fake clock, a cleared timer, a short poll and timers side by side through', () => {
    const { status, said } = run(
      one(`
        jest.useFakeTimers();
        let ran = false;
        setTimeout(() => { ran = true; }, 5_000);
        jest.advanceTimersByTime(5_000);
        jest.useRealTimers();
        if (!ran) throw new Error('the fake timer did not run');
        clearTimeout(setTimeout(() => undefined, 5_000));
        await Promise.all(Array.from({ length: 40 }, () => new Promise(done => setTimeout(done, 20))));
        for (let poll = 0; poll < 60; poll += 1) await new Promise(done => setTimeout(done, 5));`),
    );
    expect(said).toContain('1 pass');
    expect(status).toBe(0);
  });

  test('does not blame a test for a timer an earlier one left running', () => {
    const { status, said } = run(`import { test } from 'bun:test';
      let turns = 0;
      test('leaves one', () => void setTimeout(() => { turns = -1; }, 60));
      test('is still busy when it runs out', async () => { while (turns >= 0) { turns += 1; await new Promise(done => setImmediate(done)); } });`);
    expect(said).toContain('2 pass');
    expect(status).toBe(0);
  });

  test('records instead of refusing when it is asked to', () => {
    const directory = mkdtempSync(join(tmpdir(), 'unit-real-record-'));
    made.push(directory);
    const file = join(directory, 'record.tsv');
    const body = one(`Bun.spawnSync(['true', 'secret-argument']); await Bun.sleep(60);`);
    expect(run(body, '', { UNIT_REAL_RECORD: file }).status).toBe(0);
    const recorded = readFileSync(file, 'utf8');
    expect(recorded).toMatch(
      /^process\t.*planted\.test\.ts\tBun\.spawnSync\(true\)\t0\nwait\t.*\tBun\.sleep of 60 ms\t60\n$/u,
    );
  });
});

describe('unit-real-allow', () => {
  const here = () => true;
  test('a shorter list passes, a new line or a new kind is refused', () => {
    const base = 'process,wait\ta.test.ts\nwait\tb.test.ts\n';
    expect(problems('# note\nprocess\ta.test.ts\n', base, here)).toEqual([]);
    expect(problems(`${base}wait\tc.test.ts\n`, base, here).join()).toContain('c.test.ts: a new real wait');
    expect(problems('process,wait\ta.test.ts\nserver,wait\tb.test.ts\n', base, here).join()).toContain(
      'b.test.ts: a new real server',
    );
  });
  test('the first list has no base to be measured against', () => {
    expect(problems('wait\ta.test.ts\n', undefined, here)).toEqual([]);
  });
  test('a file that is gone, an unknown kind and a doubled line are refused', () => {
    expect(problems('wait\ta.test.ts\n', undefined, () => false).join()).toContain('is gone');
    expect(problems('disk\ta.test.ts\n', undefined, here).join()).toContain('no such kind: disk');
    expect(problems('wait\ta.test.ts\nwait\ta.test.ts\n', undefined, here).join()).toContain('listed twice');
  });
});
