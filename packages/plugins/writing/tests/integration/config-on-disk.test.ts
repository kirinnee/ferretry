/**
 * The writing prompt over the REAL config service (the checker, the disk and the last-good rule), not a stand-in:
 * a hand edit is read, a broken edit keeps the last good prompt in effect and says what is wrong, an owner save keeps
 * the comments, and a save against a stale etag is refused.
 */
import { describe, expect, test } from 'bun:test';
import type { Clock, ConfigFileDef, Log } from '@ferretry/kernel/contract';
import { createConfigFiles } from '../../../../core/kernel/host/config/service.ts';
import { createMemoryHostFs } from '../../../../core/kernel/host/state/memory-fs.ts';
import { DEFAULT_WRITING_PROMPT, WRITING_CONFIG } from '../../contract/index.ts';
import { PromptStore } from '../../daemon/lib/prompt-store.ts';

const clock: Pick<Clock, 'nowMs' | 'after' | 'every'> = {
  nowMs: () => 1_000_000,
  after: () => () => undefined,
  every: () => () => undefined,
};
const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
};
const HOME = '/home/fy-writing';
const FILE = `${HOME}/config/writing.yaml`;

async function world(initial?: string) {
  const fs = createMemoryHostFs();
  if (initial !== undefined) fs.seed(FILE, initial);
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock,
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'writing', def: WRITING_CONFIG as ConfigFileDef<unknown> }],
  });
  await files.reload();
  return { fs, files, store: new PromptStore(files.port('writing')) };
}

describe('writing.yaml on the real config service', () => {
  test('with no file the built-in prompt is in effect', async () => {
    const { store } = await world();
    expect(store.text()).toBe(DEFAULT_WRITING_PROMPT);
  });

  test('a hand-written prompt is read, and a later broken edit keeps the last good one and says what is wrong', async () => {
    const { fs, files, store } = await world('prompt: Be brief.\n');
    expect(store.text()).toBe('Be brief.');
    fs.seed(FILE, 'prompt: [unclosed\n');
    await files.reload();
    expect(store.text()).toBe('Be brief.');
    const document = await store.document();
    expect(document.text).toBe('Be brief.');
    expect(document.problems.length).toBeGreaterThan(0);
  });

  test('a file with an unknown key is refused as a whole and the last good prompt stays', async () => {
    const { fs, files, store } = await world('prompt: Be brief.\n');
    fs.seed(FILE, 'prompt: Changed.\nstyle: loud\n');
    await files.reload();
    expect(store.text()).toBe('Be brief.');
    expect((await store.document()).problems.length).toBeGreaterThan(0);
  });

  test('an owner save keeps the comments in the file and is read back; a blank save restores the default', async () => {
    const { fs, files, store } = await world('# my words\nprompt: Be brief. # short\n');
    const before = await store.document();
    const saved = await store.write('Be briefer.', before.etag);
    expect(saved.kind).toBe('written');
    await files.reload();
    expect(store.text()).toBe('Be briefer.');
    const text = fs.snapshot().get(FILE) ?? '';
    expect(text).toContain('# my words');
    const blank = await store.write('', (await store.document()).etag);
    expect(blank.kind).toBe('written');
    await files.reload();
    expect(store.text()).toBe(DEFAULT_WRITING_PROMPT);
  });

  test('a save against a stale etag is a conflict and changes nothing', async () => {
    const { files, store } = await world('prompt: Be brief.\n');
    expect(await store.write('Other.', 'stale')).toEqual({ kind: 'conflict' });
    await files.reload();
    expect(store.text()).toBe('Be brief.');
  });

  test('a raw secret pasted into the prompt is refused and the file is untouched', async () => {
    const { files, store, fs } = await world('prompt: Be brief.\n');
    const before = fs.snapshot().get(FILE);
    const result = await store.write(
      'use token sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      (await store.document()).etag,
    );
    await files.reload();
    expect(result.kind).toBe('refused');
    expect(store.text()).toBe('Be brief.');
    expect(fs.snapshot().get(FILE)).toBe(before);
  });
});
