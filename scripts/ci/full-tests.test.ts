import { expect, test } from 'bun:test';
import { commandOf, needsRow, parseList, problems } from './full-tests.ts';

const listed = parseList('# c\nint\ta/tests/integration/x.test.ts\nunit\tb/tests/unit/y.test.ts\n');

test('the list parses rows and refuses a bad one', () => {
  expect(listed).toEqual([
    { tier: 'int', file: 'a/tests/integration/x.test.ts' },
    { tier: 'unit', file: 'b/tests/unit/y.test.ts' },
  ]);
  expect(() => parseList('slow\tfile')).toThrow('bad row');
});

test('a test that reads FY_TEST_FULL, or the blocking sample, needs a row', () => {
  expect(needsRow("const F = process.env.FY_TEST_FULL === '1';")).toBe(true);
  expect(needsRow("import { FULL_RUN } from '../../support/blocking-sample.ts';")).toBe(true);
  expect(needsRow('test("plain", () => {})')).toBe(false);
});

test('a whole-road file runs swept and alone with the time of its own tier, and is named with that tier when nothing lists it', () => {
  const file = 'd/tests/sit/road.sit.test.ts';
  expect(parseList(`sit\t${file}\n`)).toEqual([{ tier: 'sit', file }]);
  expect(commandOf({ tier: 'sit', file })).toEqual([
    './scripts/test/swept.sh',
    'bun',
    'test',
    `./${file}`,
    '--config=bunfig.sit.toml',
    '--timeout',
    '300000',
  ]);
  expect(commandOf({ tier: 'int', file: 'x.test.ts' })).toEqual([
    'bun',
    'test',
    './x.test.ts',
    '--config=bunfig.int.toml',
    '--timeout',
    '120000',
  ]);
  expect(commandOf({ tier: 'unit', file: 'y.test.ts' })).toEqual([
    'bun',
    'test',
    './y.test.ts',
    '--config=bunfig.unit.toml',
  ]);
  expect(problems([], new Map([[file, 'FY_TEST_FULL']]), () => true)[0]).toContain(`add "sit<TAB>${file}"`);
});

test('a full version nothing lists, a row for a missing file and a row whose file stopped reading the switch are all named', () => {
  const tests = new Map([
    ['a/tests/integration/x.test.ts', 'FY_TEST_FULL'],
    ['b/tests/unit/y.test.ts', 'no switch here'],
    ['c/tests/unit/new.test.ts', "process.env.FY_TEST_FULL === '1'"],
  ]);
  const found = problems(listed, tests, f => f !== 'gone.test.ts');
  expect(found).toHaveLength(2);
  expect(found[0]).toContain('b/tests/unit/y.test.ts no longer reads FY_TEST_FULL');
  expect(found[1]).toContain('add "unit<TAB>c/tests/unit/new.test.ts"');
  expect(
    problems(
      listed,
      new Map([
        ['a/tests/integration/x.test.ts', 'FY_TEST_FULL'],
        ['b/tests/unit/y.test.ts', 'FY_TEST_FULL'],
      ]),
      () => true,
    ),
  ).toEqual([]);
});
