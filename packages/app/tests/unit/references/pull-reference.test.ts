import { describe, expect, test } from 'bun:test';
import {
  findReferences,
  formatReference,
  type PullReference,
  parseReferenceHref,
  parseReferenceToken,
  type ReferenceResolvers,
  referenceHref,
  referenceIdentity,
  referenceTitle,
  resolveReference,
  revalidateReference,
} from '../../../src/references/grammar.ts';
import { proofTokenOf } from '../../../src/references/reference-demand.ts';

/** A PULL REQUEST AND ITS LINES, `%pull:octo/demo#7:src/a.ts:10-12` (docs/reference-standard.md §2). */

const FORMS: readonly (readonly [string, PullReference])[] = [
  ['%pull:octo/demo#7', { kind: 'pull', repo: 'octo/demo', number: 7 }],
  ['%pull:Octo-Cat/demo.js_2#7', { kind: 'pull', repo: 'Octo-Cat/demo.js_2', number: 7 }],
  ['%pull:octo/demo#7:src/a.ts', { kind: 'pull', repo: 'octo/demo', number: 7, path: 'src/a.ts' }],
  ['%pull:octo/demo#7:src/a.ts:10', { kind: 'pull', repo: 'octo/demo', number: 7, path: 'src/a.ts', line: 10 }],
  [
    '%pull:octo/demo#7:src/a.ts:10-12',
    { kind: 'pull', repo: 'octo/demo', number: 7, path: 'src/a.ts', line: 10, endLine: 12 },
  ],
  [
    '%pull:octo/demo#7:src/a.ts:L10-12',
    { kind: 'pull', repo: 'octo/demo', number: 7, path: 'src/a.ts', line: 10, endLine: 12, old: true },
  ],
  ['%merge:octo/demo#7', { kind: 'pull', repo: 'octo/demo', number: 7, merge: true }],
];
const found = (text: string) => findReferences(text).map(each => each.raw);
const whole: PullReference = { kind: 'pull', repo: 'octo/demo', number: 7 };

describe('a pull request reference', () => {
  for (const [raw, reference] of FORMS)
    test(`${raw} is read, written, carried in a link and read back`, () => {
      expect(parseReferenceToken(raw)).toEqual(reference);
      expect(formatReference(reference)).toBe(raw);
      expect(parseReferenceHref(referenceHref(reference))).toEqual(reference);
      expect(referenceIdentity(reference)).toBe(`pull:${raw}`);
      expect(found(`see (${raw}), and ${raw}.`)).toEqual([raw, raw]);
    });

  test('a merge token is proved as the pull request it is, and never names a file', () => {
    expect(proofTokenOf({ ...whole, merge: true })).toEqual(proofTokenOf(whole));
    expect(found('%merge:octo/demo#7:src/a.ts')).toEqual(['%merge:octo/demo#7']);
    expect(() => formatReference({ ...whole, merge: true, path: 'src/a.ts' })).toThrow();
  });

  test('a colon of the sentence is not a file', () => {
    expect(found('%pull:octo/demo#7: look')).toEqual(['%pull:octo/demo#7']);
  });

  test('what is not one stays words', () => {
    for (const text of [
      'octo/demo#7',
      '%pull:demo#7',
      '%pull:octo/demo',
      '%pull:octo/demo#0',
      '%pull:octo/demo#7x',
      '%PULL:octo/demo#7',
      'x%pull:octo/demo#7',
      '\\%pull:octo/demo#7',
      '%pull:octo/..#7',
      '%pull:octo/demo#7:../a.ts',
      '%pull:octo/demo#7:src/a.ts:12-10',
      '%merge:demo#7',
      '%merge:octo/demo',
      '%MERGE:octo/demo#7',
      'x%merge:octo/demo#7',
      '\\%merge:octo/demo#7',
    ])
      expect(found(text)).toEqual([]);
  });

  test('one the grammar cannot write is refused, never written wrong', () => {
    for (const bad of [
      { ...whole, repo: 'demo' },
      { ...whole, number: 0 },
      { ...whole, number: 1_000_000_000 },
      { ...whole, path: 'a b.ts' },
      { ...whole, path: 'app/[id].tsx' },
      { ...whole, line: 3 },
      { ...whole, path: 'a.ts', old: true as const },
      { ...whole, path: 'a.ts', line: 3, endLine: 2 },
    ]) {
      expect(() => formatReference(bad)).toThrow(TypeError);
      expect(() => referenceHref(bad)).toThrow(TypeError);
    }
  });

  test('a link that says more, less or something else is no reference', () => {
    const start = '#fy-reference?kind=pull&repo=octo%2Fdemo';
    for (const href of [
      start,
      `${start}&number=7&x=1`,
      `${start}&number=07`,
      `${start}&number=7&line=3`,
      `${start}&number=7&path=a.ts&line=0`,
      `${start}&number=7&path=a.ts&line=3&end=x`,
      `${start}&number=7&path=a.ts&line=3&side=new`,
    ])
      expect(parseReferenceHref(href)).toBeNull();
  });

  test('it is a link only while somebody proves it, and says what it opens', () => {
    const lines: PullReference = { ...whole, path: 'src/a.ts', line: 3 };
    const yes: ReferenceResolvers = { pull: asked => asked.number === 7 };
    expect(resolveReference(lines, {})).toBeNull();
    expect(resolveReference(lines, yes)).toEqual(lines);
    expect(resolveReference({ ...whole, number: 8 }, yes)).toBeNull();
    expect(revalidateReference(lines, yes)).toEqual(lines);
    expect(revalidateReference(lines, {})).toBeNull();
    expect(referenceTitle(whole)).toBe('Open pull request octo/demo#7');
    expect(referenceTitle(lines)).toBe('Open pull request octo/demo#7 at src/a.ts');
    // Its proof is asked with the whole place, so a press opens the file and the lines too.
    expect(proofTokenOf(whole)).toEqual({ kind: 'pull', key: 'octo/demo#7' });
    expect(proofTokenOf(lines)).toEqual({ kind: 'pull', key: 'octo/demo#7:src/a.ts:3' });
  });
});
