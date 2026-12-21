// The argument contract of scripts/ci/node-proof.sh. The selection itself is affected.test.ts; the runs are the test servers'.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dir, 'node-proof.sh');
const run = (...args: string[]) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8' });

test('a node proof refuses to guess its base', () => {
  const result = run();
  expect(result.status).toBe(2);
  expect(result.stderr).toContain('--base <ref> is required');
});

test('a node proof refuses an argument it does not know', () => {
  const result = run('--base', 'origin/x', '--everything');
  expect(result.status).toBe(2);
  expect(result.stderr).toContain('unknown argument --everything');
});
