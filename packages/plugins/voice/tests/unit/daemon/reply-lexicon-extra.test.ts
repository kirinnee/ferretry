import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXTRA_WORDS } from '../../../daemon/lib/reply/extra-words.ts';
import { extraLexicon, parseLexicon, soundsFromStem } from '../../../daemon/lib/reply/lexicon-extra.ts';
import { lexiconWithExtras } from '../../../daemon/worker/reply-lexicon.ts';

/** A few real lines of the pinned `lexicon-us-en.txt`, in its own spelling of sounds. */
const BASE = [
  'open ˈ O p ᵊ n',
  'request ɹ ə k w ˈ ɛ s t',
  'refactor ɹ i f ˈ æ k t ə ɹ',
  'repo ɹ ˈ i p O',
  'push p ˈ ʊ ʃ',
  'plan p l ˈ æ n',
  'carry k ˈ æ ɹ i',
  'git ɡ ˈ ɪ t',
  'hub h ˈ ʌ b',
  'opening ˈ O p ᵊ n ɪ ŋ',
].join('\n');

describe('the words Kokoro lacks, spoken from the words it has', () => {
  const lexicon = parseLexicon(BASE);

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

  test('a word with no stem in the lexicon is not made up', () => {
    expect(soundsFromStem('zzyxed', lexicon)).toBeUndefined();
    expect(soundsFromStem('kubernetes', lexicon)).toBeUndefined();
  });

  test('the second lexicon holds only what the first lacks, once, and a name made of two words', () => {
    const lines = extraLexicon(BASE, ['opened', 'opening', 'opened', 'zzyxed', 'requests']).split('\n').filter(Boolean);
    expect(lines).toContain('opened ˈ O p ᵊ n d');
    expect(lines).toContain('requests ɹ ə k w ˈ ɛ s t s');
    expect(lines.filter(line => line.startsWith('opened '))).toHaveLength(1);
    expect(lines.some(line => line.startsWith('opening '))).toBe(false);
    expect(lines.some(line => line.startsWith('zzyxed '))).toBe(false);
    expect(lines).toContain('github ɡ ˈ ɪ t h ˌ ʌ b');
  });

  test('nothing to add is no file at all', () => {
    expect(extraLexicon('open ˈ O p ᵊ n\nopening ˈ O p ᵊ n ɪ ŋ', ['opening'])).toBe('');
  });

  test('the shipped list is lowercase words, once each, and has the words an agent says every day', () => {
    expect(new Set(EXTRA_WORDS).size).toBe(EXTRA_WORDS.length);
    for (const word of EXTRA_WORDS) expect(word).toMatch(/^[a-z]{4,}$/);
    for (const word of ['opened', 'requests', 'refactored', 'deployed', 'configured', 'repos'])
      expect(EXTRA_WORDS).toContain(word);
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

  test('names the pinned lexicon and a second file beside it, written from the first', async () => {
    await inFolder(async dir => {
      const path = join(dir, 'lexicon');
      await writeFile(path, BASE);
      const setting = await lexiconWithExtras(path, ['opened', 'requests']);
      expect(setting).toBe(`${path},${path}-extra`);
      const extra = await readFile(`${path}-extra`, 'utf8');
      expect(extra).toContain('opened ˈ O p ᵊ n d\n');
      expect(extra).toContain('requests ɹ ə k w ˈ ɛ s t s\n');
    });
  });

  test('a stale second file is replaced, never kept', async () => {
    await inFolder(async dir => {
      const path = join(dir, 'lexicon');
      await writeFile(path, BASE);
      await writeFile(`${path}-extra`, 'opened WRONG\n');
      await lexiconWithExtras(path, ['opened']);
      const extra = await readFile(`${path}-extra`, 'utf8');
      expect(extra).toContain('opened ˈ O p ᵊ n d\n');
      expect(extra).not.toContain('WRONG');
    });
  });

  test('falls back to the pinned lexicon alone when nothing can be added or written', async () => {
    await inFolder(async dir => {
      const path = join(dir, 'lexicon');
      await writeFile(path, 'open ˈ O p ᵊ n');
      expect(await lexiconWithExtras(path, ['zzyxed'])).toBe(path);
      expect(await lexiconWithExtras(join(dir, 'missing'), ['opened'])).toBe(join(dir, 'missing'));
      // A comma in the folder name would split the setting wrongly.
      const odd = join(dir, 'a,b');
      expect(await lexiconWithExtras(odd, ['opened'])).toBe(odd);
    });
  });
});
