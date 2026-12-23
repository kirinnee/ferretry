import { describe, expect, it } from 'bun:test';
import {
  cellWidth,
  DRAFT_COVER_CHARS,
  draftIsCovered,
  normalizeForCover,
  rejoinWraps,
  replyTurnOf,
} from '../../src/reply-draft-text.ts';

describe('normalizeForCover and draftIsCovered', () => {
  it('reduces text to lowercase letters and digits', () => {
    expect(normalizeForCover('<voice>Hello, World 42!</voice>')).toBe('voicehelloworld42voice');
  });

  it('leaves out what a terminal does not draw: the address of a link, the marks and the language of a fence', () => {
    expect(normalizeForCover('See [the guide](https://example.com/a) and ![a map](map.png).')).toBe(
      'seetheguideandamap',
    );
    expect(normalizeForCover('```sh\nls -la\n```\nDone')).toBe('lsladone');
    // A draft can stop inside an address; a fence on one line is code in a sentence.
    expect(normalizeForCover('See [the guide](https://exa')).toBe('seetheguide');
    expect(normalizeForCover('```npm i``` first')).toBe('npmifirst');
    expect(normalizeForCover('an [open bracket (and words)')).toBe('anopenbracketandwords');
    expect(draftIsCovered('See the guide.', 'See [the guide](https://example.com/a).')).toBe(true);
  });

  it('covers a draft whose first 60 characters open the landed message, whatever the marks between them', () => {
    const landed =
      '**Here** is the `first` paragraph of a reply that is quite long, long enough to pass sixty characters.\n\nMore.';
    expect(
      draftIsCovered('Here is the first paragraph of a reply that is quite long, long enough to pass sixty', landed),
    ).toBe(true);
    expect(draftIsCovered('Here is the second', landed)).toBe(false);
    expect(
      draftIsCovered(
        'Here is the first paragraph of a reply that is quite long, long enough and then some',
        'Here is the first',
      ),
    ).toBe(false);
  });

  it('does not hide a new short block that merely opens the landed one, and covers a short reply that landed whole', () => {
    const landed = '<voice>Let me check the file first.</voice>';
    expect(draftIsCovered('<voice>Let me', landed)).toBe(false);
    expect(
      draftIsCovered('Here is the first', 'Here is the first paragraph of a reply that is quite long, long enough'),
    ).toBe(false);
    // The same short block on the screen and in the transcript: it landed.
    expect(draftIsCovered('<voice>Let me check the file first.</voice>', landed)).toBe(true);
    // A short block drafted while the newest landed one is a different message.
    expect(draftIsCovered('Done.', 'All done.')).toBe(false);
  });

  it('only looks at the first sixty normalized characters of the draft', () => {
    const front = 'a'.repeat(DRAFT_COVER_CHARS);
    expect(draftIsCovered(`${front} and the draft goes on`, front)).toBe(true);
  });

  it('covers a draft with nothing readable in it, and does not cover a draft the transcript has no reply for', () => {
    expect(draftIsCovered('  … ', undefined)).toBe(true);
    expect(draftIsCovered('words', undefined)).toBe(false);
  });
});

describe('replyTurnOf', () => {
  const at = (n: number) => `2026-12-17T00:00:0${n}.000Z`;
  it('names the newest turn by its user message and counts the replies with words after it', () => {
    const turn = replyTurnOf([
      { at: at(1), role: 'user', text: 'first' },
      { at: at(2), role: 'assistant', text: 'old reply' },
      { at: at(3), role: 'user', text: 'second' },
      { at: at(4), role: 'assistant', text: 'let me look' },
      { at: at(5), role: 'tool' },
      { at: at(6), role: 'assistant' },
      { at: at(7), role: 'assistant', text: '   ' },
      { at: at(8), role: 'assistant', text: 'the answer' },
    ]);
    expect(turn).toEqual({ turn: at(3), landed: 2, newest: 'the answer' });
  });

  it('a turn with no reply yet has none landed, and a transcript with no user words has no turn', () => {
    expect(replyTurnOf([{ at: at(1), role: 'user', text: 'go' }])).toEqual({
      turn: at(1),
      landed: 0,
      newest: undefined,
    });
    expect(
      replyTurnOf([
        { at: at(1), role: 'system', text: 'x' },
        { at: at(2), role: 'user' },
        { at: at(3), role: 'user', text: ' ' },
      ]),
    ).toBeUndefined();
    expect(replyTurnOf([])).toBeUndefined();
  });
});

describe('cellWidth', () => {
  it('counts terminal cells: narrow, wide, combining and control characters', () => {
    expect(cellWidth('abc')).toBe(3);
    expect(cellWidth('日本語')).toBe(6);
    expect(cellWidth('é')).toBe(1);
    expect(cellWidth('a​b\tc')).toBe(3);
    expect(cellWidth('😀')).toBe(2);
    expect(cellWidth('한글')).toBe(4);
    expect(cellWidth('ｆｕｌｌ')).toBe(8);
    expect(cellWidth('ᄀ')).toBe(2);
    expect(cellWidth('豈')).toBe(2);
    expect(cellWidth('︰')).toBe(2);
    expect(cellWidth('￠')).toBe(2);
    expect(cellWidth('🤖')).toBe(2);
    expect(cellWidth('𠀀')).toBe(2);
  });
});

describe('rejoinWraps', () => {
  const shape = { columns: 20, indent: 2 };

  it('joins a row to the one above only where the word could not have fitted', () => {
    // "  alpha beta gamma" is 18 wide: "delta" (5) does not fit in 20, so it wrapped; the last row is short.
    expect(rejoinWraps(['alpha beta gamma', 'delta epsilon'], shape)).toBe('alpha beta gamma delta epsilon');
    // A short row followed by a row whose first word WOULD have fitted was a real line break.
    expect(rejoinWraps(['short', 'next line'], shape)).toBe('short\nnext line');
  });

  it('keeps blank rows as one paragraph break and trims the ends', () => {
    expect(rejoinWraps(['', 'one', '', '', 'two   ', ''], shape)).toBe('one\n\ntwo');
    expect(rejoinWraps([], shape)).toBe('');
  });

  it('never joins into a list item, heading, quote, table row or fence, even where the row above is full', () => {
    const full = 'x'.repeat(16);
    for (const next of [
      '- item',
      '* item',
      '+ item',
      '• item',
      '1. item',
      '2) item',
      '# head',
      '> quote',
      '| a | b |',
      '```ts',
      '~~~',
    ]) {
      expect(rejoinWraps([full, next], shape)).toBe(`${full}\n${next}`);
    }
  });

  it('joins a continuation row of a list item, and measures wide characters in cells', () => {
    expect(rejoinWraps(['- first item that is', '  long', '- second'], { columns: 20, indent: 2 })).toBe(
      '- first item that is long\n- second',
    );
    // Four wide characters are 8 cells: 2 + 8 + 1 + 10 > 20, so the next word was wrapped.
    expect(rejoinWraps(['日本語日本語日本語日', 'abcdefghij'], shape)).toBe('日本語日本語日本語日 abcdefghij');
  });

  it('treats the row after a blank row as a new paragraph even if the one before it was full', () => {
    expect(rejoinWraps(['x'.repeat(18), '', 'word'], shape)).toBe(`${'x'.repeat(18)}\n\nword`);
  });
});
