import { expect, test } from 'bun:test';
import { BROWSER_SECONDS, isBrowserFile, judge, parseCap, testsIn } from './browser-tests.ts';

test('a file that imports playwright or the browser test kit is a browser file; a name or a folder is not what decides', () => {
  expect(isBrowserFile("import type { Browser } from 'playwright-core';")).toBe(true);
  expect(isBrowserFile("import { sharedChromium } from '../support/browser/index.ts';")).toBe(true);
  expect(isBrowserFile("import { sharedChromium } from '../../support/browser';")).toBe(true);
  expect(isBrowserFile("const { chromium } = await import('playwright-core');")).toBe(true);
  expect(isBrowserFile("const kit = require('../support/browser/index.ts');")).toBe(true);
  expect(isBrowserFile("import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';")).toBe(true);
  expect(isBrowserFile("import { x } from './browser-helpers.ts';")).toBe(false);
  expect(isBrowserFile("// import 'playwright-core' is not used here")).toBe(false);
});

test('tests are counted at their opening line, in every spelling', () => {
  const source = [
    "it('a', () => {",
    "  test.each([1, 2])('b', () => {",
    "  it.concurrent('c', () => {",
    "  // it('not a test')",
    '  const it = 1;',
    'test(`d`, () => {',
  ].join('\n');
  expect(testsIn(source)).toBe(4);
});

test('the cap is the last row and must carry a reason', () => {
  const rows = '# c\n2026-12-22\t402\t9019\t6000\tbaseline\n2026-12-23\t12\t90\t170\tthe 90 that stay\n';
  expect(parseCap(rows)).toEqual({ files: 12, tests: 90, seconds: 170, reason: 'the 90 that stay' });
  expect(() => parseCap('2026-12-22\t12\t90\t170\t\n')).toThrow('with a reason');
  expect(() => parseCap('# only a comment\n')).toThrow('no row');
});

test('going up fails and names both numbers; going down only warns; too many seconds fails', () => {
  const cap = { files: 10, tests: 90, seconds: 170, reason: 'r' };
  expect(judge(cap, { files: 11, tests: 90, seconds: 10 }).failures[0]).toContain(
    '11 files / 90 tests against a cap of 10 / 90',
  );
  expect(judge(cap, { files: 10, tests: 91, seconds: 10 }).failures).toHaveLength(1);
  const down = judge(cap, { files: 9, tests: 80, seconds: 10 });
  expect(down.failures).toEqual([]);
  expect(down.warnings[0]).toContain('lower the cap');
  expect(judge(cap, { files: 10, tests: 90, seconds: 171 }).failures[0]).toContain('over the 170 s cap');
  expect(judge(cap, { files: 10, tests: 90, seconds: 170 })).toEqual({ failures: [], warnings: [] });
  const high = judge({ ...cap, seconds: BROWSER_SECONDS + 50 }, { files: 10, tests: 90, seconds: 100 });
  expect(high.failures).toEqual([]);
  expect(high.warnings[0]).toContain('50 s over the 180 s target');
});
