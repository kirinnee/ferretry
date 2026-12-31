import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import cli, { CHECK_HOW } from '../../cli/index.ts';
import { CHECK_LIMITS, checkText, crossingsOf } from '../../cli/lib/check.ts';
import { readContextsFile } from '../../daemon/lib/contexts-file.ts';
import { SHOP } from '../support/shop.ts';

const { contexts } = readContextsFile(SHOP);
const said = (file: string, ...lines: string[]) =>
  crossingsOf(contexts, file, lines.join('\n')).map(each => `${each.line} ${each.from}>${each.into} ${each.target}`);

describe('which imports cross', () => {
  test('a use nobody named, and one past the named door, each with its line', () => {
    expect(
      crossingsOf(
        contexts,
        './services/orders/order.ts',
        "import { free } from '../stock/api.ts';\nimport { book } from '../payments/till.ts';\nimport { rows } from '../stock/rows.ts';\n",
      ),
    ).toEqual([
      {
        file: 'services/orders/order.ts',
        line: 2,
        from: 'Orders',
        into: 'Payments',
        target: 'services/payments/till.ts',
      },
      {
        file: 'services/orders/order.ts',
        line: 3,
        from: 'Orders',
        into: 'Stock',
        target: 'services/stock/rows.ts',
        door: 'services/stock/api',
      },
    ]);
  });

  test.each<{ readonly what: string; readonly lines: readonly string[] }>([
    {
      what: 'its door, with or without its end, and what stands under it',
      lines: ["from '../stock/api'", "from '../stock/api/index.ts'", "from '../stock/api/free.ts'"],
    },
    {
      what: 'its own folder, also from its second one',
      lines: ["from './line.ts'", "from '../../web/checkout/page.ts'"],
    },
    {
      what: 'a folder of no context, a package, and a path out of the project',
      lines: ["from '../../shared/money.ts'", "from 'stock'", "from 'lodash/fp'", "from '../../../../x.ts'"],
    },
    {
      what: 'a line that takes nothing in',
      lines: ["const path = '../payments/till.ts';", '// see ../payments/till.ts'],
    },
    {
      what: 'a comment',
      lines: [
        '// import x from "../payments/till.ts";',
        ' * import x from "../payments/till.ts";',
        '# from services.payments.till import book',
      ],
    },
  ])('$what is no crossing', ({ lines }) => {
    expect(
      said('services/orders/order.ts', ...lines.map(line => (line.startsWith('from') ? `import x ${line};` : line))),
    ).toEqual([]);
  });

  test('a word in quotes that is no import, and a package named like a folder, are no crossing', () => {
    const own = readContextsFile(
      'contexts:\n  Orders:\n    desc: The orders.\n    folders: [orders]\n  Events:\n    desc: What happened.\n    folders: [events]\n',
    ).contexts;
    const taken = (line: string) => crossingsOf(own, 'orders/order.ts', line).map(each => each.into);
    for (const line of [
      "export const ORDERS_URL = '/events';",
      "export const DIR = 'events/data';",
      "import { EventEmitter } from 'events';",
      "import data from './data.json' with { type: 'events/json' };",
      "require('events');",
    ])
      expect(taken(line)).toEqual([]);
    for (const line of [
      "import x from 'events/api';",
      "export { x } from '../events/api.ts';",
      "require('../events');",
    ])
      expect(taken(line)).toEqual(['Events']);
  });

  test('a file of no context is not held against anybody, nor is a use whose door is a sentence', () => {
    expect(said('tests/shop.test.ts', "import { book } from '../services/payments/till.ts';")).toEqual([]);
    expect(said('services/payments/till.ts', "import { order } from '../orders/order.ts';")).toEqual([]);
  });

  test.each([
    "export * from '../payments/till.ts';",
    "const { book } = require('../payments/till.ts');",
    "const till = await import('../payments/till.ts');",
    "} from '../payments/till.ts';",
    "import '../payments/till.ts';",
    'import "example.com/shop/services/payments"',
    'from services.payments.till import book',
    'use crate::services::payments::till;',
    '#include "../payments/till.h"',
  ])('it is read in the form of its language: %s', line => {
    expect(said('services/orders/order.ts', line).map(each => each.slice(0, 18))).toEqual(['1 Orders>Payments ']);
  });

  test('the longest folder counts, and a very long line is passed over', () => {
    const nested = readContextsFile(
      'contexts:\n  Web:\n    desc: The pages.\n    folders: [web]\n  Till:\n    desc: The till.\n    folders: [web/till]\n',
    ).contexts;
    expect(crossingsOf(nested, 'web/till/a.ts', "import '../page.ts';").map(each => [each.from, each.into])).toEqual([
      ['Till', 'Web'],
    ]);
    expect(crossingsOf(nested, 'web/till/a.ts', `import '../page.ts';${' '.repeat(2_000)}`)).toEqual([]);
  });

  test('no more than a screen is told, and that it stops nothing', () => {
    const one = { file: 'a.ts', line: 1, from: 'Orders', into: 'Stock', target: 'b.ts' };
    const text = checkText({ crossings: Array.from({ length: CHECK_LIMITS.told + 2 }, () => one), read: 1, notes: [] });
    expect(text).toContain('a.ts:1 Orders takes from Stock (b.ts): Orders does not name Stock under "uses"');
    expect(text).toContain('… and 2 more\n42 of the imports in the 1 file read cross a border');
    expect(checkText({ crossings: [one], read: 2, notes: ['x'] })).toContain(
      '1 of the imports in the 2 files read crosses',
    );
  });
});

describe('fy ddd check', () => {
  const FILES: Record<string, string> = {
    'services/orders/order.ts': "import { rows } from '../stock/rows.ts';\n",
    'services/stock/api.ts': '',
    'README.md': "import x from 'services/stock/rows'",
  };
  const rig = (answer: unknown, piped = '') => {
    const out: string[] = [];
    const err: string[] = [];
    const opened: string[] = [];
    const half = cli.build?.({
      client: { call: async () => answer } as unknown as PluginClient,
      io: { out: (text: string) => out.push(text), err: (text: string) => err.push(text) },
      readText: async (path: string) => {
        if (path === '-') return piped;
        opened.push(path);
        const text = FILES[path];
        if (text === undefined) throw new Error('no such file');
        return text;
      },
    } as never);
    const run = async (args: string[], options: Record<string, unknown> = {}) =>
      await half?.verbs['ddd check']({ args, options } as never);
    return { run, out, err, opened };
  };
  const shop = { file: 'CONTEXTS.yaml', contexts, notes: [] };

  test('a name git puts in quotes is the file it names', async () => {
    const t = rig(shop, '"services/orders/caf\\303\\251.ts"\n"services/orders/a\\"b.ts"\n');
    await t.run(['-']);
    expect(t.opened).toEqual(['services/orders/café.ts', 'services/orders/a"b.ts']);
  });

  test('reads the files a pipe names, opens only sources of a context, and stops nothing', async () => {
    const t = rig(shop, 'README.md\nservices/orders/order.ts\nservices/stock/api.ts\nservices/stock/gone.ts\n\n');
    expect(await t.run(['-'])).toBe(0);
    expect(t.opened).toEqual(['services/orders/order.ts', 'services/stock/api.ts', 'services/stock/gone.ts']);
    expect(t.out.join('')).toBe(
      "services/orders/order.ts:1 Orders takes from Stock (services/stock/rows.ts): past the door it names, services/stock/api\n1 of the imports in the 2 files read crosses a border that is not agreed. It stops nothing: go through the other part's door, name the use in the contexts file, or say why in your result.\nNot read (gone, or not to be opened): services/stock/gone.ts\n",
    );
  });

  test('named files, as JSON, and a clean answer that says what it is worth', async () => {
    const t = rig(shop);
    expect(await t.run(['services/orders/order.ts'], { json: true })).toBe(0);
    expect(JSON.parse(t.out[0] ?? '')).toMatchObject({ read: 1, crossings: [{ into: 'Stock' }], notes: [] });
    await t.run(['services/stock/api.ts']);
    expect(t.out[1]).toBe(
      'No import of the 1 file read crosses a border that is not agreed. Only import lines were read.\n',
    );
    await t.run(['README.md']);
    expect(t.out[2]).toContain(
      "None of the files named stands in a folder of CONTEXTS.yaml: run it from the project's folder.",
    );
  });

  test('no file named, and a project without contexts, are said in words', async () => {
    const t = rig({ contexts: [], notes: ['This project names no contexts.'] });
    expect(await t.run([])).toBe(1);
    expect(await t.run(['-'])).toBe(1);
    expect(t.err).toEqual([`${CHECK_HOW}\n`, 'This project names no contexts.\nSo there is no border to check.\n']);
    expect(t.opened).toEqual([]);
  });
});
