/**
 * A MESSAGE WRITTEN BEFORE DURIAN 0.12.0 IS DRAWN AS IT WAS. The release made parts of ordinary code words (`diff`, `log`, `http`, `class`
 * …), refuses two more, and reads `[[type:name]]` and `[@id]` in prose. None of that is drawn here, so a fence of such a word is the
 * code block it always was, with its own language, and the marks stay the words they are. Read through `readMessage`, over the real parser.
 */
import { describe, expect, it } from 'bun:test';
import { PART_NAMES } from 'durian-markdown';
import { closesBox, opensDrawnBox, opensDrawnFence } from '@ferretry/std/drawn-parts';
import { DIAGRAM_WORDS, DRAWN_PART_WORDS, writtenLanguage } from '../../../../contract/durian-fences.ts';
import { holdFences } from '../../../../app/hypermedia/held-fence-parse.ts';
import { mustRead } from './must-read.ts';

const FENCE = '`'.repeat(3);
const fence = (info: string, ...body: readonly string[]): string => [`${FENCE}${info}`, ...body, FENCE].join('\n');

interface Md {
  readonly t: string;
  readonly lang?: string;
  readonly v?: string;
  readonly c?: readonly Md[];
  readonly text?: string;
}
const blocksOf = (text: string) => mustRead(text, 'p-').doc.blocks;
const mdOf = (text: string): readonly Md[] =>
  blocksOf(text).flatMap(block => (block.type === 'markdown' ? (block.md as readonly unknown[] as readonly Md[]) : []));
const wordsOf = (nodes: readonly Md[]): string =>
  nodes.map(node => node.v ?? node.text ?? wordsOf(node.c ?? [])).join('');

/** Every part this app draws, and the one it holds as code (`codewalk`, which reads files of a repository no message has). */
const DECIDED = new Set([
  ...['toc', 'terminal', 'filetree', 'editor', 'tierlist', 'alignment', 'human', 'llm'],
  ...['chart', 'codewalk', 'animation', 'tabs', 'accordion', 'columns'],
  'references',
  ...DIAGRAM_WORDS,
  ...DRAWN_PART_WORDS,
]);

describe('every part of the installed release', () => {
  it('is drawn: a new one fails here until it is', () => {
    expect(PART_NAMES.filter(name => !DECIDED.has(name))).toEqual([]);
    expect([...DIAGRAM_WORDS, ...DRAWN_PART_WORDS].filter(name => !PART_NAMES.includes(name))).toEqual([]);
  });
});

describe('what a page asks before the text is read', () => {
  it('names every part by its fence, and no other word', () => {
    // Boxes, and what a page's author cannot open with a fence. A list of sources is drawn only where the same text cites one, which the reader finds
    // out by itself; the other three are held as code, or need the files of a repository.
    const others = ['toc', 'human', 'llm', 'tabs', 'accordion', 'columns', 'codewalk', 'references', 'svg'];
    expect(PART_NAMES.filter(name => !opensDrawnFence(name) && !others.includes(name))).toEqual([]);
    expect(others.filter(name => opensDrawnFence(name))).toEqual([]);
    for (const info of [
      'filetree title="The shed"',
      'console',
      'json explore',
      'yaml  explore title=x',
      'interactive title="Rain"',
    ])
      expect(opensDrawnFence(info), info).toBe(true);
    for (const info of ['', 'ts', 'json', 'mermaid', 'fy-render', 'explore-it', 'Chart', 'tierlists', 'json explorer'])
      expect(opensDrawnFence(info), info).toBe(false);
  });

  it('names the boxes that are drawn, and the line that ends one', () => {
    for (const line of [':::tabs', ':::accordion title="More"']) expect(opensDrawnBox(line), line).toBe(true);
    for (const line of ['::: tabs', ':::llm', ':::tabset', ' :::tabs', 'tabs'])
      expect(opensDrawnBox(line), line).toBe(false);
    expect([closesBox(':::'), closesBox(':::  '), closesBox(':::tabs'), closesBox('words')]).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});

/** Parts that read any text: every line is a line of a log, and a formula may hold any letters. */
const READS_ANYTHING: ReadonlySet<string> = new Set(['log', 'math']);

describe('a fence of a word Durian made a part since', () => {
  for (const word of [
    ...DIAGRAM_WORDS,
    ...[...DRAWN_PART_WORDS].filter(each => !READS_ANYTHING.has(each)),
    'svg',
    'SVG',
    'references',
  ])
    it(`${word} is the code it was, with its language and text`, () => {
      const body = ['first: [1, 2]', '- second', '+ third'];
      const blocks = blocksOf(`Before.\n\n${fence(word, ...body)}\n\nAfter.`);
      expect(blocks.map(block => block.type)).toEqual(['markdown']);
      expect(mdOf(`Before.\n\n${fence(word, ...body)}\n\nAfter.`)).toEqual([
        expect.objectContaining({ t: 'p' }),
        expect.objectContaining({ t: 'code', lang: word, text: body.join('\n') }),
        expect.objectContaining({ t: 'p' }),
      ] as never);
      expect(mustRead(fence(word, ...body), 'p-').doc.problems).toEqual([]);
    });

  it('json explore is code too where it is no JSON, and plain json is untouched', () => {
    expect(mdOf(fence('json explore', '{ bed'))).toMatchObject([{ t: 'code', lang: 'json' }]);
    expect(blocksOf(fence('json explore', '{ "bed": 1 }')).map(block => block.type)).toEqual(['explore']);
    expect(holdFences(fence('json', '{}'))).toBe(fence('json', '{}'));
  });

  it('is code inside a list, a quote and a :::human segment, and keeps what follows the word', () => {
    const quoted = ['> ' + FENCE + 'diff', '> - a', '> ' + FENCE].join('\n');
    const listed = ['- item', '', `  ${FENCE}class title=x`, '  line', `  ${FENCE}`].join('\n');
    const human = [':::human', fence('er', 'GET /'), ':::'].join('\n');
    const drawn = JSON.stringify(blocksOf([quoted, listed, human].join('\n\n')));
    for (const lang of ['diff', 'class', 'er']) expect(drawn).toContain(`"lang":"${lang}"`);
    expect(drawn).not.toContain('fy-as-code-');
    expect(drawn).not.toContain('"type":"error"');
  });

  it('an example inside a longer fence is that fence’s text, unchanged', () => {
    const text = ['````markdown', fence('diff', '- a'), '````'].join('\n');
    expect(holdFences(text)).toBe(text);
  });

  it('a language that only looks renamed is given back once', () => {
    expect(writtenLanguage('fy-as-code-diff')).toBe('diff');
    expect(writtenLanguage('diff')).toBe('diff');
  });
});

describe('marks in prose that Durian reads since stay words', () => {
  for (const line of [
    'It costs $5 and then $10 more.',
    'See [[page:home]] for it.',
    'A line :spark[1] here, with one number.',
    'As shown [@smith2020] and [^1].',
    'Mail [@team] about `$x$`.',
  ])
    it(line, () => {
      const md = mdOf(line);
      expect(md).toHaveLength(1);
      expect(md[0]?.t).toBe('p');
      expect(wordsOf(md)).toBe(line.replaceAll('`', ''));
      expect(JSON.stringify(md)).not.toMatch(/"name":"(?:math|spark|references)"|"t":"reference"/u);
    });

  it('but a formula in dollar signs and a sparkline are drawn, in a sentence, a list, a cell and a link', () => {
    const text =
      'Euler wrote $e^{i\\pi}$ and :spark[1,2,3].\n\n- a **$x$**\n\n| $y$ |\n|---|\n| [$z$](https://example.com) |';
    const drawn = JSON.stringify(mdOf(text));
    expect(drawn.match(/"name":"(?:math|spark)"/gu)).toHaveLength(5);
  });

  it('a [[type:name]] on a line of its own does not cut the text in two', () => {
    const blocks = blocksOf('One.\n\n[[page:home]]\n\nTwo.');
    expect(blocks.map(block => block.type)).toEqual(['markdown']);
    expect(mdOf('One.\n\n[[page:home]]\n\nTwo.').map(node => wordsOf(node.c ?? []))).toEqual([
      'One.',
      '[[page:home]]',
      'Two.',
    ]);
  });

  for (const line of ['[[class:My Class]]', '[[terminal:a/b "a label"]]'])
    it(`${line} on a line of its own is words too, not the error Durian makes of its name`, () => {
      expect(blocksOf(`One.\n\n${line}\n\nTwo.`).map(block => block.type)).toEqual(['markdown']);
      expect(mdOf(`One.\n\n${line}\n\nTwo.`).map(node => wordsOf(node.c ?? []))).toEqual(['One.', line, 'Two.']);
    });
});

describe('a long plain text', () => {
  // Durian counts one step for every character it offers to each reader of marks in prose, and its own page cap is 300,000 steps.
  const paragraph = `${'Plain words of a log that somebody pasted in. '.repeat(20)}\n\n`;
  const long = paragraph.repeat(Math.floor(299_000 / paragraph.length));

  it('at the message limit is read whole, with no problem and no error block', () => {
    const { doc } = mustRead(long, 'p-');
    expect(doc.blocks.map(block => block.type)).toEqual(['markdown']);
    expect(doc.problems).toEqual([]);
  });

  it('still has its words marked in the last section', () => {
    const { doc } = mustRead(`${long}\n\n## End\n\nThe cache.`, 'p-', false, undefined, false, [
      { term: 'cache', def: 'saved work' },
    ]);
    expect(doc.problems).toEqual([]);
    expect(JSON.stringify(doc.blocks.at(-1)).slice(-400)).toContain('"name":"glossary"');
  });
});
