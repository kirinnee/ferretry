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
