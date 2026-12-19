// The replacer corpus: each of upstream's nine strategies is hit (directly, and through the chain wherever the chain reaches
// it). Cases adapted from anomalyco/opencode@f4e363c:packages/opencode/test/tool/edit.test.ts — MIT, Copyright (c) 2025 opencode.
import { describe, expect, test } from 'bun:test';
import {
  BlockAnchorReplacer,
  ContextAwareReplacer,
  EscapeNormalizedReplacer,
  IndentationFlexibleReplacer,
  LineTrimmedReplacer,
  MultiOccurrenceReplacer,
  REPLACERS,
  SimpleReplacer,
  TrimmedBoundaryReplacer,
  WhitespaceNormalizedReplacer,
  isDisproportionateMatch,
  replace,
  replaceWith,
} from '../../../agent/tools/edit-replacers.ts';

const yielded = (replacer: (c: string, f: string) => Generator<string>, content: string, find: string): string[] => [
  ...replacer(content, find),
];

describe('the chain', () => {
  test('is upstream’s nine replacers in upstream’s order', () => {
    expect(REPLACERS.map(r => r.name)).toEqual([
      'SimpleReplacer',
      'LineTrimmedReplacer',
      'BlockAnchorReplacer',
      'WhitespaceNormalizedReplacer',
      'IndentationFlexibleReplacer',
      'EscapeNormalizedReplacer',
      'TrimmedBoundaryReplacer',
      'ContextAwareReplacer',
      'MultiOccurrenceReplacer',
    ]);
  });
});

describe('each strategy yields its span', () => {
  test('1. SimpleReplacer: the text itself', () => {
    expect(yielded(SimpleReplacer, 'abc', 'b')).toEqual(['b']);
  });

  test('2. LineTrimmedReplacer: lines equal after trimming, indentation differs', () => {
    expect(
      yielded(LineTrimmedReplacer, 'function f() {\n\t\treturn 1;\n}\n', 'function f() {\n  return 1;\n}'),
    ).toEqual(['function f() {\n\t\treturn 1;\n}']);
  });

  test('3. BlockAnchorReplacer: anchors match, a middle line differs a little', () => {
    const content = 'start\nconst value = computeTotal(items);\nend\nother\n';
    expect(yielded(BlockAnchorReplacer, content, 'start\nconst value = computeTotals(items);\nend')).toEqual([
      'start\nconst value = computeTotal(items);\nend',
    ]);
    expect(yielded(BlockAnchorReplacer, content, 'start\nxxxxxxxxxxxxxxxxxxxxxxxxx\nend')).toEqual([]); // too different
  });

  test('3b. BlockAnchorReplacer: several candidates, the most similar wins', () => {
    const content = 'begin\nalpha one\nfinish\nbegin\nalpha two\nfinish\n';
    expect(yielded(BlockAnchorReplacer, content, 'begin\nalpha twp\nfinish')).toEqual(['begin\nalpha two\nfinish']);
  });

  test('4. WhitespaceNormalizedReplacer: runs of whitespace collapse', () => {
    expect(yielded(WhitespaceNormalizedReplacer, 'let   x    =   1;\nlet y = 2;\n', 'let x = 1;')).toEqual([
      'let   x    =   1;',
    ]);
    expect(yielded(WhitespaceNormalizedReplacer, 'a  b c\nx\n', 'a b   c')).toEqual(['a  b c']);
    expect(yielded(WhitespaceNormalizedReplacer, '  foo(  1 )\n', 'foo( 1 )')).toEqual(['  foo(  1 )']);
    expect(yielded(WhitespaceNormalizedReplacer, 'call(  a,   b ) + 1\n', 'call( a, b )')).toEqual(['call(  a,   b )']); // a substring of a line
  });

  test('5. IndentationFlexibleReplacer: the common indentation is ignored', () => {
    expect(yielded(IndentationFlexibleReplacer, '    a\n      b\nz\n', 'a\n  b')).toEqual(['    a\n      b']);
  });

  test('6. EscapeNormalizedReplacer: \\n \\" written as escapes match the real characters', () => {
    expect(yielded(EscapeNormalizedReplacer, 'say("hi")\nnext\n', 'say(\\"hi\\")\\nnext')).toContain('say("hi")\nnext');
  });

  test('7. TrimmedBoundaryReplacer: the find text without its outer whitespace', () => {
    expect(yielded(TrimmedBoundaryReplacer, 'alpha\nbeta\ngamma\n', '\nbeta\n')).toEqual(['beta']);
    expect(yielded(TrimmedBoundaryReplacer, 'alpha\n', 'alpha')).toEqual([]); // already trimmed
  });

  test('8. ContextAwareReplacer: anchors + at least half of the middle lines equal', () => {
    const content = 'if (x) {\n  one();\n  two();\n  three();\n  four();\n}\n';
    expect(yielded(ContextAwareReplacer, content, 'if (x) {\n  one();\n  TWO();\n  three();\n  FOUR();\n}')).toEqual([
      content.trimEnd(),
    ]);
    expect(yielded(ContextAwareReplacer, content, 'if (x) {\n  ONE();\n  TWO();\n  three2();\n  FOUR();\n}')).toEqual(
      [],
    );
  });

  test('9. MultiOccurrenceReplacer: every exact occurrence', () => {
    expect(yielded(MultiOccurrenceReplacer, 'x y x z x', 'x')).toEqual(['x', 'x', 'x']);
  });
});

describe('through the chain, in order', () => {
  const cases: Array<{ replacer: number; content: string; old: string; neu: string; expected: string }> = [
    {
      replacer: 0,
      content: 'const a = 1;\nconst b = 2;\n',
      old: 'const b = 2;',
      neu: 'const b = 3;',
      expected: 'const a = 1;\nconst b = 3;\n',
    },
    {
      replacer: 1,
      content: 'function f() {\n\t\treturn 1;\n}\n',
      old: 'function f() {\n  return 1;\n}',
      neu: 'function f() {\n  return 2;\n}',
      expected: 'function f() {\n  return 2;\n}\n',
    },
    {
      replacer: 2,
      content: 'start\nconst value = computeTotal(items);\nend\nother\n',
      old: 'start\nconst value = computeTotals(items);\nend',
      neu: 'start\nreplaced\nend',
      expected: 'start\nreplaced\nend\nother\n',
    },
    {
      replacer: 3,
      content: 'let   x    =   1;\nlet y = 2;\n',
      old: 'let x = 1;',
      neu: 'let x = 9;',
      expected: 'let x = 9;\nlet y = 2;\n',
    },
    {
      replacer: 5,
      content: 'say("hi")\nnext\n',
      old: 'say(\\"hi\\")\\nnext',
      neu: 'say("bye")\nnext',
      expected: 'say("bye")\nnext\n',
    },
  ];
  for (const c of cases) {
    test(`strategy ${c.replacer + 1} makes the edit`, () => {
      const result = replaceWith(c.content, c.old, c.neu);
      expect(result.content).toBe(c.expected);
      expect(result.replacer).toBe(c.replacer);
    });
  }

  test('an earlier strategy that finds only duplicates hands over to a later one', () => {
    // "x" occurs three times, so strategy 1 is ambiguous; replaceAll takes the first strategy's span for all of them
    expect(replaceWith('x = 1\ny = x\nz = x\n', 'x', 'q', true).content).toBe('q = 1\ny = q\nz = q\n');
    expect(() => replace('x = 1\ny = x\n', 'x', 'q')).toThrow('Found multiple matches');
  });
});

describe('the guards', () => {
  test('unique match required unless replaceAll', () => {
    expect(() => replace('a\nb\na\n', 'a', 'z')).toThrow('Found multiple matches for oldString');
    expect(replace('a\nb\na\n', 'a', 'z', true)).toBe('z\nb\nz\n');
  });

  test('a missing oldString is named', () => {
    expect(() => replace('abc', 'zzz', 'y')).toThrow('Could not find oldString in the file');
  });

  test('identical and empty strings are refused', () => {
    expect(() => replace('abc', 'a', 'a')).toThrow('No changes to apply');
    expect(() => replace('abc', '', 'a')).toThrow('oldString cannot be empty');
  });

  test('isDisproportionateMatch: line count and length rules', () => {
    expect(isDisproportionateMatch('a\nb\nc\nd\ne', 'a')).toBe(true);
    expect(isDisproportionateMatch('a', 'a')).toBe(false);
    expect(isDisproportionateMatch(`${'x'.repeat(2000)}\ny`, 'x\ny')).toBe(true);
    expect(isDisproportionateMatch('a\nb', 'a\nb')).toBe(false);
  });

  test('block anchors need at least 3 lines', () => {
    expect(yielded(BlockAnchorReplacer, 'a\nb\nc', 'a\nc')).toEqual([]);
  });
});
