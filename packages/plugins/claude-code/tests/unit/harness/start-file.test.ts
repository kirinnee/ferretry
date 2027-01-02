import { describe, expect, test } from 'bun:test';
import { ownPartScript, withoutOwnParts } from '../../../daemon/lib/harness/start-file.ts';

/** The oldest wording of all: two functions and nothing else, for any folder. */
const first = (folder: string): string =>
  `function pkill { '${folder}/pkill' "$@"; }\nfunction killall { '${folder}/killall' "$@"; }\n`;
const marked = (text: string): string => `: ferretry own-kill begin\n${text}: ferretry own-kill end\n`;

describe('our parts taken out of a start file', () => {
  test('every copy goes, whatever its folder, and the lines between them stay in their order', () => {
    const grown = `export A=1\n${first('/home/a/own')}${first("/it'\\''s/own")}export B=2\n${marked(first('/x'))}\nexport C=3`;
    expect(withoutOwnParts(grown)).toBe('export A=1\nexport B=2\n\nexport C=3');
  });

  test('a file with nothing of ours is the same text, also an empty one', () => {
    for (const text of ['', '\n', 'export A=1', "function pkill { echo mine; }\nexport PATH='/x'\n"])
      expect(withoutOwnParts(text)).toBe(text);
  });

  test('a text that only begins like ours, or a part without its last line, is left alone', () => {
    const changed = first('/home/a/own').replace('"$@"; }\n', '"$@"; echo mine; }\n');
    const cut = first('/home/a/own').split('\n')[0] ?? '';
    for (const text of [changed, cut, `${cut}\nexport A=1\n`, `: ferretry own-kill begin\nexport A=1\n`])
      expect(withoutOwnParts(text)).toBe(text);
  });
});

test('the script names a file beside that Claude does not read as a start file', () => {
  const [names] = ownPartScript('own-kill', ['echo']);
  expect(names).toContain('t=$f.ferretry-$$');
  expect('sessionstart-hook-1.sh.ferretry-42').not.toMatch(
    /^(setup|sessionstart|cwdchanged|filechanged)-hook-(\d+)\.sh$/u,
  );
});
