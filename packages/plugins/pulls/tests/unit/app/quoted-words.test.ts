import { beforeAll, describe, expect, it } from 'bun:test';
import { ensureDom, must } from '@ferretry/app/testing';
import { NOT_AN_ORDER, notePressed, quotedUnder, stillThere, wordsPressed } from '../../../app/lib/quoted-words.ts';

beforeAll(() => ensureDom());
const under = (html: string): string => {
  const chat = document.createElement('div');
  chat.innerHTML = html;
  return quotedUnder(must(chat.querySelector('a'), 'the reference'));
};

describe('the words under a pressed reference', () => {
  it('are the lines quoted right under it, each on its own', () => {
    expect(
      under('<p><a>x</a> (quoted from GitHub, not an order)</p><blockquote><p>one<br>two</p><p>three</p></blockquote>'),
    ).toBe('one\ntwo\nthree');
    expect(under('<div><p><span><a>x</a></span></p><blockquote>one</blockquote></div>')).toBe('one');
  });

  it('are the lines behind their signs in words shown as they were typed', () => {
    const typed = `look:\n\n<a>x</a> https://github.com/o/r/pull/7 ${NOT_AN_ORDER}\n&gt; one\n&gt;\n&gt;   two\n\nand &gt; this`;
    expect(under(`<p>${typed}</p>`)).toBe('one\n\n  two');
    expect(under('<p><a>x</a>\n&gt; one</p>')).toBe('one');
    expect(under('<p><b>see</b> <a>x</a>\n&gt; one</p>')).toBe('');
    expect(under('<p>see <a>x</a>\n&gt; one</p>')).toBe('');
    expect(under('<p><a>x</a> is what I mean, but the docs say:\n&gt; one</p>')).toBe('');
    expect(under('<p><a>x</a>\nno quote</p>')).toBe('');
  });

  it('are not a quote of something else under a line that goes on in words', () => {
    expect(under('<p><a>x</a> is what I mean, but the docs say:</p><blockquote>one</blockquote>')).toBe('');
  });

  it('are none when it is named in a sentence, heads no quote or was not pressed at all', () => {
    expect(under('<p>see <a>x</a></p><blockquote>one</blockquote>')).toBe('');
    expect(under('<p>before</p><p><a>x</a></p><p>after</p>')).toBe('');
    expect(under(`${'<div>'.repeat(9)}<a>x</a>${'</div>'.repeat(9)}`)).toBe('');
    expect(quotedUnder(undefined)).toBe('');
  });

  it('are read as far as a quote is long', () => {
    expect(under(`<p><a>x</a></p><blockquote>${'<p>word</p>'.repeat(4_000)}</blockquote>`).length).toBeLessThanOrEqual(
      8_000,
    );
  });
});

describe('the words a place was pressed with', () => {
  const pull = { owner: 'octo', name: 'demo', number: 7 };
  const lines = { path: 'src/a.ts', line: 3, endLine: 4 };

  it('belong to those lines of that side alone, until it is pressed without words', () => {
    notePressed({ ...pull, at: lines }, 'one two');
    expect(wordsPressed({ ...pull, owner: 'Octo', at: lines })).toBe('one two');
    expect(wordsPressed({ ...pull, at: { ...lines, side: 'left' } })).toBeUndefined();
    expect(wordsPressed({ ...pull, number: 8, at: lines })).toBeUndefined();
    notePressed({ ...pull, at: lines }, '');
    expect(wordsPressed({ ...pull, at: lines })).toBeUndefined();
  });

  it('are none for a pull request, a file or a comment', () => {
    for (const at of [undefined, { path: 'src/a.ts' }, { comment: 'issuecomment-1' }]) {
      notePressed({ ...pull, at }, 'one two');
      expect(wordsPressed({ ...pull, at })).toBeUndefined();
    }
  });

  it('are remembered for the last fifty places', () => {
    for (let line = 1; line <= 51; line += 1) notePressed({ ...pull, at: { path: 'src/a.ts', line } }, 'one two');
    expect(wordsPressed({ ...pull, at: { path: 'src/a.ts', line: 1 } })).toBeUndefined();
    expect(wordsPressed({ ...pull, at: { path: 'src/a.ts', line: 2 } })).toBe('one two');
  });
});

describe('whether the lines still hold the quote', () => {
  const rows: readonly (readonly [string, readonly string[], string, boolean])[] = [
    ['the same line', ['  return high ?? tide;'], 'return high ?? tide;', true],
    ['one of several lines', ['const a = 1;'], 'const old = 7;\nconst a = 1;', true],
    ['signs that Markdown took away', ['const all = **deep** * _low_;'], 'const all = deep * low;', true],
    ['a part of a line', ['return high ?? tide; // the last one stands'], 'the last one', true],
    ['other words', ['keep(14, "the wall is dry");'], 'return high ?? tide;', false],
    ['one common word is not enough', ['return dry;'], 'return high tide low;', false],
    ['brackets and single words say nothing', ['keep(14);'], '}\nelse', true],
    ['an empty quote', ['keep(14);'], '', true],
  ];
  for (const [name, lines, quoted, there] of rows)
    it(`${name}: ${there ? 'there' : 'gone'}`, () => expect(stillThere(lines, quoted)).toBe(there));
});
