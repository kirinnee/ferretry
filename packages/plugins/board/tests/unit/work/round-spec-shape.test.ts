import { describe, expect, test } from 'bun:test';
import { readMakeSpec, readyForRounds, shapeMakeSpec } from '../../../contract/index.ts';

const spec = (done: string, built: string): string =>
  `# Make spec\n\n## Goal\n\nWords.\n\n## Done when\n\n${done}\n\n## Built check\n\n${built}\n`;

const checksOf = (markdown: string) => {
  const read = readMakeSpec(markdown);
  if (!read.ok) throw new Error(read.error.join('; '));
  return read.value;
};

describe('shapeMakeSpec: the Board writes the form around the lead’s own words', () => {
  test('a bare ticked command becomes a run line that proves every goal when no check names one', () => {
    const shaped = shapeMakeSpec(
      spec('- G1: a name in use gets a number\n- G2: a free name is unchanged', '`bun test`'),
    );
    expect(shaped.markdown).toContain('- run: `bun test` (proves G1, G2)');
    const read = checksOf(shaped.markdown);
    expect(read.checks).toEqual([{ kind: 'run', command: 'bun test', proves: ['G1', 'G2'] }]);
    expect(shaped.changes.length).toBe(2);
  });

  test('a run line with no goals proves every goal (the second real case)', () => {
    const shaped = shapeMakeSpec(spec('- G1: a\n- G2: b', '- run: bun test'));
    expect(shaped.markdown).toContain('- run: bun test (proves G1, G2)');
    expect(readMakeSpec(shaped.markdown).ok).toBe(true);
  });

  test('a plain known command line becomes a run line, a sentence does not', () => {
    expect(shapeMakeSpec(spec('- G1: a', 'bun test packages/x')).markdown).toContain(
      '- run: bun test packages/x (proves G1)',
    );
    const sentence = shapeMakeSpec(spec('- G1: a', 'bun test passes, with tests for G1.'));
    expect(sentence.markdown).toContain('\nbun test passes, with tests for G1.\n');
    expect(sentence.changes).toEqual([]);
  });

  test('goals without an id get the next ids; bold and ticked ids become `G1:`', () => {
    const shaped = shapeMakeSpec(
      spec(
        '- **G1** the first thing\n- `G2` the second thing\n- the third thing\n- G9: kept\n- the fourth thing',
        '- run: x (proves G1)',
      ),
    );
    expect(shaped.markdown).toContain(
      '- G1: the first thing\n- G2: the second thing\n- G10: the third thing\n- G9: kept\n- G11: the fourth thing',
    );
  });

  test('the same command twice is one line with the goals of both', () => {
    const shaped = shapeMakeSpec(
      spec(
        '- G1: a\n- G2: b\n- G3: c',
        '- run: bun test (proves G1)\n- run: bun test (proves G2, G3)\n- check: lint (proves G1)',
      ),
    );
    expect(shaped.markdown).toContain('- run: bun test (proves G1, G2, G3)');
    expect(shaped.markdown.match(/run: bun test/gu)?.length).toBe(1);
    const read = checksOf(shaped.markdown);
    expect(read.checks.map(check => check.proves)).toEqual([['G1', 'G2', 'G3'], ['G1']]);
  });

  test('a goal no check names while another check names goals is not guessed: the reader refuses it', () => {
    const shaped = shapeMakeSpec(spec('- G1: a\n- G2: b', '- run: bun test (proves G1)\n- run: bun run lint'));
    expect(shaped.changes).toEqual([]);
    const read = readMakeSpec(shaped.markdown);
    expect(read.ok).toBe(false);
  });

  test('a spec already in the form comes back as the same text, and shaping twice changes nothing more', () => {
    const right = spec('- G1: a\n- G2: b', '- run: bun test (proves G1, G2)');
    expect(shapeMakeSpec(right)).toEqual({ markdown: right, changes: [] });
    const once = shapeMakeSpec(spec('- a\n- b', '`bun test`'));
    expect(shapeMakeSpec(once.markdown)).toEqual({ markdown: once.markdown, changes: [] });
  });

  test('keeps the line endings, the order and every word', () => {
    const crlf = spec('- first words\n- second words', '`bun test`').replace(/\n/gu, '\r\n');
    const shaped = shapeMakeSpec(crlf);
    expect(shaped.markdown).not.toMatch(/[^\r]\n/u);
    expect(shaped.markdown).toContain('- G1: first words\r\n- G2: second words');
    expect(shaped.markdown.indexOf('first words')).toBeLessThan(shaped.markdown.indexOf('second words'));
  });

  test('leaves a line in a code fence or a comment alone', () => {
    const text = spec('- a\n\n```\n- not a goal\n```\n<!-- - hidden -->', '`bun test`\n\n```\n`bun lint`\n```');
    const shaped = shapeMakeSpec(text);
    expect(shaped.markdown).toContain('```\n- not a goal\n```');
    expect(shaped.markdown).toContain('```\n`bun lint`\n```');
    expect(shaped.markdown).toContain('<!-- - hidden -->');
  });
});

describe('readyForRounds: what still cannot be read comes back with the lines to copy', () => {
  test('the first real case: prose among the goals and a check that is a sentence, every fault at once', () => {
    const ready = readyForRounds(
      spec(
        '- G1: a name not in use comes back unchanged\n- G2: a name in use gets a number\n\nBefore it reaches main, a reviewer other than the builder must pass it.',
        '`bun test` passes, with tests for G1 and G2.',
      ),
    );
    expect(ready.refusal).toContain('a `Done when` line is not a goal');
    expect(ready.refusal).toContain('a `Built check` line must be');
    expect(ready.refusal).toContain('- G3: Before it reaches main');
    expect(ready.refusal).toContain('- run: bun test (proves G1)');
  });

  test('the second real case, goals in bold and a bare run line, reads once the Board has written the form', () => {
    const ready = readyForRounds(
      spec(
        '- **G1** `preview(text, length)` is exported.\n- **G2** A note that fits comes back whole.',
        '- run: bun test',
      ),
    );
    expect(ready.refusal).toBeUndefined();
    expect(readMakeSpec(ready.markdown).ok).toBe(true);
  });

  test('a plan the Board puts right is exactly what the rounds read: the same answer on the stored text', () => {
    const ready = readyForRounds(spec('- a\n- b', '`bun test`'));
    expect(ready.refusal).toBeUndefined();
    expect(readMakeSpec(ready.markdown)).toEqual(readMakeSpec(shapeMakeSpec(ready.markdown).markdown));
  });
});
