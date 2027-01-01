import { describe, expect, test } from 'bun:test';
import {
  allowsKnown,
  readYesKey,
  SIGNED_FIRST_WORDS,
  type SignedWords,
  signedChallenge,
  signedList,
  yesKeyMark,
  yesKeyText,
  yesWords,
} from '../../../contract/index.ts';
import { ownerPasskey, PAGE } from '../../support/owner-passkey.ts';

const words: SignedWords = {
  for: 'run',
  worker: 'w1',
  number: 'n1',
  name: 'office-box',
  user: 'deploy',
  reaches: 'office network',
  ferret: 'f1',
  minutes: 60,
  why: 'look',
};

describe('what the owner signs', () => {
  test('begins with the first words in clear and is longer than any challenge of a daemon', async () => {
    const challenge = await signedChallenge(words);
    expect(new TextDecoder().decode(challenge.subarray(0, SIGNED_FIRST_WORDS.length))).toBe(SIGNED_FIRST_WORDS);
    expect(challenge.length).toBe(SIGNED_FIRST_WORDS.length + 32);
  });

  test('no field can end inside another, and a yes to run is never a change of the line', () => {
    const list = (over: Partial<Extract<SignedWords, { for: 'run' }>>) =>
      signedList({ ...words, ...over } as SignedWords);
    expect(list({ name: 'a","b', user: 'c' })).not.toBe(list({ name: 'a', user: 'b","c' }));
    expect(list({ reaches: 'x', ferret: 'y' })).not.toBe(list({ reaches: 'xy', ferret: '' }));
    const { ferret: _f, minutes: _m, why: _w, ...own } = words as Extract<SignedWords, { for: 'run' }>;
    expect(JSON.parse(signedList({ ...own, for: 'reaches', next: 'x' }))[0]).toBe('reaches');
    expect(JSON.parse(signedList(words))[0]).toBe('run');
  });
});

describe('what a yes allows', () => {
  const { for: _for, ferret, minutes, why, ...own } = words as Extract<SignedWords, { for: 'run' }>;
  const asked = { ferret, minutes, why };

  test('is signed as a list: another list is another yes, and one without a list is for commands as ever', () => {
    expect(yesWords(own, asked)).toEqual(words);
    const all = signedList(yesWords(own, { ...asked, allows: ['run', 'terminal'] }));
    expect(JSON.parse(all)).toEqual(['use', ...JSON.parse(signedList(words)).slice(1), ['run', 'terminal']]);
    const others = [
      asked,
      { ...asked, allows: ['run'] as const },
      { ...asked, allows: ['run', 'terminal', 'page'] as const },
    ];
    for (const other of others) expect(signedList(yesWords(own, other))).not.toBe(all);
  });

  test('is written one way: each name once, in one order, and none this version does not know', () => {
    expect(allowsKnown(['page', 'sudo', 'run', 'page'])).toEqual(['run', 'page']);
  });
});

describe('the key as a word', () => {
  test('goes through the command line and comes back the same', async () => {
    const { key, text } = await ownerPasskey();
    expect(text).toMatch(/^fyk1_[A-Za-z0-9_-]+$/u);
    expect(readYesKey(` ${text}\n`)).toEqual(key);
  });

  test('its short form is the same for the same key and another for another', async () => {
    const [one, two] = [await ownerPasskey(), await ownerPasskey()];
    expect(await yesKeyMark(one.key)).toMatch(/^[0-9A-F]{4}( [0-9A-F]{4}){3}$/u);
    expect(await yesKeyMark(readYesKey(one.text) ?? two.key)).toBe(await yesKeyMark(one.key));
    expect(await yesKeyMark(one.key)).not.toBe(await yesKeyMark(two.key));
    expect(await yesKeyMark({ ...one.key, origin: 'https://other.example' })).not.toBe(await yesKeyMark(one.key));
  });

  test('a word that is no key is nothing', async () => {
    const { key } = await ownerPasskey();
    for (const text of [
      '',
      'fyk1_',
      'fyk1_!!',
      yesKeyText(key).slice(0, -5),
      yesKeyText(key).replace('fyk1_', 'fyk2_'),
      yesKeyText({ ...key, origin: `${PAGE}/path` }),
      yesKeyText({ ...key, algorithm: -37 as never }),
      `fyk1_${'A'.repeat(3_000)}`,
    ])
      expect(readYesKey(text)).toBeUndefined();
  });
});
