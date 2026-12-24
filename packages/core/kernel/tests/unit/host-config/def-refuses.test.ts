/**
 * A def's `refuses`: what a SAVE may not newly put into a file whose schema still allows it (a setting nothing acts on). The one place
 * every writer shares (`judgeWrite`) asks it, with the value in effect before, the value that would be written and the file's name; a
 * save that leaves the key as it was, or takes it out, is accepted, and an old file that already holds it still loads and warns, with
 * the fix the note brings itself.
 */
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineConfig } from '../../../contract/index.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { captureLog, HOME, manualClock, TEST_ETAG_KEY } from './support.ts';

const calls: unknown[] = [];
const def = defineConfig({
  collection: 'things',
  name: /^[a-z0-9-]{1,40}$/,
  schema: z.strictObject({ model: z.string().default('x'), cap: z.number().optional() }),
  axis: 'configure',
  loosens: () => [],
  refuses: (before, after, name) => {
    calls.push([before?.cap, after.cap, name]);
    if (name === 'explodes') throw new Error('boom');
    return after.cap !== undefined && after.cap !== before?.cap
      ? [{ message: `cap of ${name ?? '?'} does nothing`, fix: 'write it elsewhere' }]
      : name === 'plain'
        ? ['plain sentence']
        : [];
  },
  notes: (written, name) =>
    (written as { cap?: number }).cap === undefined
      ? []
      : [{ message: `cap of ${name ?? '?'} is not in effect`, fix: 'move it, then take it out' }, 'second one'],
});

const make = () => {
  const fs = createMemoryHostFs();
  const log = captureLog();
  const build = () =>
    createConfigFiles({
      home: HOME,
      fs,
      clock: manualClock(),
      log,
      binary: 'fy',
      etagKey: TEST_ETAG_KEY,
      defs: [{ plugin: 'things', def }],
    });
  return { fs, log, files: build(), path: (relative: string) => `${HOME}/config/${relative}` };
};

describe('config files: a def that refuses a save', () => {
  test('a new key is refused with the def’s sentence and its fix, and nothing is written', async () => {
    const h = make();
    const result = await h.files.write('things', def, 'walk-2', 'cap: 5\n');
    expect(result.kind).toBe('refused');
    if (result.kind !== 'refused') return;
    expect(result.issues).toEqual([
      expect.objectContaining({
        path: 'things/walk-2.yaml',
        severity: 'error',
        message: 'cap of walk-2 does nothing',
        fix: 'write it elsewhere',
      }),
    ]);
    expect(h.fs.snapshot().has(h.path('things/walk-2.yaml'))).toBe(false);
  });

  test('a plain sentence is refused with the default fix', async () => {
    const h = make();
    const result = await h.files.write('things', def, 'plain', 'model: y\n');
    expect(result.kind).toBe('refused');
    if (result.kind === 'refused') expect(result.issues[0]).toMatchObject({ message: 'plain sentence', fix: 'save it without this key' });
  });

  test('a changed key is refused, the same key saved again and a removed key are accepted', async () => {
    const h = make();
    h.fs.seed(h.path('things/walk.yaml'), 'cap: 5\nmodel: x\n');
    await h.files.reload();
    expect((await h.files.write('things', def, 'walk', 'cap: 6\nmodel: x\n')).kind).toBe('refused');
    expect((await h.files.write('things', def, 'walk', 'cap: 5\nmodel: y\n')).kind).toBe('applied');
    expect((await h.files.write('things', def, 'walk', 'model: y\n')).kind).toBe('applied');
  });

  test('a judgement that throws refuses nothing, and says so in the log', async () => {
    const h = make();
    expect((await h.files.write('things', def, 'explodes', 'cap: 5\n')).kind).toBe('applied');
    expect(h.log.lines.join('\n')).toContain('the def\'s `refuses` threw (boom); this save was not judged by it');
  });

  test('a patch is judged against the file it patches', async () => {
    const h = make();
    h.fs.seed(h.path('things/walk.yaml'), 'cap: 5\n');
    await h.files.reload();
    const refused = await h.files.write('things', def, 'walk', { patch: { cap: 9 } });
    expect(refused.kind).toBe('refused');
    expect((await h.files.write('things', def, 'walk', { patch: { model: 'z' } })).kind).toBe('applied');
  });

  test('a file that already holds the key loads, in effect as written, and warns with the note’s own fix', async () => {
    const h = make();
    h.fs.seed(h.path('things/walk.yaml'), 'cap: 5\n');
    await h.files.reload();
    expect(h.files.port('things').collection(def).get('walk')?.cap).toBe(5);
    expect(h.files.status().issues).toEqual([
      expect.objectContaining({ severity: 'warning', message: 'cap of walk is not in effect', fix: 'move it, then take it out' }),
      expect.objectContaining({
        severity: 'warning',
        message: 'second one',
        fix: 'nothing needs doing; remove the key if you do not want the reminder',
      }),
    ]);
  });
});
