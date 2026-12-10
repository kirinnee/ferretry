import { describe, expect, test } from 'bun:test';
import { defsOf, impureIn, type UpgradeWorld, upgradeFindings } from './upgrade-fixture.ts';

const ROOT = '/repo';
const PKG = 'packages/plugins/demo';
const FILE = `${ROOT}/${PKG}/contract/state.ts`;

const DEF = (extra: string, format = 2, store = 'json'): string =>
  `import { run } from './doc.upgrade.ts';\nexport const Doc = defineState({ name: 'doc', path: 'doc.json', store: '${store}', format: ${format}${extra} });\n`;

function world(over: {
  files?: Record<string, string>;
  base?: Record<string, string>;
  changed?: string[];
}): UpgradeWorld {
  const files = new Map(Object.entries(over.files ?? {}));
  return {
    root: ROOT,
    sources: [...files.keys()]
      .filter(path => path.endsWith('.ts') && !path.includes('/tests/'))
      .map(file => ({ file, pkg: PKG })),
    read: path => files.get(path),
    list: folder => [...files.keys()].filter(path => path.startsWith(`${folder}/`)),
    ...(over.base === undefined
      ? {}
      : { base: relative => over.base?.[relative], changed: over.changed ?? Object.keys(over.base) }),
  };
}

const FIXTURE = `${ROOT}/${PKG}/tests/fixtures/upgrade/doc.v1.json`;
const TEST = `${ROOT}/${PKG}/tests/unit/upgrade.test.ts`;
const STEP = `${ROOT}/${PKG}/contract/doc.upgrade.ts`;
const GOOD_STEP = `import { z } from 'zod';\nexport const run = (old: unknown) => ({ ...(old as object), ok: z.boolean().parse(true) });\n`;
const message = (found: readonly { message: string }[]): string[] => found.map(item => item.message);

describe('upgrade-fixture reads defineState from the source', () => {
  test('a def with a step: its name, format, store, and the module its run comes from', () => {
    expect(defsOf('x.ts', DEF(', upgrade: { from: 1, run }'))).toEqual([
      {
        line: 2,
        name: 'doc',
        path: 'doc.json',
        store: 'json',
        format: 2,
        upgrade: 'step',
        runFrom: './doc.upgrade.ts',
      },
    ]);
    expect(defsOf('x.ts', DEF(", upgrade: { none: 'dropped' }"))[0]?.upgrade).toBe('none');
    expect(defsOf('x.ts', DEF(''))[0]?.upgrade).toBe('absent');
  });
});

describe('upgrade-fixture: a step needs real old bytes and a test that opens them', () => {
  const good = {
    [FILE]: DEF(', upgrade: { from: 1, run }'),
    [STEP]: GOOD_STEP,
    [FIXTURE]: '{"format":1,"count":1}',
    [TEST]: "const fixture = 'doc.v1.json'; // opened through the real opener",
  };

  test('a step with its fixture, its test and a pure step file is clean', () => {
    expect(upgradeFindings(world({ files: good }))).toEqual([]);
  });

  test('no fixture, a fixture that is not format N-1, and no test naming it are each a finding', () => {
    const noFixture = { ...good, [FIXTURE]: '' };
    expect(message(upgradeFindings(world({ files: noFixture })))[0]).toContain('no fixture');
    const wrong = { ...good, [FIXTURE]: '{"format":2,"count":1}' };
    expect(message(upgradeFindings(world({ files: wrong })))[0]).toContain('does not start at "format": 1');
    const noTest = { ...good, [TEST]: 'nothing here' };
    expect(message(upgradeFindings(world({ files: noTest })))[0]).toContain(
      'no test in packages/plugins/demo names the fixture',
    );
  });

  test('a jsonl fixture is judged by its first line', () => {
    const files = {
      [FILE]: DEF(', upgrade: { from: 1, run }', 2, 'jsonl'),
      [STEP]: GOOD_STEP,
      [`${ROOT}/${PKG}/tests/fixtures/upgrade/doc.v1.jsonl`]: '\n{"format":1,"a":1}\n{"format":1,"a":2}\n',
      [TEST]: "'doc.v1.jsonl'",
    };
    expect(upgradeFindings(world({ files }))).toEqual([]);
  });

  test('a step written inline, or imported from a file not named *.upgrade.ts, is a finding', () => {
    const inline = {
      ...good,
      [FILE]: `export const Doc = defineState({ name: 'doc', path: 'doc.json', store: 'json', format: 2, upgrade: { from: 1, run: old => old } });\n`,
    };
    expect(message(upgradeFindings(world({ files: inline })))[0]).toContain('imported from its own <name>.upgrade.ts');
    const elsewhere = {
      ...good,
      [FILE]: DEF(', upgrade: { from: 1, run }').replace('./doc.upgrade.ts', './helpers.ts'),
    };
    expect(message(upgradeFindings(world({ files: elsewhere })))[0]).toContain('imported from its own');
  });
});

describe('upgrade-fixture: a step file stays pure', () => {
  const found = (source: string) => message(impureIn('doc.upgrade.ts', source, 'doc.upgrade.ts'));

  test('it may import @ferretry/std and zod and nothing else', () => {
    expect(
      found(`import { z } from 'zod';\nimport { ok } from '@ferretry/std';\nimport { x } from '@ferretry/std/yaml';`),
    ).toEqual([]);
    expect(found(`import { readFileSync } from 'node:fs';`)[0]).toContain('may import only @ferretry/std and zod');
    expect(found(`import { x } from './sibling.ts';`)[0]).toContain('./sibling.ts');
    expect(found(`export * from '../other.ts';`)[0]).toContain('../other.ts');
  });

  test('it names no clock, IO, process or randomness; a field with that name is fine', () => {
    expect(found(`export const run = () => Date.now();`)[0]).toContain('names Date');
    expect(found(`export const run = () => Math.random();`)[0]).toContain('Math.random');
    expect(found(`export const run = () => fetch('x');`)[0]).toContain('names fetch');
    expect(
      found(`export const run = (o: { process: number; Date: number }) => ({ process: o.process, Date: o.Date });`),
    ).toEqual([]);
  });
});

describe('upgrade-fixture: a format bump against the base needs a step', () => {
  const was = DEF('', 1);
  const base = { 'packages/plugins/demo/contract/state.ts': was };

  test('a bump with no upgrade is a finding naming the def and the way out', () => {
    const found = upgradeFindings(world({ files: { [FILE]: DEF('') }, base }));
    expect(message(found)).toEqual([expect.stringContaining('format 1 → 2 with no upgrade')]);
  });

  test('a bump with `upgrade: { none }`, a cache, a secret, or no bump at all is clean', () => {
    const files = (text: string) => ({ [FILE]: text });
    const noFixtureOk = upgradeFindings(
      world({ files: files(DEF(", upgrade: { none: 'dropped on purpose' }")), base }),
    );
    expect(noFixtureOk).toEqual([]);
    expect(upgradeFindings(world({ files: files(DEF('', 2, 'sqlite-cache')), base }))).toEqual([]);
    expect(upgradeFindings(world({ files: files(DEF('', 2, 'secret')), base }))).toEqual([]);
    expect(upgradeFindings(world({ files: files(DEF('', 1)), base }))).toEqual([]);
  });

  test('without a readable base nothing is compared (an unreadable base proves nothing)', () => {
    expect(upgradeFindings(world({ files: { [FILE]: DEF('') } }))).toEqual([]);
  });
});

describe('upgrade-fixture cannot be walked around with a local name (CORE-76 review N1)', () => {
  test('a `run` that is a local identifier is written in place, like an inline function', () => {
    const source = `const run = (old: unknown) => old;\nexport const Doc = defineState({ name: 'doc', path: 'doc.json', store: 'json', format: 2, upgrade: { from: 1, run } });\n`;
    expect(defsOf('x.ts', source)[0]?.runFrom).toBe('inline');
    const found = upgradeFindings(world({ files: { [FILE]: source } }));
    expect(message(found).some(text => text.includes('must be imported from its own <name>.upgrade.ts'))).toBe(true);
  });

  test('a def whose name and format are constants is read, so a format bump with no step is still found', () => {
    const source = (format: number): string =>
      `const NAME = 'doc';\nconst FORMAT = ${format};\nexport const Doc = defineState({ name: NAME, path: 'doc.json', store: 'json', format: FORMAT });\n`;
    expect(defsOf('x.ts', source(2))[0]).toMatchObject({ name: 'doc', format: 2, upgrade: 'absent' });
    const found = upgradeFindings(
      world({ files: { [FILE]: source(2) }, base: { [`${PKG}/contract/state.ts`]: source(1) } }),
    );
    expect(message(found).some(text => text.includes('format 1 → 2 with no upgrade'))).toBe(true);
  });
});

describe('upgrade-fixture: a live sqlite `add` step pins its plugin schema list (CORE-76b)', () => {
  const SQL_FILE = `${ROOT}/${PKG}/daemon/store.ts`;
  const SQL_DEF = `export const Db = defineState({ name: 'db', path: 'db.sqlite', store: 'sqlite', format: 2, upgrade: { from: 1, add: ['ALTER TABLE t ADD COLUMN c TEXT'] } });\n`;
  const SQL_FIXTURE = `${ROOT}/${PKG}/tests/fixtures/upgrade/db.v1.sqlite`;
  const SQL_TEST = `${ROOT}/${PKG}/tests/unit/db-upgrade.test.ts`;
  const files = (test: string) => ({ [SQL_FILE]: SQL_DEF, [SQL_FIXTURE]: 'SQLite format 3', [SQL_TEST]: test });

  test('a def with an `add` step is read as one', () => {
    expect(defsOf('x.ts', SQL_DEF)[0]).toMatchObject({ name: 'db', store: 'sqlite', upgrade: 'step', add: true });
    expect(defsOf('x.ts', DEF(', upgrade: { from: 1, run }'))[0]?.add).toBeUndefined();
  });

  test('no pinPluginSchema call in the package is a finding that says where a new CREATE goes', () => {
    const found = message(upgradeFindings(world({ files: files("const f = 'db.v1.sqlite';") })));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('pinPluginSchema');
    expect(found[0]).toContain('append new CREATEs to the end of add');
  });

  test('a test that pins the list and opens the fixture is clean', () => {
    const test = "const f = 'db.v1.sqlite'; pinPluginSchema({ name: 'db', plugin: SCHEMA, pin });";
    expect(upgradeFindings(world({ files: files(test) }))).toEqual([]);
  });
});
