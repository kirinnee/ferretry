import { describe, expect, it } from 'bun:test';
import { letterForLetter } from '../../../contract/index.ts';

/** WHAT IS APPROVED IS SHOWN WHOLE: a text still reads as a page, and nothing of it is left out. Made-up words. */

const lines = (...each: string[]): string => each.join('\n');

describe('a text that is approved, letter for letter', () => {
  it('keeps headings, lists, quotes, bold, code and an ordinary table as they are', () => {
    const page = lines(
      '# The shed',
      '',
      '- **Paint** it twice',
      '  - with `moss_green`',
      '1. first',
      '> said *',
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
    expect(letterForLetter('<!-- the peas too -->')).toBe('\\<!-- the peas too -->');
    expect(letterForLetter('[//]: # (the peas too)')).toBe('\\[//]: # (the peas too)');
    expect(letterForLetter('[words](http://garden.example/leek)')).toBe('\\[words](http://garden.example/leek)');
    expect(letterForLetter(lines(':::llm', 'the peas too', ':::'))).toBe(lines('\\:::llm', 'the peas too', '\\:::'));
    expect(letterForLetter('- ::: is said')).toBe('- ::: is said');
    expect(letterForLetter('C:\\*')).toBe('C:\\\\\\*');
  });

  it('shows a character that takes no room by its number, and leaves scripts and emoji that need one alone', () => {
    expect(letterForLetter('two\u200Bwords \u202Eback')).toBe('two\\<U+200B>words \\<U+202E>back');
    expect(letterForLetter(lines('```', 'a\u{E0061}', '```'))).toBe(lines('```', 'a<U+E0061>', '```'));
    expect(letterForLetter('a\u200Db \uFE0F')).toBe('a\\<U+200D>b \\<U+FE0F>');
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
    // An empty line ends the table; a line between texts is no table.
    expect(letterForLetter(lines(...table, '', '1 | 2 | 3', '---', '1 | 2 | 3'))).toBe(
      lines(...table, '', '1 | 2 | 3', '---', '1 | 2 | 3'),
    );
    expect(letterForLetter(lines('> a', '> :-', '> 1 | 2'))).toBe(lines('> a', '> :-', '> 1 \\| 2'));
  });

  it('makes every code block plain code: a word that is no language stands above it', () => {
    for (const word of ['mermaid', 'fy-render', 'terminal', 'filetree', 'tierlist', 'chart', 'ts and the peas too'])
      expect(letterForLetter(lines(`\`\`\`${word}`, '%% the peas too', '```'))).toBe(
        lines(word, '```', '%% the peas too', '```'),
      );
    expect(letterForLetter(lines('~~~ Diff', '-a', '~~~'))).toBe(lines('~~~Diff', '-a', '~~~'));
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
      '**See** [the \\*rain\\*](rain.md#how) or \\[out](https://garden.example)',
    );
    expect(asked).toEqual(['rain.md#how', 'https://garden.example']);
    expect(letterForLetter('[Rain](rain.md "the peas too") `[Rain](rain.md)`', live)).toBe(
      '\\[Rain](rain.md "the peas too") `[Rain](rain.md)`',
    );
    expect(asked).toHaveLength(2);
    // A picture's words stand beside it: they are drawn only where it is not.
    expect(letterForLetter('![two beds](bed.png) ![](bed.png) ![x](other.png)', live)).toBe(
      '![two beds](bed.png) two beds ![](bed.png) !\\[x](other.png)',
    );
    expect(letterForLetter('[Rain](rain.md) ![two beds](bed.png)')).toBe('\\[Rain](rain.md) !\\[two beds](bed.png)');
  });
});
