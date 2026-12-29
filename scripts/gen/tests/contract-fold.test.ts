/**
 * What an effective contract hash folds in (§9.6), through the real generator: a changed package closes itself, those that use it and those whose
 * contract files read its shapes, and nobody further away. A core piece is closed by a core piece only, because it closes the whole app.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { effectiveHashes, loadToJsonSchema, toStableJson } from '../lib/hashes.ts';
import { buildModel } from '../registries.ts';
import { type Fixture, type FixturePackage, fixture, ZOD } from './fixture.ts';

const made: Fixture[] = [];
afterAll(() => {
  for (const f of made) f.dispose();
});

const kernel: FixturePackage = { id: 'kernel', core: true, halves: false };
const Z = `import { z } from '${ZOD}';\n`;
const contractOf = (id: string): string => `../../${id}/contract/index.ts`;

/** `reader` hands out a function that reads with Card's schema; `pages` only draws a card on its own page; both are used by somebody. */
const world = (field: string): FixturePackage[] => [
  kernel,
  { id: 'card', contract: `${Z}export const Card = z.strictObject({ ${field}: z.string() });\n` },
  {
    id: 'reader',
    contract: `export { readCard } from './read.ts';\n`,
    files: {
      'contract/read.ts': `import { Card } from '${contractOf('card')}';\nexport const readCard = (body: unknown) => Card.parse(body);\n`,
    },
  },
  {
    id: 'pages',
    contract: `${Z}export const Page = z.strictObject({ page: z.string() });\n`,
    files: { 'app/draws.ts': `import { Card } from '${contractOf('card')}';\nexport const draws = Card;\n` },
  },
  {
    id: 'usesreader',
    files: {
      'app/uses.ts': `import { readCard } from '${contractOf('reader')}';\nexport const uses = readCard;\n`,
    },
  },
  {
    id: 'usespages',
    files: { 'app/uses.ts': `import { Page } from '${contractOf('pages')}';\nexport const uses = Page;\n` },
  },
];

const hashesOf = async (packages: readonly FixturePackage[]) => {
  const f = fixture(packages, { pending: packages.map(p => p.id) });
  made.push(f);
  return (await buildModel(f.root, false)).hashes;
};

describe('what a changed contract closes', () => {
  test('itself, who uses it, and who uses a contract whose function reads its shape; not who uses a package that only draws it', async () => {
    const [before, after] = [await hashesOf(world('title')), await hashesOf(world('name'))];
    const moved = [...before.keys()].filter(id => before.get(id)?.effective !== after.get(id)?.effective).sort();
    expect(moved).toEqual(['card', 'pages', 'reader', 'usesreader']);
    // The reader's OWN surface did not move: a function says nothing of what it reads with, so the import has to.
    expect(after.get('reader')?.canonical).toBe(before.get('reader')?.canonical as string);
  });

  test('a core piece is not closed by a plugin that hangs on its hook, and closes every core piece and plugin that uses it', () => {
    const consumed = new Map([
      ['vault', new Set(['kernel', 'terminals'])],
      ['asks', new Set(['vault'])],
      ['terminals', new Set(['vault'])],
      ['notes', new Set(['terminals'])],
    ]);
    const ids = ['kernel', 'vault', 'asks', 'terminals', 'notes'];
    const hashes = (moved: string) =>
      effectiveHashes(new Map(ids.map(id => [id, id === moved ? 'moved' : id])), consumed, new Map());
    const movedBy = (moved: string): string[] => {
      const [before, after] = [hashes(''), hashes(moved)];
      return ids.filter(id => before.get(id)?.effective !== after.get(id)?.effective);
    };
    expect(movedBy('terminals')).toEqual(['terminals', 'notes']);
    expect(movedBy('vault')).toEqual(['vault', 'asks', 'terminals']);
    expect(movedBy('kernel')).toEqual(['kernel', 'vault']);
  });

  test('two contracts that read each other still have a hash, and move together', () => {
    const read = new Map([
      ['a', new Set(['b'])],
      ['b', new Set(['a'])],
    ]);
    const hash = (a: string) => effectiveHashes(new Map(Object.entries({ a, b: 'b' })), new Map(), read);
    expect(hash('a').get('b')?.effective).not.toBe(hash('moved').get('b')?.effective as string);
    expect(hash('a').get('a')?.effective).not.toBe(hash('a').get('b')?.effective as string);
  });
});

describe('nothing is left out of a hash for being deep', () => {
  test('a field that changed at the twentieth level of a schema is written out', async () => {
    const toJsonSchema = await loadToJsonSchema();
    const { z } = (await import(ZOD)) as { z: typeof import('zod').z };
    const deep = (leaf: string): unknown => {
      let schema: import('zod').ZodType = z.strictObject({ [leaf]: z.string() });
      for (let level = 0; level < 20; level += 1) schema = z.strictObject({ inside: schema });
      return { route: { response: schema } };
    };
    const [title, name] = [toStableJson(deep('title'), toJsonSchema), toStableJson(deep('name'), toJsonSchema)];
    expect(JSON.stringify(title)).toContain('"title"');
    expect(JSON.stringify(title)).not.toBe(JSON.stringify(name));
  });

  test('a schema that turns in a circle is written once, and a declaration that does fails', async () => {
    const toJsonSchema = await loadToJsonSchema();
    const { z } = (await import(ZOD)) as { z: typeof import('zod').z };
    const tree: import('zod').ZodType = z.strictObject({ name: z.string(), below: z.lazy(() => z.array(tree)) });
    expect(JSON.stringify(toStableJson(tree, toJsonSchema))).toContain('$ref');
    const circle: Record<string, unknown> = {};
    circle.again = circle;
    expect(() => toStableJson(circle, toJsonSchema)).toThrow('levels deep');
  });

  test('a schema that cannot be written fails too: left out without a word, no change to it would ever show', async () => {
    const { z } = (await import(ZOD)) as { z: typeof import('zod').z };
    const refuses = (): never => {
      throw new Error('this schema cannot be written');
    };
    expect(() => toStableJson({ body: z.string() }, refuses)).toThrow('cannot be written');
  });
});
