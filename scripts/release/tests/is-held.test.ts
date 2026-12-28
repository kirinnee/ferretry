/** scripts/release/is-held.sh: the one rule "a release is held when its major is above scripts/release/everyone-major". */
import { afterAll, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repository = join(import.meta.dir, '../../..');
const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

/** A copy of the real script beside a fact file holding `fact` (undefined: no fact file at all). */
function run(tag: string, fact: string | undefined) {
  const directory = mkdtempSync(join(tmpdir(), 'is-held-'));
  scratch.push(directory);
  mkdirSync(join(directory, 'scripts/release'), { recursive: true });
  cpSync(join(repository, 'scripts/release/is-held.sh'), join(directory, 'scripts/release/is-held.sh'));
  if (fact !== undefined) writeFileSync(join(directory, 'scripts/release/everyone-major'), fact);
  const result = Bun.spawnSync(['bash', join(directory, 'scripts/release/is-held.sh'), tag]);
  return { status: result.exitCode, out: result.stdout.toString().trim() };
}

describe('is-held.sh', () => {
  test('the committed fact is a whole number', () => {
    const fact = Bun.file(join(repository, 'scripts/release/everyone-major'));
    return expect(fact.text()).resolves.toMatch(/^[1-9][0-9]*\n$/u);
  });

  test("a major that is not the fact's is held, the fact's own major is not", () => {
    expect(run('v5.0.0', '4\n')).toEqual({ status: 0, out: 'true' });
    expect(run('v6.1.2', '4\n')).toEqual({ status: 0, out: 'true' });
    expect(run('v5.0.0-rc.1', '4\n')).toEqual({ status: 0, out: 'true' });
    expect(run('v4.297.5', '4\n')).toEqual({ status: 0, out: 'false' });
    expect(run('v3.9.9', '4\n')).toEqual({ status: 0, out: 'true' });
  });

  test('with the fact at 5 a 5.x goes everywhere; a 6.x and a late 4.x repair are held', () => {
    expect(run('v5.0.0', '5\n')).toEqual({ status: 0, out: 'false' });
    expect(run('v4.297.5', '5\n')).toEqual({ status: 0, out: 'true' });
    expect(run('v6.0.0', '5\n')).toEqual({ status: 0, out: 'true' });
  });

  test('a missing or odd fact fails closed: no answer, exit 2', () => {
    for (const fact of [undefined, '', 'four\n', '0\n', '4 5\n', '-1\n']) {
      expect(run('v5.0.0', fact)).toEqual({ status: 2, out: '' });
    }
  });

  test('an odd tag fails closed: no answer, exit 2', () => {
    for (const tag of ['', '5.0.0', 'v5.0', 'v5.0.0-beta.1', 'v5.0.0-rc', 'vx.0.0', 'v5.0.0 ']) {
      expect(run(tag, '4\n')).toEqual({ status: 2, out: '' });
    }
  });
});
