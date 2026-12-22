/**
 * The no-passkey fact is a COMPILE-TIME one: proved on real compiles of the contract (`Bun.build` with and without the
 * define; the run-time answers are `tests/unit/contract/test-build-skips-passkey.test.ts`), because a runtime flag in a test would prove nothing about what a release binary does.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scratch = mkdtempSync(join(tmpdir(), 'fy-test-build-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const contract = join(import.meta.dir, '../../../contract/try-instance.ts');

async function compiled(define: Record<string, string>): Promise<boolean> {
  const entry = join(scratch, `entry-${Math.random().toString(36).slice(2)}.ts`);
  writeFileSync(
    entry,
    `import { TRY_INSTANCE } from ${JSON.stringify(contract)};\nconsole.log(String(TRY_INSTANCE));\n`,
  );
  const built = await Bun.build({ entrypoints: [entry], target: 'bun', define });
  expect(built.success).toBe(true);
  const [output] = built.outputs;
  if (output === undefined) throw new Error('the build made no output');
  const out = `${entry}.js`;
  writeFileSync(out, await output.text());
  const run = Bun.spawnSync(['bun', out]);
  expect(run.exitCode).toBe(0);
  return run.stdout.toString().trim() === 'true';
}

describe('the no-passkey fact', () => {
  test('a real compile without the define skips nothing; with it, the passkey is skipped', async () => {
    expect(await compiled({})).toBe(false);
    expect(await compiled({ __FY_TRY_INSTANCE__: 'false' })).toBe(false);
    expect(await compiled({ __FY_TRY_INSTANCE__: 'true' })).toBe(true);
  });
});
