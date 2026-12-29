import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkChildEnvironment } from '../../../host/check-run.ts';
import { definePlugin, type DaemonImplementation } from '../../../manifest/index.ts';
import { heldCheck } from '../../support/held-check.ts';

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('R689 a temp dir a selftest recreated is gone after a NORMAL check (removeAll runs on the normal exit path)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'check-run-'));
  scratch.push(root);
  let dir = '';
  const manifest = definePlugin({
    id: 'late',
    title: 'late',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    selftest: ['first', 'second'],
  });
  const implementation = {
    half: 'daemon',
    manifest,
    build: () => ({}) as never,
    selftest: {
      first: {
        label: 'first',
        run: async (env: { readonly tempDir: string }) => {
          dir = env.tempDir;
          // recreated after the kernel removed it, while the next selftest is still running
          setTimeout(() => mkdirSync(env.tempDir, { recursive: true }), 20);
          return 'ok';
        },
      },
      second: { label: 'second', run: () => new Promise<string>(resolve => setTimeout(() => resolve('ok'), 45)) },
    },
  } as unknown as DaemonImplementation;
  const realExit = process.exit;
  const { armed, exits } = await heldCheck({
    home: join(root, 'home'),
    host: '127.0.0.1',
    port: 1,
    daemonName: 'fyd',
    version: '5.0.0',
    loadImplementations: async () => [implementation],
  });
  expect(dir).not.toBe('');
  expect(existsSync(dir)).toBe(false);
  // It armed the exit that ends a check which lingers (3 s). Taken away with the answer, it neither fired nor can end this process.
  expect(armed).toContain(3000);
  expect(exits).toEqual([]);
  expect(process.exit).toBe(realExit);
});

// Fake values only: the test proves the NAMES never reach a check's child, so no real credential is involved.
const SEEDED = { GH_TOKEN: 'u1-n2-fake', ANTHROPIC_API_KEY: 'u1-n2-fake', FY_SESSION_TOKEN: 'u1-n2-fake' };

test('U1 checkChildEnvironment keeps PATH and drops every other name of the daemon environment', () => {
  expect(checkChildEnvironment({ PATH: '/opt/bin:/usr/bin', HOME: '/home/x', ...SEEDED })).toEqual({
    PATH: '/opt/bin:/usr/bin',
  });
  expect(checkChildEnvironment({ ...SEEDED })).toEqual({ PATH: '/usr/bin:/bin' });
});
