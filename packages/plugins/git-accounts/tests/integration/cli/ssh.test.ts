import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGitSsh } from '../../../cli/adapters/ssh.ts';

let root = '';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'fy-git-ssh-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A stand-in for `ssh`: a tiny script that records its arguments and exits with a chosen code. No network. */
async function standIn(code: number): Promise<{ program: string; record: string }> {
  const program = join(root, 'fake-ssh');
  const record = join(root, 'argv.txt');
  await writeFile(program, `#!/bin/sh\nprintf '%s\\n' "$@" > '${record}'\nexit ${code}\n`);
  await chmod(program, 0o755);
  return { program, record };
}

test('the real adapter runs the program with the exact arguments and returns its exit code', async () => {
  const { program, record } = await standIn(0);
  const code = await runGitSsh(program, ['-p', '22', 'git@example.invalid', 'git-receive-pack']);
  expect(code).toBe(0);
  expect((await readFile(record, 'utf8')).split('\n').filter(Boolean)).toEqual([
    '-p',
    '22',
    'git@example.invalid',
    'git-receive-pack',
  ]);
});

test('a failing program has its own non-zero exit code passed through unchanged', async () => {
  const { program } = await standIn(7);
  expect(await runGitSsh(program, [])).toBe(7);
});
