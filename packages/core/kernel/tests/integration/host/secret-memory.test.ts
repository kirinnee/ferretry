import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';

test('standalone secret holders confirm the limits before reading secret input', () => {
  // Arrange: do not change the test runner's own limits or dumpability.
  const adapter = new URL('../../../host/adapters/secret-memory.ts', import.meta.url).pathname;
  // Act
  const actual = spawnSync(
    process.execPath,
    [
      '-e',
      `const {secretMemoryRefusal}=await import(${JSON.stringify(adapter)}); console.log(secretMemoryRefusal() ?? 'protected')`,
    ],
    { encoding: 'utf8' },
  );
  // Assert
  expect(actual.status).toBe(0);
  expect(actual.stdout.trim()).toBe('protected');
});

test('unsupported hosts, native faults and failed confirmations refuse before input, and every opened library closes', async () => {
  // Arrange: exercise adapter failures without changing the runner's own limits.
  const { secretMemoryRefusal } = await import('../../../host/adapters/secret-memory.ts');
  let closed = 0;
  let core = 0;
  let dumpable = 0;
  const load = (() => ({
    symbols: { setrlimit: () => core, getrlimit: () => core, prctl: () => dumpable },
    close: () => {
      closed++;
    },
  })) as unknown as typeof import('bun:ffi').dlopen;
  const host = { platform: 'linux', libc: 'fake', resource: 4 };
  // Act + assert
  expect(secretMemoryRefusal({ ...host, platform: 'unsupported' }, load)).toContain('refused');
  expect(
    secretMemoryRefusal(host, (() => {
      throw new Error('missing library');
    }) as typeof load),
  ).toContain('refused');
  expect(secretMemoryRefusal(host, load)).toBeUndefined();
  expect(secretMemoryRefusal({ ...host, platform: 'darwin' }, load)).toBeUndefined();
  core = -1;
  expect(secretMemoryRefusal(host, load)).toContain('refused');
  core = 0;
  dumpable = 1;
  expect(secretMemoryRefusal(host, load)).toContain('refused');
  expect(closed).toBe(4);
});
