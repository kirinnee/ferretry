import { expect, test } from 'bun:test';
import { isValidatorTs, judge, mentions, withoutComments } from './unreached-validators.ts';

const files = [
  'scripts/validate/a.ts',
  'scripts/validate/b.ts',
  'scripts/validate/c.ts',
  'scripts/validate/zz-unlisted.ts',
];
const body: Record<string, string> = {
  'scripts/validate/a.ts': "import { b } from './b.ts';\n",
  'scripts/validate/b.ts': '// run by nothing else\n',
  'scripts/validate/c.ts': '',
  'scripts/validate/zz-unlisted.ts': '',
};
const read = (file: string): string => body[file] ?? '';

test('mentions: a path or an import names a validator; a prefix or a longer name does not', () => {
  expect(mentions('bun scripts/validate/a.ts "$@"', 'a')).toBe(true);
  expect(mentions("import x from './a.ts';", 'a')).toBe(true);
  expect(mentions("import x from './a';", 'a')).toBe(true);
  expect(mentions('bun scripts/validate/a-b.ts', 'a')).toBe(false);
  expect(mentions('bun scripts/validate/ba.ts', 'a')).toBe(false);
  expect(mentions('bun scripts/validate/a.test.ts', 'a')).toBe(false);
  // A folder the shell works out is a call; a file of the same name in another folder is not.
  expect(mentions('bun "$(dirname "${BASH_SOURCE[0]}")/a.ts" x', 'a')).toBe(true);
  expect(mentions("import x from './lib/a.ts';", 'a')).toBe(false);
  expect(mentions('bun scripts/ci/a.ts', 'a')).toBe(false);
});

test('withoutComments: a sentence that names a script is not a call to it', () => {
  expect(
    withoutComments('# bun scripts/validate/a.ts\n  // scripts/validate/b.ts\n * scripts/validate/c.ts\nreal'),
  ).toBe('real');
  expect(withoutComments('exec true # see scripts/validate/a.ts\nrun(); // ./b.ts')).toBe('exec true\nrun();');
});

test('isValidatorTs: a non-test .ts directly under scripts/validate', () => {
  expect(isValidatorTs('scripts/validate/a.ts')).toBe(true);
  expect(isValidatorTs('scripts/validate/a.test.ts')).toBe(false);
  expect(isValidatorTs('scripts/validate/a.sh')).toBe(false);
  expect(isValidatorTs('scripts/validate/x/a.ts')).toBe(false);
});

test('judge: a validator a root names is reached, and so is one a reached validator imports', () => {
  const verdict = judge(files, ['bun scripts/validate/a.ts\nbun scripts/validate/c.ts'], read, {});
  expect([...verdict.reached].sort()).toEqual([
    'scripts/validate/a.ts',
    'scripts/validate/b.ts',
    'scripts/validate/c.ts',
  ]);
  expect(verdict.unreached).toEqual(['scripts/validate/zz-unlisted.ts']);
  expect(verdict.stale).toEqual([]);
});

test('judge: a new .ts gate that nothing runs is unreached, named', () => {
  const verdict = judge(files, ['bun scripts/validate/a.ts\nbun scripts/validate/c.ts'], read, {});
  expect(verdict.unreached).toContain('scripts/validate/zz-unlisted.ts');
});

test('judge: only a comment naming a gate does not reach it', () => {
  expect(judge(files, ['# bun scripts/validate/a.ts'], read, {}).unreached).toHaveLength(4);
});

test('judge: a left-out file is excused; a left-out line for a missing file, or for one that is reached, is stale', () => {
  const excused = judge(files, ['bun scripts/validate/a.ts\nbun scripts/validate/c.ts'], read, {
    'zz-unlisted.ts': 'test support',
  });
  expect(excused.unreached).toEqual([]);
  expect(excused.stale).toEqual([]);
  const stale = judge(files, ['bun scripts/validate/a.ts\nbun scripts/validate/c.ts'], read, {
    'gone.ts': 'x',
    'a.ts': 'x',
  });
  expect(stale.stale).toEqual(['a.ts', 'gone.ts']);
});
