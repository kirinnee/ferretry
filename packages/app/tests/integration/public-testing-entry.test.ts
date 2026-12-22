/**
 * The public testing entry (`@ferretry/app/testing`), imported by a FRESH interpreter. A suite that uses only the connect fakes
 * must not get a DOM for it: whether importing the entry registers one can be seen only from a process that had none, so the
 * case runs a second `bun`. The cases that use the entry in this process are tests/unit/ui/public-facilities.test.tsx.
 */
import { expect, test } from 'bun:test';

test('connect-only users of the public testing entry keep their environment without a DOM', () => {
  const entry = new URL('../../src/testing/index.ts', import.meta.url).href;
  const checked = Bun.spawnSync([
    'bun',
    '-e',
    `
    const before = typeof globalThis.document;
    const { fakeDeviceClaims } = await import(${JSON.stringify(entry)});
    if (typeof globalThis.document !== before) throw new Error('the connect fake registered a DOM');
    if (fakeDeviceClaims().asked.length !== 0) throw new Error('the connect fake changed');
  `,
  ]);
  expect(checked.exitCode).toBe(0);
});
