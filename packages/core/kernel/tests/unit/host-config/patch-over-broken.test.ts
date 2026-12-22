import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineConfig } from '../../../contract/index.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { captureLog, HOME, manualClock, TEST_ETAG_KEY } from './support.ts';

/** Two caps (raising either loosens), a section, and a free text that may name a secret. */
const capsDef = defineConfig({
  file: 'caps.yaml',
  schema: z.strictObject({
    capA: z.number().int().default(10),
    capB: z.number().int().default(10),
    token: z.string().optional(),
    window: z.strictObject({ from: z.number().default(1), to: z.number().default(2) }).optional(),
  }),
  axis: 'configure',
  loosens: (before, after) =>
    (['capA', 'capB'] as const).flatMap(key =>
      after[key] > (before?.[key] ?? 10) ? [`raises ${key} from ${before?.[key] ?? 10} to ${after[key]}`] : [],
    ),
});
/** An item that is nothing without its `command`, as an MCP server is. */
const itemsDef = defineConfig({
  collection: 'items',
  name: /^[a-z]{1,8}$/,
  schema: z.strictObject({ command: z.string(), wide: z.boolean().default(false), mode: z.string().optional() }),
  axis: 'configure',
  loosens: (before, after) => (after.wide && before?.wide !== true ? ['makes the item wide'] : []),
});

const PATH = `${HOME}/config/caps.yaml`;
const ITEM = `${HOME}/config/items/a.yaml`;
const REFERENCE = '${secret:OTHERS}';

function harness(verdict = true) {
  const fs = createMemoryHostFs();
  const asked: { sentences: readonly string[]; secretAdd?: true }[] = [];
  const make = () =>
    createConfigFiles({
      home: HOME,
      fs,
      clock: manualClock(),
      log: captureLog(),
      binary: 'fy',
      etagKey: TEST_ETAG_KEY,
      defs: [
        { plugin: 'caps', def: capsDef },
        { plugin: 'caps', def: itemsDef },
      ],
      judge: input => (asked.push(input), verdict),
    });
  const files = make();
  const port = files.port('caps');
  /** Both caps at 5 in effect, then `text` straight onto the disk. */
  const over = async (text: string) => {
    fs.seed(PATH, 'capA: 5\ncapB: 5\n');
    await files.reload();
    fs.seed(PATH, text);
    await files.reload();
    expect(port.fileState(capsDef).state).toBe('invalid');
    expect(files.held()).toEqual([]);
  };
  const disk = (path = PATH) => fs.snapshot().get(path);
  return { fs, files, make, port, asked, over, disk, caps: () => port.file(capsDef) };
}

/** `capA: 50` is the line nobody was shown; `capB` holds the mistake. */
const BROKEN = 'capA: 50 # mine\ncapB: oops\n';

describe('a patch of a file that does not check is made to the version in effect AND to the text on disk', () => {
  const writers = {
    write: (h: ReturnType<typeof harness>, patch: Record<string, unknown>) =>
      h.port.write(capsDef, undefined, { patch }),
    writeAsCaller: (h: ReturnType<typeof harness>, patch: Record<string, unknown>) =>
      h.port.writeAsCaller(capsDef, undefined, { patch }),
    writeAsOwner: (h: ReturnType<typeof harness>, patch: Record<string, unknown>) =>
      h.port.writeAsOwner(capsDef, undefined, { patch }),
  };
  for (const [name, act] of Object.entries(writers)) {
    test(`${name}: a tightening that repairs the file is in effect at once; the other line waits, named, and nobody is asked`, async () => {
      const h = harness();
      await h.over(BROKEN);
      const outcome = await act(h, { capB: 1 });
      expect(outcome).toMatchObject({ kind: 'written', stillHeld: { sentences: ['raises capA from 5 to 50'] } });
      expect(h.caps()).toMatchObject({ capA: 5, capB: 1 });
      expect(h.disk()).toEndWith('capA: 50 # mine\ncapB: 1\n');
      expect(h.asked).toEqual([]);
    });

    test(`${name}: the caller's own loosening is asked about alone, and only it goes into effect`, async () => {
      const h = harness();
      await h.over(BROKEN);
      expect(await act(h, { capB: 9 })).toMatchObject({ kind: 'written', loosened: ['raises capB from 5 to 9'] });
      expect(h.asked.map(input => input.sentences)).toEqual([['raises capB from 5 to 9']]);
      expect(h.caps()).toMatchObject({ capA: 5, capB: 9 });
      expect(h.files.held()).toHaveLength(1);
    });
  }

  test('a yes already given for the caller (`confirmedLoosening`, as Gate’s own saves carry) covers the caller’s change alone', async () => {
    const h = harness(false);
    await h.over(BROKEN);
    const result = await h.files.write(
      'caps',
      capsDef,
      undefined,
      { patch: { capB: 9 } },
      { confirmedLoosening: true },
    );
    expect(result.kind).toBe('applied');
    expect(h.caps()).toMatchObject({ capA: 5, capB: 9 });
  });

  test('a loosening nobody allows waits with the other line, and nothing is in effect', async () => {
    const h = harness(false);
    await h.over(BROKEN);
    expect(await h.port.write(capsDef, undefined, { patch: { capB: 9 } })).toMatchObject({
      kind: 'held',
      sentences: ['raises capA from 5 to 50', 'raises capB from 5 to 9'],
    });
    expect(h.caps()).toMatchObject({ capA: 5, capB: 5 });
  });

  test('`within` merges into each version’s own section', async () => {
    const h = harness();
    await h.over('capA: 50\ncapB: oops\nwindow:\n  from: 7\n');
    await h.port.writeAsOwner(capsDef, undefined, { patch: { window: { to: 9 } }, within: ['window'] });
    expect(h.caps()).toMatchObject({ capA: 5, window: { from: 1, to: 9 } });
    expect(h.disk()).toMatch(/window:\n\s+from: 7\n\s+to: 9/u);
  });

  test('a secret reference that only the broken text names is not put into effect, and it is what waits', async () => {
    const h = harness();
    await h.over(`capB: oops\ntoken: ${REFERENCE}\n`);
    expect((await h.port.writeAsCaller(capsDef, undefined, { patch: { capB: 1 } })).kind).toBe('written');
    expect(h.caps()?.token).toBeUndefined();
    expect(h.files.secretReferences('caps')).toEqual(new Set());
    expect(h.files.held()).toHaveLength(1);
  });

  test('a repaired text that loosens nothing is in effect, as any edit that tightens', async () => {
    const h = harness();
    await h.over('capA: 2\ncapB: oops\n');
    await h.port.write(capsDef, undefined, { patch: { capB: 1 } });
    expect(h.caps()).toMatchObject({ capA: 2, capB: 1 });
    expect(h.files.held()).toEqual([]);
  });

  test('a daemon started again reads the same: the patch in effect, the other line waiting', async () => {
    const h = harness();
    await h.over(BROKEN);
    await h.port.write(capsDef, undefined, { patch: { capB: 1 } });
    const again = h.make();
    await again.reload();
    expect(again.port('caps').file(capsDef)).toMatchObject({ capA: 5, capB: 1 });
    expect(again.held()).toHaveLength(1);
  });

  test('a file that changed since it was read is a conflict, and nothing is written', async () => {
    const h = harness();
    await h.over(BROKEN);
    const outcome = await h.port.write(capsDef, undefined, { patch: { capB: 1 } }, { ifMatch: 'absent' });
    expect(outcome.kind).toBe('conflict');
    expect(h.disk()).toBe(BROKEN);
  });
});

describe('a patch that does not repair the file', () => {
  const STILL = 'capA: 50\ncapB: 5\nnope: 1\n';

  test('a tightening is in effect at once; the broken text carries it, so repairing it later does not undo it', async () => {
    const h = harness();
    await h.over(STILL);
    const outcome = await h.port.write(capsDef, undefined, { patch: { capB: 1 } });
    expect(outcome.kind).toBe('written');
    if (outcome.kind === 'written') expect(outcome.etag).toBe(await h.port.etag(capsDef));
    expect(h.caps()).toMatchObject({ capA: 5, capB: 1 });
    expect(h.disk()).toEndWith('capA: 50\ncapB: 1\nnope: 1\n');
    expect(h.port.fileState(capsDef).state).toBe('invalid');
    h.fs.seed(PATH, String(h.disk()).replace('nope: 1\n', ''));
    await h.files.reload();
    expect(h.caps()).toMatchObject({ capA: 5, capB: 1 });
    expect(h.files.held()[0]?.sentences).toEqual(['raises capA from 5 to 50']);
  });

  for (const [label, text] of [
    ['not YAML at all', 'capA: [\ncapB: 50\n'],
    ['a list, not a mapping', '- capA\n'],
  ] as const) {
    test(`${label}: a tightening is in effect at once and the text is left byte for byte`, async () => {
      const h = harness();
      await h.over(text);
      const outcome = await h.port.write(capsDef, undefined, { patch: { capB: 1 } });
      expect(outcome.kind).toBe('written');
      if (outcome.kind === 'written') expect(outcome.etag).toBe(await h.port.etag(capsDef));
      expect(h.caps()).toMatchObject({ capA: 5, capB: 1 });
      expect(h.disk()).toBe(text);
    });

    test(`${label}: a loosening nobody allows is refused, never called written`, async () => {
      const h = harness(false);
      await h.over(text);
      expect((await h.port.write(capsDef, undefined, { patch: { capB: 9 } })).kind).toBe('refused');
      expect(h.caps()).toMatchObject({ capA: 5, capB: 5 });
      expect(h.disk()).toBe(text);
    });
  }

  test('a loosening nobody allows cannot wait in a broken text: refused with the file’s own problem, nothing written', async () => {
    const h = harness(false);
    await h.over(STILL);
    const outcome = await h.port.write(capsDef, undefined, { patch: { capB: 9 } });
    expect(outcome).toMatchObject({ kind: 'refused', reason: 'schema' });
    if (outcome.kind === 'refused') expect(outcome.issues[0]?.message).toContain('nope');
    expect(h.disk()).toBe(STILL);
    expect(h.caps()).toMatchObject({ capA: 5, capB: 5 });
  });

  test('a patch that is itself wrong is refused, and nothing is written', async () => {
    const h = harness();
    await h.over(BROKEN);
    expect(await h.port.write(capsDef, undefined, { patch: { capB: 'many' } })).toMatchObject({ kind: 'refused' });
    expect(h.disk()).toBe(BROKEN);
  });
});

describe('a new file that is broken before it was ever in effect', () => {
  const broken = async (text: string, verdict = true) => {
    const h = harness(verdict);
    await h.files.reload();
    h.fs.seed(ITEM, text);
    await h.files.reload();
    expect(h.port.fileState(itemsDef, 'a')).toMatchObject({ state: 'invalid', inEffect: false });
    return h;
  };

  test('a repair of it that loosens is held, even from a caller who may loosen, and nobody is asked', async () => {
    const h = await broken('command: run\nwide: true\nmode: 5\n');
    const outcome = await h.port.write(itemsDef, 'a', { patch: { mode: 'x' } });
    expect(outcome).toMatchObject({ kind: 'held', sentences: ['makes the item wide'] });
    expect(h.asked).toEqual([]);
    expect(h.port.collection(itemsDef).size).toBe(0);
  });

  test('a repair of it that loosens nothing is in effect', async () => {
    const h = await broken('command: run\nmode: 5\n');
    expect((await h.port.write(itemsDef, 'a', { patch: { mode: 'x' } })).kind).toBe('written');
    expect(h.port.collection(itemsDef).get('a')).toMatchObject({ command: 'run', mode: 'x' });
  });

  test('a patch that repairs nothing is refused', async () => {
    const h = await broken('command: run\nnope: 1\n');
    expect((await h.port.write(itemsDef, 'a', { patch: { mode: 'x' } })).kind).toBe('refused');
  });
});

describe('a YAML alias ties two keys together, and a patch of one never changes the other', () => {
  test('in a file in effect: only the key the patch names moves', async () => {
    const h = harness();
    h.fs.seed(PATH, 'capA: &a 5\ncapB: *a\n');
    await h.files.reload();
    expect(h.caps()).toMatchObject({ capA: 5, capB: 5 });
    expect(await h.port.write(capsDef, undefined, { patch: { capA: 9 } })).toMatchObject({
      kind: 'written',
      loosened: ['raises capA from 5 to 9'],
    });
    expect(h.caps()).toMatchObject({ capA: 9, capB: 5 });
  });

  test('in a broken text whose anchor the patch replaces: the tightening is in effect, and nothing throws', async () => {
    const h = harness();
    await h.over('capA: 50\ncapB: &g [1]\nwindow: *g\n');
    expect((await h.port.write(capsDef, undefined, { patch: { capB: 1 } })).kind).toBe('written');
    expect(h.caps()).toMatchObject({ capA: 5, capB: 1 });
  });
});

describe('a file the YAML editor cannot write', () => {
  const deep = (inner: string) => `${'['.repeat(200)}${inner}${']'.repeat(200)}`;
  const text = `capA: 50\ncapB: &x ${deep('1')}\nwindow: &y ${deep('*x')}\nnope: *y\n`;

  test('is left as it is, and a tightening is still in effect at once', async () => {
    const h = harness();
    await h.over(text);
    expect((await h.port.write(capsDef, undefined, { patch: { capB: 1, window: undefined } })).kind).toBe('written');
    expect(h.caps()).toMatchObject({ capA: 5, capB: 1 });
    expect(h.disk()).toBe(text);
  });
});

describe('a set over a file that does not check', () => {
  test('what still loosens may be the broken text’s own line: the set is refused, nobody is asked, nothing is written', async () => {
    const h = harness();
    await h.over(BROKEN);
    const outcome = await h.port.writeAll([
      { def: capsDef, edit: { patch: { capB: 1 } } },
      { def: itemsDef, name: 'a', edit: 'command: run\n' },
    ]);
    expect(outcome).toMatchObject({ kind: 'refused', reason: 'already_held', document: { path: 'caps.yaml' } });
    expect(h.asked).toEqual([]);
    expect(h.disk()).toBe(BROKEN);
    expect(h.disk(ITEM)).toBeUndefined();
  });

  test('a new secret reference counts, even from the host’s own writer', async () => {
    const h = harness();
    await h.over(`capB: oops\ntoken: ${REFERENCE}\n`);
    const outcome = await h.files.writeAll('caps', [{ def: capsDef, edit: { patch: { capB: 1 } } }], {
      confirmedLoosening: true,
    });
    expect(outcome.kind).toBe('refused');
  });

  test('a patch in a set over a text that is not YAML is refused: it would replace everything the file says', async () => {
    const h = harness();
    const text = 'capA: 5\nwindow: "my long text\n';
    await h.over(text);
    const outcome = await h.port.writeAll([{ def: capsDef, edit: { patch: { capA: 1 } } }]);
    expect(outcome).toMatchObject({ kind: 'refused', reason: 'yaml' });
    expect(h.disk()).toBe(text);
  });

  test('a set that loosens nothing repairs the file', async () => {
    const h = harness();
    await h.over(BROKEN);
    expect((await h.port.writeAll([{ def: capsDef, edit: 'capA: 5\ncapB: 1\n' }])).kind).toBe('written');
    expect(h.caps()).toMatchObject({ capA: 5, capB: 1 });
  });
});

describe('a held REMOVAL has an etag of its own', () => {
  const removed = async (h: ReturnType<typeof harness>, text: string) => {
    h.fs.seed(PATH, text);
    await h.files.reload();
    await h.fs.remove(PATH);
    await h.files.reload();
    const [held] = h.files.held();
    expect(held?.removal).toBe(true);
    return held as NonNullable<typeof held>;
  };

  test('a yes to one removal never confirms or discards a later one that ends more', async () => {
    const h = harness();
    const shown = await removed(h, 'capA: 5\n');
    expect(shown.sentences).toHaveLength(1);
    const later = await removed(h, 'capA: 5\ncapB: 5\n');
    expect(later.sentences).toHaveLength(2);
    expect(later.etag).not.toBe(shown.etag);
    expect(await h.files.confirm(shown.id)).toBe(false);
    expect(await h.files.discard(shown.id)).toBe(false);
    expect(h.caps()).toMatchObject({ capA: 5, capB: 5 });
    expect(await h.files.confirm(later.id)).toBe(true);
    expect(h.caps()).toBeUndefined();
  });

  test('it is the same after a restart, and it is not the disk etag, which stays `absent` for `ifMatch`', async () => {
    const h = harness();
    const held = await removed(h, 'capA: 5\n');
    const again = h.make();
    await again.reload();
    expect(again.held()[0]?.etag).toBe(held.etag);
    expect(held.etag).toStartWith('absent:');
    expect(await h.port.etag(capsDef)).toBe('absent');
    expect((await h.port.write(capsDef, undefined, 'capA: 4\n', { ifMatch: 'absent' })).kind).toBe('written');
  });

  test('a removal that ends more than the one before it is told to a screen that watches, though the file is absent both times', async () => {
    const h = harness();
    await removed(h, 'capA: 5\n');
    const told: string[] = [];
    h.port.watchState(capsDef, change => told.push(`${change.state} ${change.etag}`));
    await h.port.write(capsDef, undefined, { patch: { capB: 5 } });
    expect(h.files.held()[0]?.sentences).toHaveLength(2);
    expect(told).toEqual(['held absent']);
  });
});
