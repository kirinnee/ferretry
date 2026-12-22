import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { allowedPaths, runsConcurrently, unsettledMatchers } from './settle-before-match.ts';

const root = join(import.meta.dir, '../..');
const GATE = 'scripts/validate/settle-before-match.sh';
const SCANNER = 'scripts/validate/settle-before-match.ts';
const ALLOW = 'scripts/validate/settle-before-match.allow';

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { force: true, recursive: true });
});

/** A throwaway git repo holding the gate, an allow list and the planted sources; returns the gate's run. */
const run = (files: Record<string, string>, allow = '') => {
  const dir = mkdtempSync(join(tmpdir(), 'fy-settle-before-match-'));
  scratch.push(dir);
  mkdirSync(join(dir, 'scripts/validate'), { recursive: true });
  for (const file of [GATE, SCANNER]) copyFileSync(join(root, file), join(dir, file));
  writeFileSync(join(dir, ALLOW), allow);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const git = (...args: string[]) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  git('add', '-A');
  return spawnSync('bash', [join(dir, GATE)], { cwd: dir, encoding: 'utf8' });
};

const RAW = "it.concurrent('a', async () => {\n  await expect(start()).rejects.toThrow('x');\n});\n";
const SETTLED =
  "it.concurrent('a', async () => {\n  await expect((await settled(start())).promise).rejects.toThrow('x');\n});\n";
const PATH = 'packages/plugins/demo/tests/integration/a.test.ts';

describe('the settle-before-match scanner', () => {
  test('sees a concurrent file by a code line, not by a comment', () => {
    expect(runsConcurrently("describe.concurrent('a', () => {});")).toBe(true);
    expect(runsConcurrently("it.concurrent.each([1])('a', () => {});")).toBe(true);
    expect(runsConcurrently('// the cases of one describe.concurrent overlap\n * and it.concurrent too\n')).toBe(false);
    expect(runsConcurrently("it('a', () => {});")).toBe(false);
  });

  test('names the line of a raw matcher, whether it is rejects or resolves', () => {
    const hits = unsettledMatchers('a;\nawait expect(p).resolves.toBe(1);\nawait expect(q).rejects.toThrow();\n');
    expect(hits.map(hit => hit.line)).toEqual([2, 3]);
  });

  test('accepts a matcher fed through settled, on one line or split over several', () => {
    expect(unsettledMatchers(SETTLED)).toEqual([]);
    expect(
      unsettledMatchers('await expect(\n  (await settled(\n    start(),\n  )).promise,\n).rejects.toThrow();\n'),
    ).toEqual([]);
  });

  test('refuses a promise settled elsewhere, a negated matcher and a multi-line raw argument', () => {
    expect(unsettledMatchers('await expect(box.promise).rejects.toThrow();')).toHaveLength(1);
    expect(unsettledMatchers('await expect(p).resolves.not.toBe(1);')).toHaveLength(1);
    expect(unsettledMatchers('await expect(\n  start(\n    a,\n  ),\n).rejects.toThrow();')).toHaveLength(1);
  });

  test('ignores a comment that explains the matcher', () => {
    expect(unsettledMatchers('// `expect(p).rejects` spins the loop\n * and so does .resolves\n')).toEqual([]);
  });

  test('reads the allow list as its first column', () => {
    expect(allowedPaths('# note\na.test.ts\twhy\n\nb.test.ts\twhy too\n')).toEqual(['a.test.ts', 'b.test.ts']);
  });
});

describe('the settle-before-match gate', () => {
  test('is clean on this repository', () => {
    const result = spawnSync('bash', [join(root, GATE)], { cwd: root, encoding: 'utf8' });
    // A stale allow-list line is a note on stdout, not a failure: only a violation (❌) may fail this.
    expect(result.stderr).not.toContain('❌');
    expect(result.status).toBe(0);
  });

  test('refuses a raw matcher in a concurrent file, naming file and line', () => {
    const result = run({ [PATH]: RAW });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${PATH}:2:`);
  });

  test('passes the same file once the promise went through settled', () => {
    const result = run({ [PATH]: SETTLED });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  test('does not look at a file that runs nothing concurrently', () => {
    const result = run({ [PATH]: "it('a', async () => {\n  await expect(start()).rejects.toThrow();\n});\n" });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  test('lets an allow-listed file keep its raw matcher', () => {
    const result = run({ [PATH]: RAW }, `${PATH}\tmade serial elsewhere\n`);
    expect(result.status).toBe(0);
  });

  test('says so when an allow-listed file needs no entry, and still passes', () => {
    const result = run({ [PATH]: SETTLED }, `${PATH}\tmade serial elsewhere\n`);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('delete the line');
    expect(result.stderr).toBe('');
  });
});
