import { expect, test } from 'bun:test';
import { mergeReports, parseCases } from './perf-junit';

const report = (file: string, failed: boolean): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="bun test">\n<testsuite name="${file}" tests="1">\n<testcase name="t" classname="s" time="0.5" file="${file}" line="1">${failed ? '<failure type="AssertionError" />' : ''}</testcase>\n</testsuite>\n</testsuites>\n`;

test("merge: every file's cases, one report, no duplicate declaration", () => {
  const merged = mergeReports([
    { status: 0, xml: report('a.test.ts', false), file: 'a.test.ts' },
    { status: 1, xml: report('b.test.ts', true), file: 'b.test.ts' },
  ]);
  expect(merged.match(/<\?xml/g)?.length).toBe(1);
  expect(parseCases(merged).map(c => [c.file, c.verdict])).toEqual([
    ['a.test.ts', 'pass'],
    ['b.test.ts', 'FAIL'],
  ]);
});

test('merge: a process that failed with no report gets one failed case, so it never passes by omission', () => {
  const cases = parseCases(mergeReports([{ status: 124, xml: undefined, file: 'crash.test.ts' }]));
  expect(cases).toHaveLength(1);
  expect(cases[0]).toMatchObject({ file: 'crash.test.ts', verdict: 'FAIL' });
  expect(cases[0]?.name).toContain('exited 124');
});

test('merge: a failed process whose report names no failed test (a leak the sweep found) is named too', () => {
  const cases = parseCases(mergeReports([{ status: 1, xml: report('leak.test.ts', false), file: 'leak.test.ts' }]));
  expect(cases.filter(c => c.verdict === 'FAIL').map(c => c.file)).toEqual(['leak.test.ts']);
});

test('merge: a failed process whose report already names a failed test adds nothing', () => {
  const cases = parseCases(mergeReports([{ status: 1, xml: report('x.test.ts', true), file: 'x.test.ts' }]));
  expect(cases).toHaveLength(1);
});
