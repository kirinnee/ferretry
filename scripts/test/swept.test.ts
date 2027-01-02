/** What `swept.sh` lets through to the tests it starts: the older SQLite of the devshell, or the guard that stands on it is off without a word. */
import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';

const root = join(import.meta.dir, '../..');
const GUARD = 'packages/core/kernel/tests/unit/older-sqlite-guard.test.ts';

async function run(command: readonly string[], env: Record<string, string>): Promise<{ code: number; said: string }> {
  const { FY_OLDER_SQLITE: _older, CI: _ci, ...rest } = process.env;
  const child = Bun.spawn([...command, 'bun', 'test', '--config=bunfig.unit.toml', GUARD], {
    cwd: root,
    env: { ...rest, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, said: `${out}\n${err}` };
}

describe('the older SQLite under swept.sh', () => {
  it('is awake in a test that swept.sh starts, as GitHub starts them', async () => {
    const older = process.env.FY_OLDER_SQLITE ?? '';
    expect(older, 'run this in the devshell').not.toBe('');
    const { code, said } = await run(['./scripts/test/swept.sh'], { CI: 'true', FY_OLDER_SQLITE: older });
    expect(said).toMatch(/SQLite 3\.43\.2 prepared [1-9]\d* different statements/u);
    expect(code).toBe(0);
  }, 120_000);

  it('is an error in CI when it is missing, and said once anywhere else', async () => {
    const inCi = await run([], { CI: 'true' });
    expect(inCi.code).not.toBe(0);
    expect(inCi.said).toContain('FY_OLDER_SQLITE names no older SQLite');
    const here = await run([], {});
    expect(here.code).toBe(0);
    expect(here.said.split('No statement of this run is tried on an older one')).toHaveLength(2);
  }, 120_000);
});
