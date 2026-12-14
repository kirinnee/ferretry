import { describe, expect, test } from 'bun:test';
import { spokenLines, splitVoice } from '../../contract/index.ts';

/** The `<voice>` grammar (`contract/voice-tag.ts`): what is a spoken line, and what is only text about one. */

const FENCE = '```';
const shape = (source: string): string[] =>
  splitVoice(source).map(piece =>
    piece.kind === 'text' ? `text:${piece.text.trim()}` : `${piece.open ? 'open' : 'voice'}:${piece.text}`,
  );

describe('a closed line', () => {
  test('is a spoken line between its text', () => {
    expect(shape('Checking.\n\n<voice>Let me check.</voice>\n\nDone.')).toEqual([
      'text:Checking.',
      'voice:Let me check.',
      'text:Done.',
    ]);
  });

  test('folds its white space and keeps only the words', () => {
    expect(shape('<voice>  two\n lines   here </voice>')).toEqual(['voice:two lines here']);
  });

  test('drops an empty line, tags and all', () => {
    expect(shape('a <voice> \n </voice> b')).toEqual(['text:a', 'text:b']);
  });

  test('keeps offsets of the source', () => {
    const source = 'ab <voice>hi</voice> cd';
    const [, line] = splitVoice(source);
    expect(line).toMatchObject({ kind: 'voice', start: 3, end: 20, contentStart: 10, open: false });
    expect(source.slice(10, 12)).toBe('hi');
  });

  test('is found by spokenLines, in order, closed only', () => {
    expect(spokenLines('<voice>one</voice> x <voice>two</voice> <voice>three').map(line => line.text)).toEqual([
      'one',
      'two',
    ]);
  });
});

describe('code is text, never a spoken line', () => {
  test.each([
    ['a fenced block', `${FENCE}\n<voice>no</voice>\n${FENCE}`],
    ['a tilde fence', '~~~md\n<voice>no</voice>\n~~~'],
    ['a fence never closed', `${FENCE}\n<voice>no</voice>`],
    ['an inline code span', 'write `<voice>no</voice>` to speak'],
    ['a double-backtick span', 'write ``<voice>no</voice>`` to speak'],
    ['an indented block', 'Example:\n\n    <voice>no</voice>\n'],
  ])('%s', (_name, source) => {
    expect(spokenLines(source)).toEqual([]);
    expect(splitVoice(source).every(piece => piece.kind === 'text')).toBe(true);
  });

  test('a line beside a fence is still a line', () => {
    const source = `${FENCE}\n<voice>no</voice>\n${FENCE}\n\n<voice>yes</voice>`;
    expect(spokenLines(source).map(line => line.text)).toEqual(['yes']);
  });

  test('a lone backtick does not hide a later line', () => {
    expect(spokenLines('it`s <voice>yes</voice>').map(line => line.text)).toEqual(['yes']);
  });
});

describe('what ends or breaks a line', () => {
  test('a blank line inside the tags does not end the block: paragraphs are one spoken answer', () => {
    expect(shape('<voice>one\n\ntwo</voice>')).toEqual(['voice:one. two']);
  });

  test('a code block inside the tags is not said', () => {
    expect(shape(`<voice>one\n${FENCE}\nx = 1\n${FENCE}\ntwo</voice>`)).toEqual(['voice:one. two']);
  });

  test('nested openers are one line: the first closer ends it, inner openers go', () => {
    expect(shape('<voice>a <voice>b</voice> c</voice>')).toEqual(['voice:a b', 'text:c</voice>']);
  });

  test('a stray closing tag is text', () => {
    expect(shape('hello </voice> there')).toEqual(['text:hello </voice> there']);
  });

  test('an unclosed opener that starts a line runs to the end of the message (open, never said)', () => {
    expect(shape('<voice>one\n\nmore words')).toEqual(['open:one. more words']);
    expect(spokenLines('<voice>one\n\nmore words')).toEqual([]);
  });

  test('an unclosed opener in a FINAL message is the spoken answer', () => {
    expect(spokenLines('Hi.\n\n<voice>one\n\nmore words', { final: true }).map(line => line.text)).toEqual([
      'one. more words',
    ]);
  });

  test('an unclosed opener mid-sentence is text, even when final', () => {
    expect(splitVoice('Wrap it in <voice> tags.\n\nThen go.', { final: true }).every(p => p.kind === 'text')).toBe(
      true,
    );
  });

  test('a closing tag still being typed is not shown', () => {
    expect(shape('<voice>one two</voi')).toEqual(['open:one two']);
  });

  test('an unclosed opener at the very end is an OPEN line, never a spoken one', () => {
    const pieces = splitVoice('Working.\n\n<voice>Let me chec');
    expect(pieces.at(-1)).toMatchObject({ kind: 'voice', open: true, text: 'Let me chec' });
    expect(spokenLines('Working.\n\n<voice>Let me chec')).toEqual([]);
  });

  test('a later unclosed opener leaves the earlier closed line alone', () => {
    expect(shape('<voice>done</voice>\n\n<voice>wor')).toEqual(['voice:done', 'open:wor']);
  });
});

describe('total and linear', () => {
  test.each([
    ['empty', ''],
    ['a lone tag', '<voice>'],
    ['a lone closer', '</voice>'],
    ['lone surrogates', '<voice>\ud800</voice>\udc00'],
    ['a non-string', undefined as unknown as string],
  ])('never throws on %s', (_name, source) => {
    expect(() => splitVoice(source)).not.toThrow();
  });

  test('returns the text untouched when there is no tag', () => {
    expect(splitVoice('just words')).toEqual([{ kind: 'text', text: 'just words', start: 0, end: 10 }]);
  });

  test.each([
    ['backticks', '`'.repeat(1_000)],
    ['alternating backtick runs', '`a``b```'.repeat(200)],
    ['open tags', '<voice>'.repeat(200)],
    ['closed lines', '<voice>x</voice>'.repeat(200)],
    ['open tags in code', '`<voice>`'.repeat(200)],
  ])('returns on %s', (_name, body) => {
    expect(() => splitVoice(`<voice>${body}`)).not.toThrow();
  });

  test('a long run of closed lines is that many lines', () => {
    expect(spokenLines('<voice>x</voice>'.repeat(200))).toHaveLength(200);
  });
});

describe('a whole answer in one block (what MiniMax wrote through Claude Code)', () => {
  const answer = [
    '<voice>Small folder with three files, all short text.',
    '',
    'The README is a one-line note titled Garden, saying the tomatoes need water on Tuesdays.',
    '',
    'The notes folder holds a shopping list with eggs, milk, and bread.',
    '',
    'And pets.csv is a tiny two-column table counting three ferrets.',
    '',
    'Nothing hidden or unusual — it looks like a scratch folder for a household checklist and a pet count.</voice>',
  ].join('\n');

  test('is ONE closed spoken line holding every paragraph, and no text is left over', () => {
    const pieces = splitVoice(answer);
    expect(pieces).toHaveLength(1);
    expect(pieces[0]).toMatchObject({ kind: 'voice', open: false });
    expect(spokenLines(answer)[0]?.text).toContain('Small folder with three files, all short text. The README');
    expect(spokenLines(answer)[0]?.text).toContain('a pet count.');
  });

  test('markdown inside is plain words: list items, bold, links, inline code', () => {
    const [line] = spokenLines(
      '<voice>Plan:\n\n1. **Fix** the `parser`\n2. See [the docs](https://x.test/a)\n\n- done\n</voice>',
    );
    expect(line?.text).toBe('Plan: Fix the parser. See the docs. done');
  });

  test('white space around the tags and CRLF newlines do not matter', () => {
    expect(shape('\n\n  <voice>\r\n one\r\n\r\n two \r\n</voice>  \n')).toEqual(['voice:one. two']);
  });

  test('no tags: unchanged', () => {
    expect(shape('Just text.\n\nMore.')).toEqual(['text:Just text.\n\nMore.']);
  });

  test('an opener alone (no words yet) is no text and no line, so a chunk ending in it shows no tag', () => {
    for (const source of ['Before.\n\n<voice>', 'Before.\n\n<voice>\n', 'Before.\n\n<voice>\n\n']) {
      expect(shape(source)).toEqual(['text:Before.']);
    }
  });

  test('the code of a spoken block is kept as written and left out of the words', () => {
    const source = `<voice>Run this command.\n\n${FENCE}sh\ngit status --short\n${FENCE}\n\nThen tell me.</voice>`;
    for (const final of [false, true]) {
      const [line, ...rest] = splitVoice(source, { final });
      expect(rest).toEqual([]);
      expect(line).toMatchObject({ kind: 'voice', open: false, text: 'Run this command. Then tell me.' });
      expect(line?.kind === 'voice' ? line.written : '').toContain('git status --short');
      expect(line?.kind === 'voice' ? line.written : '').not.toContain('<voice>');
    }
    // Still arriving (no closing tag yet): the code written so far is kept.
    const arriving = splitVoice(`<voice>Run this.\n\n${FENCE}\ngit status`, { final: false })[0];
    expect(arriving).toMatchObject({ kind: 'voice', open: true, text: 'Run this.' });
    expect(arriving?.kind === 'voice' ? arriving.written : '').toContain('git status');
  });

  test('a block with no prose and only code is drawn as that code, not lost', () => {
    const pieces = splitVoice(`<voice>\n${FENCE}\nls\n${FENCE}\n</voice>`);
    expect(pieces.map(piece => piece.kind)).toEqual(['text']);
    expect(pieces[0]?.kind === 'text' ? pieces[0].text : '').toContain('ls');
  });

  test('a block without code has no written copy', () => {
    expect(splitVoice('<voice>Just words.</voice>')[0]).not.toHaveProperty('written');
  });

  test('inline code alone is kept exactly as written, arriving and finished', () => {
    for (const [source, final] of [
      ['<voice>Set `FERRET__MODE=*` before starting the service.', false],
      ['<voice>Set `FERRET__MODE=*` before starting the service.', true],
      ['<voice> Set `FERRET__MODE=*` before starting the service.</voice>', true],
    ] as const) {
      const line = splitVoice(source, { final })[0];
      expect(line?.kind === 'voice' ? line.written : '').toBe('Set `FERRET__MODE=*` before starting the service.');
    }
  });

  test('a code-only indented block keeps its indentation', () => {
    const pieces = splitVoice('<voice>\n\n    npm test -- --watch\n\n</voice>');
    expect(pieces.map(piece => (piece.kind === 'text' ? piece.text : ''))).toEqual(['    npm test -- --watch']);
  });

  test('a literal tag inside a code span of the block is words, a nested tag outside one is dropped', () => {
    expect(spokenLines('<voice>Type `<voice>` to start.</voice>')[0]?.text).toBe('Type <voice> to start.');
    expect(spokenLines('<voice>one <voice>two</voice>')[0]?.text).toBe('one two');
    const written = splitVoice(`<voice>a <voice>b \`<voice>\`\n\n${FENCE}\n<voice>\n${FENCE}\n</voice>`)[0];
    const kept = written?.kind === 'voice' ? (written.written ?? '') : '';
    expect(kept.match(/<voice>/gu)).toHaveLength(2);
  });

  test('the text pieces never carry a raw tag', () => {
    for (const source of [answer, `${answer}\n\nafter`, answer.replace('</voice>', ''), 'x\n\n<voice>a\n\nb']) {
      for (const final of [false, true]) {
        const texts = splitVoice(source, { final }).flatMap(piece => (piece.kind === 'text' ? [piece.text] : []));
        expect(texts.join('')).not.toMatch(/<\/?voice>/u);
      }
    }
  });
});
