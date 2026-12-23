import { expect, test } from 'bun:test';
import {
  BROWSER_SECONDS,
  capSeconds,
  isBrowserFile,
  judge,
  missingRows,
  parseCap,
  secondsColumn,
  testsIn,
} from './browser-tests.ts';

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

test('a browser test file with no row in the seconds table is red and the sentence says how to get a row', () => {
  const rows = new Map([['a/has.test.ts', 12]]);
  expect(missingRows(['a/has.test.ts', 'b/new.visual.test.ts'], rows)).toEqual(['b/new.visual.test.ts']);
  expect(missingRows(['a/has.test.ts'], undefined)).toEqual(['a/has.test.ts']);
  const cap = parseCap('2026-12-23\t10\t90\t170\tcap');
  const v = judge(cap, { files: 10, tests: 90, seconds: 10, missing: ['b/new.visual.test.ts'] });
  expect(v.failures).toHaveLength(1);
  expect(v.failures[0]).toContain('1 browser test file(s) have no row in config/test-seconds.tsv');
  expect(v.failures[0]).toContain('b/new.visual.test.ts');
  expect(v.failures[0]).toContain('FY_REFRESH_MERGE=1 bun scripts/ci/test-seconds.ts refresh');
  expect(judge(cap, { files: 10, tests: 90, seconds: 10, missing: [] }).failures).toEqual([]);
});

// The raise that ends by itself: 438 until Wed Dec 30, 12:00 AM PST (08:00 UTC), then 413. The clock is injected, never the real one.
test('a cap with its own end holds the higher number until its instant, says how much is still to cut, and wants the lower one from the day', () => {
  const cap = parseCap('2026-12-23\t93\t291\t438/413@2026-12-30T08:00:00Z\tonce, owner order');
  expect(cap).toMatchObject({ seconds: 438, then: { seconds: 413, from: Date.parse('2026-12-30T08:00:00Z') } });
  const dayBefore = Date.parse('2026-12-30T07:59:59Z');
  const theDay = Date.parse('2026-12-30T08:00:00Z');
  expect(capSeconds(cap, dayBefore)).toBe(438);
  expect(capSeconds(cap, theDay)).toBe(413);
  const actual = { files: 93, tests: 291, seconds: 438 };
  const before = judge(cap, actual, dayBefore);
  expect(before.failures).toEqual([]);
  expect(before.warnings.join('\n')).toContain('browser 438, from Dec 30 413: 25 s still to cut');
  const after = judge(cap, actual, theDay);
  expect(after.failures[0]).toContain('over the 413 s cap');
  expect(judge(cap, { ...actual, seconds: 413 }, theDay).failures).toEqual([]);
  // a plain row never ends, and a bad schedule is refused with the row
  expect(capSeconds(parseCap('2026-12-23\t93\t291\t438\treason'), theDay + 1e12)).toBe(438);
  expect(() => parseCap('2026-12-23\t93\t291\t438/413@not-a-day\treason')).toThrow('the last row must be');
});

// `update` appends a plain row, and only the LAST row counts: it must carry a pending end over (daven, PR 4563), and let a passed one go.
test('update carries a pending end over to the new row and drops it once its instant has passed', () => {
  const cap = parseCap('2026-12-23\t93\t291\t447/413@2026-12-30T08:00:00Z\tonce, owner order');
  const before = Date.parse('2026-12-30T07:59:59Z');
  const theDay = Date.parse('2026-12-30T08:00:00Z');
  expect(secondsColumn(440, cap, before)).toBe('440/413@2026-12-30T08:00:00Z');
  expect(secondsColumn(440, cap, theDay)).toBe('440');
  expect(secondsColumn(440, undefined, before)).toBe('440');
  expect(secondsColumn(440, parseCap('2026-12-23\t93\t291\t447\treason'), before)).toBe('440');
  // the row it writes reads back with the same end, and the cap on Dec 31 is the lower number
  const next = parseCap(`2026-12-24\t92\t289\t${secondsColumn(440, cap, before)}\treason`);
  expect(capSeconds(next, Date.parse('2026-12-31T00:00:00Z'))).toBe(413);
  expect(capSeconds(next, before)).toBe(440);
});
