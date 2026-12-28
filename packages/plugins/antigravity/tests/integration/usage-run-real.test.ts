/** The run of `agy usage --json` against the kernel's REAL spawn: a stand-in program (a shell script), never a real agy. */
import { afterEach, expect, test } from 'bun:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bunSpawn } from '@ferretry/kernel/host';
import { milliseconds } from '@ferretry/std';
import { runAgyUsage } from '../../daemon/lib/usage-child.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const program = async (script: string): Promise<{ readonly dir: string; readonly binary: string }> => {
  const dir = await mkdtemp(join(tmpdir(), 'agy-usage-real-'));
  parents.push(dir);
  const binary = join(dir, 'agy');
  await writeFile(binary, `#!/bin/sh\n${script}\n`);
  await chmod(binary, 0o755);
  return { dir, binary };
};
const kernel = () => ({
  spawn: bunSpawn({ PATH: process.env.PATH ?? '' }, () => undefined, {}, { PATH: process.env.PATH ?? '' }),
});

// The stand-in never ends by itself (it ignores SIGTERM and loops), so that the run answers at all is the proof that the kernel's
// deadline ended it; no wall-clock bound is asserted (the test tiers forbid one here).
test('a child that ignores SIGTERM and never answers is ended at the time limit, and the run answers nothing', async () => {
  const { dir, binary } = await program('trap "" TERM\nwhile true; do sleep 1; done');
  const text = await runAgyUsage(kernel() as never, dir, milliseconds(400))(binary);
  expect(text).toBeUndefined();
});

test('a child that prints its answer and exits 0 is read whole, in the home it was given', async () => {
  const { dir, binary } = await program('printf \'{"home":"%s","args":"%s"}\' "$HOME" "$*"');
  const text = await runAgyUsage(kernel() as never, dir)(binary);
  expect(JSON.parse(text ?? '{}')).toEqual({ home: dir, args: 'usage --json' });
});

test('a child that prints more than the cap gives nothing, never a cut answer read as whole', async () => {
  const { dir, binary } = await program('head -c 400000 /dev/zero | tr "\\\\0" "x"');
  expect(await runAgyUsage(kernel() as never, dir)(binary)).toBeUndefined();
});
