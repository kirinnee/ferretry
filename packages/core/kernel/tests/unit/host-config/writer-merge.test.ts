import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineConfig } from '../../../contract/index.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { patchedValue } from '../../../host/config/patch.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { captureLog, HOME, manualClock } from './support.ts';

/**
 * `ConfigFilesWriter.write(target, { patch, within, deep })` (Gate's writer alone): a named section merges into the
 * mapping already there, one level (`within`) or two (`deep`), in the version in effect and in a waiting edit alike. The
 * hold rule is unchanged: the merged result is judged against what is in effect.
 */
const entry = z.strictObject({ use: z.boolean().default(true), configure: z.boolean().default(true) }).prefault({});
const grantsDef = defineConfig({
  file: 'levels.yaml',
  schema: z.strictObject({
    grants: z.strictObject({ a: entry, b: entry, c: entry }).prefault({}),
    other: z.strictObject({ n: z.number().default(1) }).prefault({}),
  }),
  axis: 'configure',
  loosens: (before, after) => {
    const was: Record<string, { use?: boolean; configure?: boolean }> = before?.grants ?? { a: {}, b: {}, c: {} };
    const out: string[] = [];
    for (const key of ['a', 'b', 'c'] as const)
      for (const axis of ['use', 'configure'] as const)
        if (after.grants[key][axis] && was[key]?.[axis] === false) out.push(`${key}.${axis} turned on`);
    return out;
  },
});

const PATH = `${HOME}/config/levels.yaml`;
const target = { plugin: 'levels', def: grantsDef };

function harness() {
  const fs = createMemoryHostFs();
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock: manualClock(),
    log: captureLog(),
    binary: 'fy',
    defs: [{ plugin: 'levels', def: grantsDef }],
  });
  const writer = files.writer();
  const port = files.port('levels');
  const disk = () => String(fs.snapshot().get(PATH));
  const start = async (text: string | undefined) => {
    if (text !== undefined) fs.seed(PATH, text);
    await files.reload();
  };
  const effective = () => port.file(grantsDef)?.grants;
  return { fs, files, writer, port, disk, start, effective };
}

const IN_EFFECT =
  '# the owner’s grants\ngrants:\n  a:\n    use: false # off\n    configure: true\n  b:\n    use: false\n';
const MERGE = { patch: { grants: { a: { configure: false } } }, within: ['grants'], deep: true as const };

describe('a Gate write with within + deep', () => {
  test('without the option a write is what it always was: the section is replaced whole', async () => {
    const h = harness();
    await h.start(IN_EFFECT);
    // the whole section replaces the old one: a.use reads its default (on) again, which is wider, so it is held without the yes
    expect((await h.writer.write(target, { patch: { grants: { a: { configure: false } } } })).kind).toBe('held');
    const outcome = await h.writer.write(
      target,
      { patch: { grants: { a: { configure: false } } } },
      { confirmedLoosening: true },
    );
    expect(outcome.kind).toBe('written');
    expect(h.effective()).toEqual({
      a: { use: true, configure: false },
      b: { use: true, configure: true },
      c: { use: true, configure: true },
    });
  });

  test('deep: only the named axis changes; the other axis, other capabilities and comments stay', async () => {
    const h = harness();
    await h.start(IN_EFFECT);
    const outcome = await h.writer.write(target, MERGE);
    expect(outcome.kind).toBe('written');
    expect(h.effective()).toEqual({
      a: { use: false, configure: false },
      b: { use: false, configure: true },
      c: { use: true, configure: true },
    });
    expect(h.disk()).toContain('# the owner’s grants');
    expect(h.disk()).toContain('use: false # off');
  });

  test('within alone replaces the capability entry whole (why deep exists)', async () => {
    const h = harness();
    await h.start(IN_EFFECT);
    await h.writer.write(target, { ...MERGE, deep: undefined } as never, { confirmedLoosening: true });
    expect(h.effective()?.a).toEqual({ use: true, configure: false });
  });

  test('a change waiting in the file for another axis keeps waiting, unchanged, and is not put into effect', async () => {
    const h = harness();
    await h.start(IN_EFFECT);
    // somebody writes b.use back on by hand: a loosening, held
    h.fs.seed(PATH, IN_EFFECT.replace('  b:\n    use: false', '  b:\n    use: true'));
    await h.files.reload();
    expect(h.port.fileState(grantsDef).state).toBe('held');
    const outcome = await h.writer.write(target, MERGE);
    expect(outcome).toMatchObject({ kind: 'written', stillHeld: { sentences: ['b.use turned on'] } });
    expect(h.effective()).toEqual({
      a: { use: false, configure: false },
      b: { use: false, configure: true },
      c: { use: true, configure: true },
    });
    expect(h.port.fileState(grantsDef).state).toBe('held');
    // the waiting text carries both: the owner's narrowing and the still waiting b.use
    expect(h.disk()).toContain('b:\n    use: true');
    expect(h.disk()).toMatch(/a:\n\s+use: false.*\n\s+configure: false/);
  });

  test('the merged result is judged: a write that turns an axis on is HELD without the yes, written with it', async () => {
    const h = harness();
    await h.start(IN_EFFECT);
    const wider = { patch: { grants: { a: { use: true } } }, within: ['grants'], deep: true as const };
    const held = await h.writer.write(target, wider);
    expect(held.kind).toBe('held');
    expect(h.effective()?.a.use).toBe(false);
    expect((await h.writer.write(target, wider, { confirmedLoosening: true })).kind).toBe('written');
    expect(h.effective()?.a.use).toBe(true);
  });

  test.each([
    ['no file', undefined],
    ['an empty file', ''],
    ['no grants block', 'other:\n  n: 2\n'],
    ['a block without that capability', 'grants:\n  b:\n    use: false\n'],
    ['half a capability', 'grants:\n  a:\n    use: false\n'],
  ])('%s: nothing the patch does not name turns on', async (_name, text) => {
    const h = harness();
    await h.start(text);
    const before = h.effective() ?? { a: { use: true, configure: true } };
    const outcome = await h.writer.write(target, MERGE);
    expect(outcome.kind).toBe('written');
    const after = h.effective();
    for (const key of ['a', 'b', 'c'] as const)
      for (const axis of ['use', 'configure'] as const)
        if (after?.[key][axis] === true)
          expect((before as Record<string, Record<string, boolean>>)[key]?.[axis] ?? true).toBe(true);
    expect(after?.a.configure).toBe(false);
  });

  test('deep without within, deep that is not true, and within that is not a list are refused, never guessed', async () => {
    const h = harness();
    await h.start(IN_EFFECT);
    for (const edit of [
      { patch: { grants: { a: { configure: false } } }, deep: true },
      { patch: { grants: { a: { configure: false } } }, within: ['grants'], deep: false },
      { patch: { grants: { a: { configure: false } } }, within: ['grants'], deep: 1 },
      { patch: { grants: { a: { configure: false } } }, within: 'grants', deep: true },
    ])
      expect(await h.writer.write(target, edit as never)).toMatchObject({ kind: 'refused', reason: 'schema' });
    expect(h.effective()?.a).toEqual({ use: false, configure: true });
  });
});

describe('a Gate write with refuseIfHeld', () => {
  const WIDER = { patch: { grants: { a: { use: true } } }, within: ['grants'], deep: true as const };

  test('an edit that would be held is refused would_hold: the file is as it was, byte for byte, and nothing waits', async () => {
    const h = harness();
    await h.start(IN_EFFECT);
    const before = h.disk();
    const outcome = await h.writer.write(target, WIDER, { refuseIfHeld: true });
    expect(outcome).toEqual({ kind: 'refused', reason: 'would_hold', issues: [], sentences: ['a.use turned on'] });
    expect(h.disk()).toBe(before);
    expect(h.files.held()).toHaveLength(0);
  });

  test('with something else waiting in the file, a wider edit is refused and what waits is untouched, byte for byte', async () => {
    const h = harness();
    await h.start(IN_EFFECT);
    h.fs.seed(PATH, IN_EFFECT.replace('  b:\n    use: false', '  b:\n    use: true'));
    await h.files.reload();
    const before = h.disk();
    const outcome = await h.writer.write(target, WIDER, { refuseIfHeld: true });
    expect(outcome).toMatchObject({ kind: 'refused', reason: 'would_hold' });
    expect(h.disk()).toBe(before);
    expect(h.files.held()).toHaveLength(1);
  });

  test('something else waiting never causes a refusal: a narrowing is written beside it', async () => {
    const h = harness();
    await h.start(IN_EFFECT);
    h.fs.seed(PATH, IN_EFFECT.replace('  b:\n    use: false', '  b:\n    use: true'));
    await h.files.reload();
    const outcome = await h.writer.write(target, MERGE, { refuseIfHeld: true });
    expect(outcome).toMatchObject({ kind: 'written', stillHeld: { sentences: ['b.use turned on'] } });
    expect(h.effective()?.a).toEqual({ use: false, configure: false });
  });

  test('with the yes it is written, as before; without either option a write is what it always was', async () => {
    const h = harness();
    await h.start(IN_EFFECT);
    expect((await h.writer.write(target, WIDER, { refuseIfHeld: true, confirmedLoosening: true })).kind).toBe(
      'written',
    );
    expect(h.effective()?.a.use).toBe(true);
    const plain = harness();
    await plain.start('grants:\n  a:\n    use: false\n');
    expect((await plain.writer.write(target, { patch: { other: { n: 2 } } })).kind).toBe('written');
    expect(plain.disk()).toBe(
      '# yaml-language-server: $schema=.schema/levels.json\n\ngrants:\n  a:\n    use: false\nother:\n  n: 2\n',
    );
  });
});

describe('patchedValue deep', () => {
  const current = { grants: { a: { use: false, configure: true }, b: { use: false } }, list: { x: [1, 2] } };

  test('a list is replaced whole, a scalar replaces, undefined removes at both levels', () => {
    const next = patchedValue(
      current,
      { list: { x: [3] }, grants: { a: { use: undefined }, b: 5 } },
      ['grants', 'list'],
      current,
      true,
    );
    expect(next).toEqual({ grants: { a: { configure: true }, b: 5 }, list: { x: [3] } });
  });

  test('__proto__ is an ordinary key on the deeper level and pollutes nothing', () => {
    const patch = JSON.parse('{"grants":{"__proto__":{"use":true}}}') as Record<string, unknown>;
    const next = patchedValue(current, patch, ['grants'], current, true);
    expect(Object.keys(next.grants as object)).toContain('__proto__');
    expect(Object.getPrototypeOf(next.grants)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).use).toBeUndefined();
  });

  test('without deep it is the one-level merge, as before', () => {
    expect(patchedValue(current, { grants: { a: { configure: false } } }, ['grants'])).toEqual({
      grants: { a: { configure: false }, b: { use: false } },
      list: { x: [1, 2] },
    });
  });
});
