import { describe, expect, it } from 'bun:test';
import { letterForLetter } from '../../../contract/index.ts';

/** WHAT IS APPROVED IS SHOWN WHOLE: a text still reads as a page, and nothing of it is left out. Made-up words. */

const lines = (...each: string[]): string => each.join('\n');

describe('a text that is approved, in a view that shows links and task boxes', () => {
  const beside = (text: string): string => letterForLetter(text, { beside: true });

  it('has an outside link with its whole address behind it, and letters in every doubt', () => {
    expect(beside('See [the *bed*](https://garden.example/a?b=1&c=2), or [x](http://b.example).')).toBe(
      'See [the \\*bed\\*](https://garden.example/a?b=1&c=2) (<https://garden.example/a?b=1&c=2>), or [x](http://b.example) (<http://b.example>).',
    );
    expect(beside('[https://a.example/x](https://a.example/x)')).toBe('<https://a.example/x>');
    for (const text of [
      // Its words name an address themselves: it could be another one.
      '[https://a.example](https://b.example)',
      '[www.a.example](https://b.example)',
      '[a.example](https://b.example)',
      '[the page a.example/beds.html](https://b.example)',
      // Not surely one address of the outside web.
      '[a](b.md)',
      '[a](#b)',
      '[a](javascript:b)',
      '[a](https://b.example "and dig")',
      '![a](https://b.example)',
      '\\[a](https://b.example)',
      '[ ](https://b.example)',
    ])
      expect(beside(text), text).toBe(letterForLetter(text));
    expect(beside('`[a](https://b.example)`')).toBe('`[a](https://b.example)`');
    // The name of a file, a number and a short form name no address.
    for (const words of ['docs/board.md', 'use-beds.test.tsx', 'version 4.12', 'e.g. the bed', 'The end.'])
      expect(beside(`[${words}](https://b.example)`), words).toBe(
        `[${words}](https://b.example) (<https://b.example>)`,
      );
  });

  it('has the box of a task as a box', () => {
    expect(beside('- [ ] dig [1]\n  - [x] rake\n* [X] sow')).toBe('- [ ] dig \\[1]\n  - [x] rake\n* [X] sow');
    for (const text of ['- [ ]', '- [y] a', '[x] a', '1. [x] a'])
      expect(beside(text), text).toBe(letterForLetter(text));
  });

  it('leaves a formula by its letters that may hold words nobody sees', () => {
    const sourced = (text: string): string => letterForLetter(text, { beside: true, sourced: true });
    for (const text of ['$x + 100\\%$', '$\\colon x$', '$\\lambda$']) expect(sourced(text), text).toBe(text);
    for (const tex of [
      'x\\phantom{delete the beds}',
      'x\\color{transparent}{delete}',
      'x\\textcolor{white}{delete}',
      'x\\rlap{delete}',
      'x\\mathllap{delete}',
      'x\\smash{delete}',
      '\\def\\x{delete}x',
      'x % delete the beds',
      'x \\\\% delete the beds',
    ])
      expect(sourced(`The bed is $${tex}$ wide.`), tex).toBe(letterForLetter(`The bed is $${tex}$ wide.`));
  });

  it('has neither where nobody asked for it, and a formula only with its source', () => {
    for (const text of ['[a](https://b.example)', '- [x] a', '$x^2$ :spark[3,5]'])
      expect(letterForLetter(text)).toContain('\\');
    expect(beside('$x^2$ :spark[3,5]')).toBe(letterForLetter('$x^2$ :spark[3,5]'));
  });

  it('is read at once, however many signs begin a part that never ends', () => {
    for (const sign of ['[', '$', ':kbd[', '[a](https://', '$a '])
      expect(letterForLetter(sign.repeat(20_000), { beside: true, sourced: true }).length).toBeGreaterThan(20_000);
  });
});

describe('a text that is approved, letter for letter', () => {
  it('keeps headings, lists, quotes, bold, code and an ordinary table as they are', () => {
    const page = lines(
      '# The shed',
      '',
      '- **Paint** it twice',
      '  - with `moss_green`',
      '1. first',
      '> said * twice',
      '',
      '| wall | coats |',
      '|:-----|------:|',
      '| north | 2 |',
      '',
      '```ts',
      'const [a] = <b>;',
      '```',
    );
    expect(letterForLetter(page)).toBe(page);
  });

  it('writes out what a page would leave out', () => {
    expect(letterForLetter('<!-- the peas too -->')).toBe('&lt;!-- the peas too -->');
    expect(letterForLetter('[//]: # (the peas too)')).toBe('\\[//]: # (the peas too)');
    expect(letterForLetter('[words](http://garden.example/leek)')).toBe('\\[words](<http://garden.example/leek>)');
    expect(letterForLetter(lines(':::llm', 'the peas too', ':::'))).toBe(lines('\\:::llm', 'the peas too', '\\:::'));
    expect(letterForLetter('- ::: is said')).toBe('- ::: is said');
    expect(letterForLetter('C:\\*')).toBe('C:\\\\\\*');
  });

  it('shows a dollar sign as the sign it is: a formula would not show its own signs', () => {
    expect(letterForLetter('It is $a_1$, or $HOME.')).toBe('It is \\$a_1\\$, or \\$HOME.');
    expect(letterForLetter('Run `echo $HOME`.')).toBe('Run `echo $HOME`.');
  });

  it('shows a character that takes no room by its number, and leaves scripts and emoji that need one alone', () => {
    expect(letterForLetter('two\u200Bwords \u202Eback')).toBe('two&lt;U+200B>words &lt;U+202E>back');
    expect(letterForLetter(lines('```', 'a\u{E0061}', '```'))).toBe(lines('```', 'a<U+E0061>', '```'));
    expect(letterForLetter('a\u200Db \uFE0F')).toBe('a&lt;U+200D>b &lt;U+FE0F>');
    expect(letterForLetter('1\uFE01 水\uFE03\u200D 🙂\uFE05')).toBe(
      '1&lt;U+FE01> 水&lt;U+FE03>&lt;U+200D> 🙂&lt;U+FE05>',
    );
    for (const kept of ['👨‍👩‍👧 ❤️ 1️⃣ 👍🏽', 'क्‍ष', 'می‌خواهم']) expect(letterForLetter(kept)).toBe(kept);
  });

  it('puts what a row holds beyond its table’s columns into the last cell', () => {
    const table = ['| a | b |', '|---|---|'];
    expect(letterForLetter(lines(...table, '| 1 | 2 | 3 | 4 |', '| 1 \\| x | 2 |'))).toBe(
      lines(...table, '| 1 | 2 \\| 3 \\| 4 |', '| 1 \\\\\\| x | 2 |'),
    );
    // The fewest columns any line named count, so a wider line in between frees no cell.
    expect(letterForLetter(lines(...table, '| - | - | - |', '1 | 2 | 3'))).toBe(
      lines(...table, '| - | - \\| - |', '1 | 2 \\| 3'),
    );
    // Only dashes under a line with a pipe: a table of one column for one reader, so an empty line stands between, whatever is before the pipe.
    expect(letterForLetter(lines('|Steps', '---', 'Paint | and dig'))).toBe(
      lines('|Steps', '', '---', 'Paint | and dig'),
    );
    expect(letterForLetter(lines('\\|', '---', '| c | d |', '|---|---|', '| e | f | g |'))).toBe(
      lines('\\\\\\|', '', '---', '| c | d |', '|---|---|', '| e | f \\| g |'),
    );
    // An empty line ends the table; a line between texts is no table.
    expect(letterForLetter(lines(...table, '', '1 | 2 | 3', '---', '1 | 2 | 3'))).toBe(
      lines(...table, '', '1 | 2 | 3', '', '---', '1 | 2 | 3'),
    );
    expect(letterForLetter(lines('> a', '> :-', '> 1 | 2'))).toBe(lines('> a', '> :-', '> 1 \\| 2'));
  });

  it('gives an address its end, so it takes nothing behind it along', () => {
    for (const [written, page] of [
      ['See https://a.example/`a [w](https://b.example)`', 'See <https://a.example/>`a [w](https://b.example)`'],
      [
        'https://a.example/a<b title="`">[w](https://b.example)`',
        '<https://a.example/a>&lt;b title="`">[w](https://b.example)`',
      ],
      ['https://a.example`<b>![b](https://b.example)`', '<https://a.example>`<b>![b](https://b.example)`'],
      ['https://a.example/a<https://b.example>', '<https://a.example/a>&lt;<https://b.example>>'],
      ['https://a.example/a&amp; or a&#39;', '<https://a.example/a>&amp;amp; or a&amp;#39;'],
      ['(ftp://a.example/x_y).', '(<ftp://a.example/x_y>).'],
      ['https://a.example/(x)?a=1&b=2, and', '<https://a.example/(x)?a=1&b=2>, and'],
      ['| https://a.example | b |', '| <https://a.example> | b |'],
      ['www.a.example and https:// and `https://a.example`', 'www\\.a.example and https:// and `https://a.example`'],
    ] as const)
      expect(letterForLetter(written)).toBe(page);
  });

  it('keeps slanted words that stand by themselves, and no line or star of a name', () => {
    for (const [written, page] of [
      ['the _old_ hose, *not* this', 'the _old_ hose, *not* this'],
      ['(_two words_). **bold _in_**', '(_two words_). **bold \\_in\\_**'],
      ['_a_b_ and _a <b>_', '\\_a_b\\_ and _a &lt;b>_'],
      [
        '__init__ snake_case _.x_ src/_old_/x _a_x _ a_ *.log*',
        '\\_\\_init\\_\\_ snake_case \\_.x\\_ src/\\_old\\_/x \\_a_x \\_ a\\_ \\*.log\\*',
      ],
    ] as const)
      expect(letterForLetter(written)).toBe(page);
  });

  it('keeps a code span only where every reader sees one', () => {
    // A row of a table is cut at its pipes first; three marks at the front of a line open a block for one of the readers.
    expect(letterForLetter('| `x | [w](https://b.example) ` |')).toBe('| \\`x | \\[w](<https://b.example>) \\` |');
    expect(letterForLetter('- ```a``` b')).toBe('- \\`\\`\\`a\\`\\`\\` b');
    expect(letterForLetter('so ```a``` *`b`*')).toBe('so ```a``` \\*`b`\\*');
  });

  it('writes the number a list was given, and the signs that end or make a heading', () => {
    expect(letterForLetter(lines('1. a', '1. b', '2. c', '   - x', '   1. y', '3. d', '', 'so', '7. e'))).toBe(
      lines('1. a', '1\\. b', '2. c', '   - x', '   1. y', '3. d', '', 'so', '7. e'),
    );
    expect(letterForLetter(lines('# The shed ##', '- # x #', '# C#', 'so', '==='))).toBe(
      lines('# The shed \\##', '- # x \\#', '# C#', 'so', '\\==='),
    );
  });

  it('draws lines that stand far in as the code they are, and never by chance', () => {
    expect(letterForLetter(lines('so', '', '    a <b>', '', '      ~~~', 'then'))).toBe(
      lines('so', '', '~~~~', 'a <b>', '', '  ~~~', '~~~~', 'then'),
    );
    expect(letterForLetter('\ta_*')).toBe(lines('~~~', 'a_*', '~~~'));
    expect(letterForLetter(lines('so', '      a', '-      b', '> \tc', '- d', '', '    e'))).toBe(
      lines('so', '   a', '- b', '> c', '- d', '', '  e'),
    );
    expect(letterForLetter(lines('1. a', '', '\t\t<b>', '', '\t- c'))).toBe(
      lines('1. a', '', '   &lt;b>', '', '   - c'),
    );
    // The line under the list's last one ends it for one of the readers only: what follows is code for neither.
    expect(letterForLetter(lines('1. a', '---', '', '    <b>'))).toBe(lines('1. a', '---', '', '~~~', '<b>', '~~~'));
    expect(letterForLetter(lines('- a', '    - b', '      - c', '    - d', '- e'))).toBe(
      lines('- a', '  - b', '    - c', '  - d', '- e'),
    );
    expect(letterForLetter(lines('-', '', '\t<b>'))).toBe(lines('-', '', '~~~', '<b>', '~~~'));
    expect(letterForLetter(lines('a | b', '-|-', '-', '    <b>'))).toBe(lines('a | b', '-|-', '', '-', '  &lt;b>'));
    expect(letterForLetter(lines('```>      <b>', '```'))).toBe(lines('> &lt;b>', '```', '```'));
  });

  it('makes every code block plain code: a word that is no language stands above it', () => {
    for (const word of ['mermaid', 'fy-render', 'terminal', 'filetree', 'tierlist', 'chart', 'ts and the peas too'])
      expect(letterForLetter(lines(`\`\`\`${word}`, '%% the peas too', '```'))).toBe(
        lines(word, '```', '%% the peas too', '```'),
      );
    expect(letterForLetter(lines('~~~ Diff', '-a', '~~~'))).toBe(lines('~~~Diff', '-a', '~~~'));
    // Under a table the word is a row of it.
    expect(letterForLetter(lines('a | b', '-|-', '```x|y|z', '```'))).toBe(
      lines('a | b', '-|-', 'x|y\\|z', '```', '```'),
    );
    // Not a block: the words behind its marks hold one.
    expect(letterForLetter('```a`b')).toBe('\\`\\`\\`a\\`b');
  });

  it('starts a code block at the edge, so nothing around it ends it before its own last line', () => {
    expect(
      letterForLetter(lines('- dig', '', '  ```sh', '  spade', '    deep', '[//]: # (in it)', '     ````', '[x]: y')),
    ).toBe(lines('- dig', '', '```sh', 'spade', '  deep', '[//]: # (in it)', '```', '\\[x]: y'));
    // A shorter mark, another mark or words behind it end nothing.
    const inner = lines('````', '```', '~~~~', '```` x', '[x]: y');
    expect(letterForLetter(inner)).toBe(inner);
  });

  it('keeps a link or a picture alive only where the caller knows its whole address', () => {
    const asked: string[] = [];
    const live = {
      link: (address: string) => {
        asked.push(address);
        return address.startsWith('rain.md');
      },
      picture: (address: string) => address === 'bed.png',
    };
    expect(letterForLetter('**See** [the *rain*](rain.md#how) or [out](https://garden.example)', live)).toBe(
      '**See** [the \\*rain\\*](rain.md#how) or \\[out](<https://garden.example>)',
    );
    // An address outside is not even asked about.
    expect(asked).toEqual(['rain.md#how']);
    expect(letterForLetter('[Rain](rain.md "the peas too") `[Rain](rain.md)`', live)).toBe(
      '\\[Rain](rain.md "the peas too") `[Rain](rain.md)`',
    );
    expect(asked).toHaveLength(1);
    // A picture's words stand beside it: they are drawn only where it is not.
    expect(letterForLetter('![two beds](bed.png) ![](bed.png) ![x](other.png)', live)).toBe(
      '![two beds](bed.png) two beds ![](bed.png) !\\[x](other.png)',
    );
    expect(letterForLetter('[Rain](rain.md) ![two beds](bed.png)')).toBe('\\[Rain](rain.md) !\\[two beds](bed.png)');
  });
});
