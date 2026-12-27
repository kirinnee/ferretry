import { describe, expect, test } from 'bun:test';
import { headerProblem } from '../../../../daemon/lib/topics/header-limit.ts';

/**
 * The limit of a header: the one-line words a reader scans before opening anything (a topic's `premise`, an item's `about`),
 * and of a topic's `context`: 2 to 3 short sentences. The check is pure; the topic routes call it for a write a FERRET sends. Every sentence it returns is pinned here, because
 * a ferret reads it once and must know what to do without another try.
 */
const text = (size: number): string => 'x'.repeat(size);

describe('the limit of a header', () => {
  test('a short header passes, and so does one of exactly 160 characters', () => {
    expect(headerProblem({ premise: 'We ship Release 6 in January.' })).toBeUndefined();
    expect(headerProblem({ premise: text(160) })).toBeUndefined();
    expect(headerProblem({ premise: text(161) })).toBeDefined();
  });

  test('says which field, how long, and what to do, in one sentence', () => {
    expect(headerProblem({ premise: text(412) })).toBe(
      'premise is 412 characters: a header of one short line (160 at most); put the rest on a page (tabs)',
    );
  });

  test('a topic’s context has 2 to 3 short sentences: 320 characters, on more than one line if it likes', () => {
    expect(headerProblem({ context: text(320) })).toBeUndefined();
    expect(headerProblem({ context: 'The fence fell.\nA new one is being built.' })).toBeUndefined();
    expect(headerProblem({ context: `  ${text(320)}\n` })).toBeUndefined();
    expect(headerProblem({ context: text(412) })).toBe(
      'context is 412 characters: 2 to 3 short sentences (320 at most); put the rest on a page (tabs)',
    );
  });

  test('an item’s about says where the rest goes: where or a tab', () => {
    expect(headerProblem({ about: text(200) })).toBe(
      'about is 200 characters: a header of one short line (160 at most); put the rest in `where` or a tab',
    );
  });

  test('names EVERY part that is too long in the one sentence, never the first only', () => {
    const both = headerProblem({ premise: text(412), context: text(400) }) ?? '';
    expect(both).toContain('premise is 412 characters');
    expect(both).toContain('context is 400 characters');
    expect(both).toContain('160 at most');
    expect(both).toContain('320 at most');
    // One sentence: no full stop but the last character's, and no line break.
    expect(both).not.toMatch(/[.\n]/u);
    // A part that is fine is not named.
    const one = headerProblem({ premise: 'Short.', context: text(400) }) ?? '';
    expect(one).toContain('context is 400 characters');
    expect(one).not.toContain('premise');
  });

  test('the word not-needed passes, and an empty or blank context passes', () => {
    expect(headerProblem({ about: 'not-needed' })).toBeUndefined();
    expect(headerProblem({ context: '' })).toBeUndefined();
    expect(headerProblem({ context: '   ' })).toBeUndefined();
    expect(headerProblem({ premise: 'Short.', context: '' })).toBeUndefined();
  });

  test('is counted on the trimmed text, as the item schema counts it', () => {
    expect(headerProblem({ premise: `  ${text(160)}  ` })).toBeUndefined();
  });

  test('more than one line is a problem even when short, and says how many lines', () => {
    expect(headerProblem({ premise: 'First line.\nSecond line.' })).toBe(
      'premise is 2 lines: a header of one short line (160 at most); put the rest on a page (tabs)',
    );
    expect(headerProblem({ premise: `${text(200)}\nmore` })).toBe(
      'premise is 205 characters on 2 lines: a header of one short line (160 at most); put the rest on a page (tabs)',
    );
  });

  test('a record with nothing in it passes', () => {
    expect(headerProblem({})).toBeUndefined();
  });

  test('a part left undefined is not a part', () => {
    expect(headerProblem({ premise: undefined, context: 'Fine.' })).toBeUndefined();
  });
});
