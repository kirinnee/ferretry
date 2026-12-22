import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CANARY, FAKE_KIRO, fixture, launched } from '../support/harness-world.ts';

/**
 * The command the harness builds, run FOR REAL against the strict fake Kiro (the unit tier starts no program): no network, no
 * sign-in. The world is the one the unit file of this name uses (`tests/support/harness-world.ts`), which answers every spawn
 * from text; the test host's homes are virtual, so the built command is pointed at a private temp folder before the fake runs.
 */
describe('the command the harness builds, run against the strict fake Kiro (no network, no sign-in)', () => {
  async function runFake(
    env: Record<string, string>,
    over: { permissionMode?: 'auto' | 'skip'; trustWorkspace?: boolean } = {},
  ) {
    const f = await fixture();
    if (over.permissionMode !== undefined || over.trustWorkspace !== undefined)
      f.host.setConfig('harness-kiro.yaml', { binary: FAKE_KIRO, ...over });
    const { run } = await launched(f, 'start');
    // The test host's homes are virtual; the fake runs for real, so the same command is pointed at a private temp folder.
    const home = mkdtempSync(join(tmpdir(), 'kiro-fake-'));
    for (const dir of ['home', 'tmp']) mkdirSync(join(home, dir), { recursive: true });
    const [program, ...args] = run.command.map(part => part.replaceAll(f.spec.home, home));
    const ran = spawnSync(program as string, args, {
      encoding: 'utf8',
      cwd: home,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env, KIRO_DATA_DIR: '/host/leak', CODEX_HOME: '/host/leak' },
    });
    await f.host.stop();
    return { ran, home, done: () => rmSync(home, { recursive: true, force: true }) };
  }
  test('signed out, it shows the login question and exits non-zero, having written only inside the ferret home', async () => {
    const { ran, home, done } = await runFake({});
    expect(ran.status).toBe(4);
    expect(ran.stdout).toContain('You are not logged in');
    expect(await Bun.file(`${home}/xdg-data/kiro-cli/data.sqlite3`).exists()).toBe(true);
    done();
  });
  test('with the synthetic key it runs, sees the host pointers unset, and the flags map as documented', async () => {
    const { ran, done } = await runFake({ KIRO_API_KEY: CANARY });
    done();
    expect(ran.stderr).toBe('');
    expect(ran.status).toBe(0);
    expect(ran.stdout.trim()).toBe('trust_workspace=no trust_all=yes model=auto effort= resume=');
  });
  test('the owner’s trust switch reaches the fake as the workspace flag', async () => {
    const { ran, done } = await runFake({ KIRO_API_KEY: CANARY }, { trustWorkspace: true });
    done();
    expect(ran.stdout.trim()).toBe('trust_workspace=yes trust_all=yes model=auto effort= resume=');
  });
  test('auto mode reaches the fake without the trust-all flag', async () => {
    const { ran, done } = await runFake({ KIRO_API_KEY: CANARY }, { permissionMode: 'auto' });
    done();
    expect(ran.stdout.trim()).toBe('trust_workspace=no trust_all=no model=auto effort= resume=');
  });
});
