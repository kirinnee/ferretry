/** Words YAML drops without a word (`#T3 …` outside quotes): named with their line; everything a person means as a comment, and every quoted or block text, stands. */
import { describe, expect, test } from 'bun:test';
import { lostWordsIn } from '../../src/yaml-lost-words.ts';
import { readConfigText } from '../../src/yaml-text.ts';

const lost = (text: string): string | undefined => lostWordsIn(text);

describe('words a YAML file would lose', () => {
  test('YAML really drops them, and says nothing', () => {
    const read = readConfigText('premise: see #T3 for the rules\n');
    expect(read.ok && read.read.value).toEqual({ premise: 'see' });
  });

  test.each([
    ['after a value', 'title: ok\npremise: see #T3 for the rules\n', 2, '#T3'],
    ['in small letters', 'premise: see #t3 for the rules\n', 1, '#t3'],
    ['as the whole value', 'topic: #T3\n', 1, '#T3'],
    ['in a list', 'steps:\n  - #T3 is read first\n', 2, '#T3'],
    ['of another kind', 'premise: fixed in #12 already\n', 1, '#12'],
    ['further back in a lost comment', 'premise: fix this # and #T3 too\n', 1, '#T3'],
    ['on a line of its own, where a long text goes on', 'premise: a long text\n  #T3 goes on here\n', 2, '#T3'],
    ['behind quoted words', 'title: "fine" #T3\n', 1, '#T3'],
    ['in a flow list', 'options: [one, #T3\n  two]\n', 1, '#T3'],
    ['with Windows line ends', 'title: ok\r\npremise: see #T3 now\r\n', 2, '#T3'],
  ])('%s are named with their line and the cure', (_, text, line, word) => {
    const said = lost(text);
    expect(said).toStartWith(`line ${String(line)}: YAML reads ${word} as a comment`);
    expect(said).toContain('Put the text in quotes, or under a | line.');
    expect(said).toContain('Nothing was written.');
  });

  test.each([
    ['a real comment behind a value', 'premise: see # the rules\n'],
    ['a real comment on its own line', '# T3 as one document\n#no space, on its own line\n#12 too\ntitle: x\n'],
    ['quoted words', 'a: "see #T3 now"\nb: \'see #T3 now\'\n'],
    ['a block of text', 'premise: |\n  see #T3 now\n  #T4 begins a line\nnext: >\n  and #T5\n'],
    ['a # inside a word', 'link: https://example.test/a#T3\nname: C#T3\n'],
    ['JSON', '{"premise": "see #T3 now", "n": [1, "#T4"]}'],
    ['an empty file', ''],
    ['a rule of dashes', 'a: 1\n#-----\nb: 2 ##\n'],
  ])('%s stands', (_, text) => {
    expect(lost(text)).toBeUndefined();
  });

  test('only the first is said, and a very long word is cut', () => {
    expect(lost('a: x #T1\nb: y #T2\n')).toStartWith('line 1:');
    expect((lost(`a: x #${'y'.repeat(500)}\n`) ?? '').length).toBeLessThan(250);
  });
});
