import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineConfig } from '../../../contract/index.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { MAX_WAITING_KEYS, waitingKeys } from '../../../host/config/waiting-keys.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { captureLog, HOME, manualClock, TEST_ETAG_KEY } from './support.ts';

/**
 * [kernel: config waiting keys] WHICH keys a waiting change would change: the key paths whose parsed value differs from the
 * version in effect (defaults filled in), sorted, at most 20, never a value, nothing for a file that does not check.
 */
const def = defineConfig({
  file: 'caps.yaml',
  schema: z.strictObject({
    cap: z.number().int().default(10),
    mode: z.string().default('safe'),
    env: z.record(z.string(), z.string()).default({}),
    flags: z.record(z.string(), z.boolean()).default({}),
  }),
  axis: 'configure',
  loosens: (before, after) => (after.cap > (before?.cap ?? 10) ? ['raises the cap'] : []),
});
const target = { plugin: 'caps', def } as const;
const PATH = `${HOME}/config/caps.yaml`;

async function harness(start = 'cap: 5\n') {
  const fs = createMemoryHostFs();
  let judged = true;
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock: manualClock(),
    log: captureLog(),
    binary: 'fy',
    etagKey: TEST_ETAG_KEY,
    defs: [target],
    judge: () => judged,
  });
  await files.reload();
  const port = files.port('caps');
  expect((await port.write(def, undefined, start)).kind).toBe('written');
  judged = false;
  return { fs, files, port, waiting: () => waitingKeys(files.writer(), target) };
}

describe('waitingKeys: the paths a waiting change would change, never a value', () => {
  test('a default the file never wrote is compared too, and a marker value never appears', async () => {
    const h = await harness();
    const MARK = 'ZZ-MARKER-VALUE-9931';
    expect((await h.port.write(def, undefined, `cap: 50\nmode: ${MARK}\n`)).kind).toBe('held');
    const answer = await h.waiting();
    expect(answer.keys).toEqual(['cap', 'mode']);
    expect(JSON.stringify(answer)).not.toContain(MARK);
    expect(JSON.stringify(answer)).not.toContain('50');
  });

  test('a secret reference is named by its path only, also where a map key is a secret’s name', async () => {
    const h = await harness();
    expect((await h.port.write(def, undefined, 'cap: 5\nenv:\n  GITHUB_TOKEN: ${secret:GITHUB_TOKEN}\n')).kind).toBe(
      'held',
    );
    const answer = await h.waiting();
    expect(answer.keys).toEqual(['env.GITHUB_TOKEN']);
    expect(JSON.stringify(answer)).not.toContain('${secret');
  });

  test('more than twenty paths: the first twenty, sorted, and the count of the rest', async () => {
    const h = await harness();
    const many = Array.from({ length: 25 }, (_, index) => `  f${String(index).padStart(2, '0')}: true`).join('\n');
    expect((await h.port.write(def, undefined, `cap: 50\nflags:\n${many}\n`)).kind).toBe('held');
    const answer = await h.waiting();
    expect(answer.keys).toHaveLength(MAX_WAITING_KEYS);
    expect(answer.keysMore).toBe(6);
    expect([...(answer.keys ?? [])].sort()).toEqual([...(answer.keys ?? [])]);
  });

  test('a file that does not check on disk has NO list (never an empty one)', async () => {
    const h = await harness();
    h.fs.seed(PATH, 'cap: 50\nmode: [oops\n');
    await h.files.reload();
    const answer = await h.waiting();
    expect(answer).toEqual({});
    expect('keys' in answer).toBe(false);
  });

  test('nothing waiting: no list', async () => {
    const h = await harness();
    expect(await h.waiting()).toEqual({});
  });
});
