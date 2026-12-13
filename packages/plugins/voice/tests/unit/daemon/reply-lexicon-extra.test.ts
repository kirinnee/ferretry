import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseLexicon,
  phonemeWords,
  soundsFromStem,
  soundsOf,
  speakableText,
} from '../../../daemon/lib/reply/lexicon-extra.ts';
import { soundsFromLetters } from '../../../daemon/lib/reply/letter-sounds.ts';
import { replyLexicon } from '../../../daemon/worker/reply-lexicon.ts';

/** A few real lines of the pinned `lexicon-us-en.txt`, in its own spelling of sounds. */
const BASE = [
  'i ˈ I',
  'a A',
  'p p ˈ i',
  'r ˈ ɑ ɹ',
  'k k ˈ A',
  's ˈ ɛ s',
  'v v ˈ i',
  'two t ˈ u',
  'it ɪ t',
  "it's ɪ t s",
  'the ð i',
  'cafe k æ f ˈ A',
  'open ˈ O p ᵊ n',
  'request ɹ ə k w ˈ ɛ s t',
  'refactor ɹ i f ˈ æ k t ə ɹ',
  'repo ɹ ˈ i p O',
  'push p ˈ ʊ ʃ',
  'plan p l ˈ æ n',
  'carry k ˈ æ ɹ i',
  'git ɡ ˈ ɪ t',
  'hub h ˈ ʌ b',
  'cube k j ˈ u b',
  'control k ə n t ɹ ˈ O l',
  'opening ˈ O p ᵊ n ɪ ŋ',
].join('\n');

/** The model's sounds file, as `tokens` spells it: `sound id` lines, one of them the space. */
const TOKENS = [
  '  16',
  'ˈ 156',
  'ˌ 157',
  'A 24',
  'I 25',
  'O 31',
  ...[...'abdefhijklmnpstuvwzæɑəɛɜɪʃʊʌᵊᵻŋɹɡ'].map((s, i) => `${s} ${60 + i}`),
].join('\n');

const lexicon = parseLexicon(BASE);
const channel = phonemeWords(TOKENS, lexicon);
/** The sounds a rewritten word stands for, read back through the made-up words. */
const soundsIn = (word: string): string => {
  const sound = new Map([...channel.wordFor].map(([s, name]) => [name, s]));
  return word
    .split('-')
    .map(name => sound.get(name) ?? `?${name}`)
    .join(' ');
};

describe('the words Kokoro lacks, spoken from the words it has', () => {
  test('an ending is added to the stem: -s, -ed and -ing, with the sound the stem calls for', () => {
    expect(soundsFromStem('opened', lexicon)).toBe('ˈ O p ᵊ n d');
    expect(soundsFromStem('requests', lexicon)).toBe('ɹ ə k w ˈ ɛ s t s');
    expect(soundsFromStem('requested', lexicon)).toBe('ɹ ə k w ˈ ɛ s t ᵻ d');
    expect(soundsFromStem('repos', lexicon)).toBe('ɹ ˈ i p O z');
    expect(soundsFromStem('pushes', lexicon)).toBe('p ˈ ʊ ʃ ᵻ z');
    expect(soundsFromStem('pushed', lexicon)).toBe('p ˈ ʊ ʃ t');
    expect(soundsFromStem('refactoring', lexicon)).toBe('ɹ i f ˈ æ k t ə ɹ ɪ ŋ');
  });

  test('a spelling change is undone: carries, planned, planning', () => {
    expect(soundsFromStem('carries', lexicon)).toBe('k ˈ æ ɹ i z');
    expect(soundsFromStem('planned', lexicon)).toBe('p l ˈ æ n d');
    expect(soundsFromStem('planning', lexicon)).toBe('p l ˈ æ n ɪ ŋ');
  });

  test('a word with no stem is not given one', () => {
    expect(soundsFromStem('kubernetes', lexicon)).toBeUndefined();
  });

  test('every word has sounds: the lexicon, then a stem, then words it is made of, then its letters', () => {
    expect(soundsOf('open', lexicon)).toBe('ˈ O p ᵊ n');
    expect(soundsOf('opened', lexicon)).toBe('ˈ O p ᵊ n d');
    expect(soundsOf('github', lexicon)).toBe('ɡ ˈ ɪ t h ˌ ʌ b');
    expect(soundsOf('kubectl', lexicon)).toBe('k j ˈ u b k ə n t ɹ ˌ O l');
    expect(soundsOf("repo's", lexicon)).toBe('ɹ ˈ i p O z');
    expect(soundsOf('kubernetes', lexicon)).toBe(soundsFromLetters('kubernetes'));
    expect(soundsOf('kubernetes', lexicon)).not.toBe('');
  });
});

describe('the made-up words that carry sounds to sherpa', () => {
  test('one per sound the model has (the space is not one), in `word sound` lines', () => {
    expect(channel.wordFor.size).toBe(TOKENS.split('\n').length - 1);
    expect(channel.wordFor.has(' ')).toBe(false);
    for (const [sound, name] of channel.wordFor) {
      expect(name).toMatch(/^[a-z]+$/);
      expect(channel.lines).toContain(`${name} ${sound}\n`);
    }
  });

  test('never a word the lexicon already has: the next prefix is taken instead', () => {
    const taken = parseLexicon(`${BASE}\nzqxaa z`);
    const moved = phonemeWords(TOKENS, taken);
    for (const name of moved.wordFor.values()) expect(taken.has(name)).toBe(false);
    expect([...moved.wordFor.values()].every(name => name.startsWith('zqy'))).toBe(true);
  });

  test('when the base lexicon has a word under every prefix, there is no channel: no lines, no words', () => {
    const everyPrefix = parseLexicon([BASE, ...[...'xyzwvq'].map(third => `zq${third}aa z`)].join('\n'));
    const none = phonemeWords(TOKENS, everyPrefix);
    expect(none.lines).toBe('');
    expect(none.wordFor.size).toBe(0);
  });
});

describe('a line as sherpa can say every word of it', () => {
  test('words the lexicon has are kept as they are; a missing one becomes its sounds, joined by hyphens', () => {
    const line = speakableText('I opened the repo.', lexicon, channel);
    const words = line.text.split(' ');
    expect(words[0]).toBe('I');
    expect(soundsIn(words[1] ?? '')).toBe('ˈ O p ᵊ n d');
    expect(words.slice(2)).toEqual(['the', 'repo.']);
    expect(line).toMatchObject({ words: 4, unspoken: 0 });
  });

  test('Kubernetes, which nothing in the lexicon helps with, is said from its letters', () => {
    const line = speakableText('Kubernetes', lexicon, channel);
    expect(soundsIn(line.text)).toBe(soundsFromLetters('kubernetes'));
    expect(line).toMatchObject({ words: 1, unspoken: 0 });
  });

  test('acronyms and words with no vowel are spelled; digits are said one by one', () => {
    expect(speakableText('API', lexicon, channel).text).toBe('a p i');
    expect(speakableText('npm', lexicon, channel).text).toBe('n p m');
    expect(speakableText('v2', lexicon, channel).text).toBe('v two');
  });

  test('what sherpa would read as part of a word is taken off: brackets, quotes, a curly apostrophe, an accent', () => {
    expect(speakableText('(it) "it" it’s café', lexicon, channel).text).toBe("it it it's cafe");
  });

  test('a hyphenated word keeps its hyphens, each part said', () => {
    const line = speakableText('git-opened', lexicon, channel);
    const [first, ...rest] = line.text.split('-');
    expect(first).toBe('git');
    expect(soundsIn(rest.join('-'))).toBe('ˈ O p ᵊ n d');
  });

  test('a line of nothing Kokoro can say is no words, counted, and keeps no stray punctuation', () => {
    expect(speakableText('日本。', lexicon, channel)).toEqual({ text: '', words: 0, unspoken: 1 });
    expect(speakableText('🙂 ... !', lexicon, channel)).toEqual({ text: '', words: 0, unspoken: 0 });
    expect(speakableText('', lexicon, channel)).toEqual({ text: '', words: 0, unspoken: 0 });
    // A sentence of nothing said is dropped with its full stop; the next one keeps its own.
    expect(speakableText('日本. It.', lexicon, channel)).toEqual({ text: 'It.', words: 1, unspoken: 1 });
  });

  test('with no made-up words (the second lexicon could not be written) a missing word is spelled, never skipped', () => {
    expect(speakableText('I opened it', lexicon).text).toBe('I o p e n e d it');
  });
});

describe('the lexicon the reply voice loads with', () => {
  async function inFolder<T>(body: (dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), 'reply-lexicon-'));
    try {
      return await body(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  test('names the pinned lexicon and a second file beside it of the made-up words, and holds the first', async () => {
    await inFolder(async dir => {
      const path = join(dir, 'lexicon');
      await writeFile(path, BASE);
      await writeFile(join(dir, 'tokens'), TOKENS);
      const loaded = await replyLexicon(path, join(dir, 'tokens'));
      expect(loaded.setting).toBe(`${path},${path}-extra`);
      expect(await readFile(`${path}-extra`, 'utf8')).toBe(channel.lines);
      expect(loaded.lexicon.get('open')).toBe('ˈ O p ᵊ n');
      expect(loaded.channel?.wordFor).toEqual(channel.wordFor);
    });
  });

  test('a stale second file is replaced, never kept', async () => {
    await inFolder(async dir => {
      const path = join(dir, 'lexicon');
      await writeFile(path, BASE);
      await writeFile(join(dir, 'tokens'), TOKENS);
      await writeFile(`${path}-extra`, 'opened WRONG\n');
      await replyLexicon(path, join(dir, 'tokens'));
      expect(await readFile(`${path}-extra`, 'utf8')).not.toContain('WRONG');
    });
  });

  test('no second file without the model’s sounds, or in a folder whose name has a comma: missing words are then spelled', async () => {
    await inFolder(async dir => {
      const path = join(dir, 'lexicon');
      await writeFile(path, BASE);
      const missing = await replyLexicon(path, join(dir, 'no-tokens'));
      expect(missing.setting).toBe(path);
      expect(missing.channel).toBeUndefined();
      const odd = join(dir, 'a,b');
      await writeFile(odd, BASE);
      expect((await replyLexicon(odd, join(dir, 'no-tokens'))).setting).toBe(odd);
    });
  });

  test('a lexicon that cannot be read fails the load: sherpa could not read it either', async () => {
    await inFolder(async dir => {
      await expect(replyLexicon(join(dir, 'missing'), join(dir, 'tokens'))).rejects.toThrow();
    });
  });
});
