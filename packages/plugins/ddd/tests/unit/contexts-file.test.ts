import { describe, expect, test } from 'bun:test';
import { CONTEXT_LIMITS, ProjectContextSchema } from '../../contract/index.ts';
import { readContextsFile } from '../../daemon/lib/contexts-file.ts';
import { SHOP } from '../support/shop.ts';

const context = (name: string, rest = '') => `  ${name}:\n    desc: The part ${name}.\n${rest}`;
const names = (text: string) => readContextsFile(text).contexts.map(each => each.name);

describe('reading the contexts of a project', () => {
  test('gives each its sentence, its folders and what it may use, named as the file names it', () => {
    const read = readContextsFile(SHOP);
    expect(read.notes).toEqual([]);
    expect(read.contexts).toEqual([
      {
        name: 'Orders',
        desc: 'What a customer asked for, from the basket to the delivery day.',
        folders: ['services/orders', 'web/checkout'],
        uses: [{ context: 'Stock', for: 'the free amount of a thing', through: 'services/stock/api' }],
      },
      {
        name: 'Stock',
        desc: 'What lies in the warehouse and what of it is still free.',
        folders: ['services/stock'],
        uses: [],
      },
      {
        name: 'Payments',
        desc: 'Money in and money back, one booking for each.',
        folders: ['services/payments'],
        uses: [{ context: 'Orders', for: 'the sum to pay' }],
      },
    ]);
    for (const each of read.contexts) expect(ProjectContextSchema.safeParse(each).success).toBe(true);
  });

  test.each([
    ['broken YAML', 'contexts: [unclosed', 'cannot be read as YAML'],
    ['another shape', '- a\n- list\n', 'has no `contexts:` in it'],
    ['an empty file', '', 'has no `contexts:` in it'],
    ['a list of contexts', 'contexts: [Orders]\n', 'has no `contexts:` in it'],
    ['a file over the limit', `# ${'x'.repeat(CONTEXT_LIMITS.fileBytes)}\n`, 'is too large to read'],
    [
      'a file with a secret in it',
      `contexts:\n${context('Orders')}# token: ${'ghp_'}${'a1B2'.repeat(9)}\n`,
      'looks as if it holds a secret',
    ],
  ])('%s: no context and one plain line, never a throw', (_name, text, why) => {
    const read = readContextsFile(text);
    expect(read.contexts).toEqual([]);
    expect(read.notes).toEqual([`This project’s CONTEXTS.yaml ${why}, so no context is known here.`]);
  });

  test('a context without its sentence is left out and TOLD, or its folders would silently belong to nobody', () => {
    const read = readContextsFile(
      `contexts:\n${context('Orders')}  Stock:\n    folders: [services/stock]\n  Bare: text\n  Long:\n    desc: ${'x'.repeat(241)}\n`,
    );
    expect(read.contexts.map(each => each.name)).toEqual(['Orders']);
    expect(read.notes).toEqual(
      ['Stock', 'Bare', 'Long'].map(name => `${name} has no \`desc\` of one sentence, so it is left out.`),
    );
  });

  test('exactly the same folder in two contexts belongs to the first one in the file, and one line says so', () => {
    const read = readContextsFile(
      `contexts:\n${context('Orders', '    folders: [web, services/orders]\n')}${context('Stock', '    folders: [web/, web/stock]\n')}`,
    );
    expect(read.contexts.map(each => each.folders)).toEqual([['web', 'services/orders'], ['web/stock']]);
    expect(read.notes).toEqual(['web stands in Orders and in Stock, so it belongs to Orders.']);
  });

  test('a folder outside the project does not count, and the ones inside do', () => {
    const read = readContextsFile(
      `contexts:\n${context('Orders', '    folders: [/etc, ../other, ~/x, "a\\\\b", 7, ".", services/orders]\n')}${context('Stock', '    folders: services/stock\n')}`,
    );
    expect(read.contexts.map(each => each.folders)).toEqual([['services/orders'], []]);
    expect(read.notes).toHaveLength(2);
    expect(read.notes[0]).toContain('Not every folder of Orders counts');
  });

  test('a use of a context that is not there, or of itself, is left out and told; a bare or empty use holds', () => {
    const read = readContextsFile(
      `contexts:\n${context('Orders', '    uses: { Shipping: labels, orders: itself, Stock: null }\n')}${context('Stock', '    uses: [Orders]\n')}`,
    );
    expect(read.contexts.map(each => each.uses)).toEqual([[{ context: 'Stock' }], []]);
    expect(read.notes).toEqual([
      'Orders uses a context that is not in the file, so that use is left out.',
      'Orders uses a context that is not in the file, so that use is left out.',
      '`uses` of Stock names no context, so it is left out.',
    ]);
  });

  test('a name twice, in any case, counts once; a name too long is left out', () => {
    const read = readContextsFile(`contexts:\n${context('Orders')}${context('orders')}${context('n'.repeat(41))}`);
    expect(read.contexts.map(each => each.name)).toEqual(['Orders']);
    expect(read.notes).toEqual([
      'orders stands twice, so only the first one counts.',
      'A context’s name is empty or longer than 40 letters, so it is left out.',
    ]);
  });

  test('more contexts, uses and notes than are read are counted, not hidden', () => {
    const many = Array.from({ length: CONTEXT_LIMITS.contexts + 1 }, (_, n) => context(`Part${n}`)).join('');
    expect(names(`contexts:\n${many}`)).toHaveLength(CONTEXT_LIMITS.contexts);
    expect(readContextsFile(`contexts:\n${many}`).notes).toEqual(['Only the first 40 contexts are read.']);

    const uses = Array.from({ length: CONTEXT_LIMITS.uses + 1 }, (_, n) => `      Part${n}: x\n`).join('');
    const read = readContextsFile(
      `contexts:\n${context('Hub', `    uses:\n${uses}`)}${Array.from({ length: 21 }, (_, n) => context(`Part${n}`)).join('')}`,
    );
    expect(read.contexts[0]?.uses).toHaveLength(CONTEXT_LIMITS.uses);
    expect(read.notes).toEqual(['Only the first 20 uses of Hub are read.']);

    const bare = Array.from({ length: 8 }, (_, n) => `  Bare${n}: x\n`).join('');
    const notes = readContextsFile(`contexts:\n${bare}`).notes;
    expect(notes).toHaveLength(6);
    expect(notes.at(-1)).toBe('And 3 more like these.');
  });
});
