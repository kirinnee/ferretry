import { expect, test } from 'bun:test';
import { judge, parseAllow, prune, SLOW_FILE_SECONDS } from './slow-files.ts';

const measured = (rows: Record<string, number>) => new Map(Object.entries(rows));

test('a file over 30 s that is not listed fails, naming the file and the way out', () => {
  const { failures } = judge(measured({ 'a/slow.test.ts': 41, 'a/fast.test.ts': 29.9 }), new Map());
  expect(failures).toHaveLength(1);
  expect(failures[0]).toContain('a/slow.test.ts takes 41 s');
  expect(failures[0]).toContain('fake clock');
});

test('exactly 30 s passes, and a listed file may take its cap but not more', () => {
  const allow = parseAllow('# c\n120\ta/old.test.ts\n');
  expect(judge(measured({ 'x.test.ts': SLOW_FILE_SECONDS }), allow).failures).toEqual([]);
  expect(judge(measured({ 'a/old.test.ts': 120 }), allow).failures).toEqual([]);
  const grown = judge(measured({ 'a/old.test.ts': 121 }), allow).failures;
  expect(grown[0]).toContain('grew to 121 s');
});

test('a listed file that got fast, or is gone, is a warning that names its line, never a failure', () => {
  const allow = parseAllow('120\ta/cut.test.ts\n90\ta/deleted.test.ts\n');
  const { failures, warnings } = judge(measured({ 'a/cut.test.ts': 12 }), allow, file => file !== 'a/deleted.test.ts');
  expect(failures).toEqual([]);
  expect(warnings).toHaveLength(2);
  expect(warnings.join('\n')).toContain('a/cut.test.ts is now 12 s');
  expect(warnings.join('\n')).toContain('a/deleted.test.ts is gone');
});

test('a row for a file no longer in the tree is ignored, and a bad allow row throws', () => {
  expect(judge(measured({ 'gone.test.ts': 500 }), new Map(), () => false).failures).toEqual([]);
  expect(() => parseAllow('ten\tfile.ts\n')).toThrow('slow-files.txt:1');
});

test('prune drops the lines of deleted or now-fast files and keeps comments and the rest', () => {
  const text = '# ratchet\n120\ta/cut.test.ts\n90\ta/gone.test.ts\n200\ta/still.test.ts\n';
  const result = prune(
    text,
    measured({ 'a/cut.test.ts': 9, 'a/still.test.ts': 190 }),
    file => file !== 'a/gone.test.ts',
  );
  expect(result.dropped.sort()).toEqual(['a/cut.test.ts', 'a/gone.test.ts']);
  expect(result.text).toBe('# ratchet\n200\ta/still.test.ts\n');
});
