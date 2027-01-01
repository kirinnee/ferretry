import { describe, expect, it } from 'bun:test';
import { unshownInWalk } from '../../../contract/code-walk-words.ts';

const WALK = ['@file a.ts', 'let a = 1;', '@step a.ts#L1', 'It is one.', '@step a.ts focus=1', 'It stays one.'];
const line = (body: readonly string[], opening = ''): number | undefined => unshownInWalk(opening, body)?.at;

describe('the words of a code walk nobody would see', () => {
  it('are none where each line is a file, its code, a step or its note', () => {
    for (const body of [
      WALK,
      ['', '  ', ...WALK],
      ['@file a.ts', 'let a = 1;', '', '@file b.ts', 'let b = 2;', '@step a.ts#L1', 'One.', '@step b.ts#1-1', 'Two.'],
      [
        '@file a.ts',
        '@step a.ts#L1-L2 focus=1 mark="1,2" animate=off',
        'One.',
        '@step #L1',
        'The file of the step before.',
      ],
      // A note is Markdown, and says what it wants.
      [...WALK, '@file is how a file begins.'],
    ])
      expect(unshownInWalk('', body)).toBeUndefined();
    for (const opening of [' ', ' animate=on', ' animate="off" ']) expect(line(WALK, opening)).toBeUndefined();
  });

  it('are all that follows the word, but for how it moves: a title, and a repository the code is not of', () => {
    for (const opening of [
      ' title="Careful"',
      ' caption=x',
      ' repo=garden commit=0123456',
      ' static=1',
      ' Careful',
      '{x}',
      ' animate=careful',
    ])
      expect(line(WALK, opening)).toBe(0);
  });

  it('are a sentence before the first file, and one before the first step where there is no file', () => {
    expect(line(['Careful, this also deletes the beds:', ...WALK])).toBe(1);
    expect(line(['', 'Careful.', '@step a.ts#L1', 'One.'])).toBe(2);
  });

  it('are what follows the path of a file, or the lines of a step', () => {
    expect(line(['@file a.ts and this deletes the beds', ...WALK.slice(1)])).toBe(1);
    for (const rest of [
      'This deletes the beds',
      'focus=1 careful',
      'title="Careful"',
      'focus=careful',
      'mark=1,careful',
    ])
      expect(line([...WALK.slice(0, 2), `@step a.ts#L1 ${rest}`, 'One.'])).toBe(3);
  });

  it('are a file no step shows, and one written twice', () => {
    expect(line(['@file a.ts', 'let a = 1;', '@file b.ts', 'drop();', '@step a.ts#L1', 'One.'])).toBe(3);
    expect(line(['@file a.ts', 'drop();', '@file a.ts', 'let a = 1;', '@step a.ts#L1', 'One.'])).toBe(3);
  });

  it('are found in no time in a line made to be slow', () => {
    const started = performance.now();
    expect(line([...WALK.slice(0, 2), `@step a.ts#L1 ${'focus="1" '.repeat(20_000)}!`])).toBe(3);
    expect(line(WALK, `${' '.repeat(100_000)}!`)).toBe(0);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
