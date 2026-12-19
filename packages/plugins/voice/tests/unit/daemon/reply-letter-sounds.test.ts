import { describe, expect, test } from 'bun:test';
import { soundsFromLetters } from '../../../daemon/lib/reply/letter-sounds.ts';

describe('the sounds of a word no lexicon has, from its letters', () => {
  test('common spellings give the lexicon’s own sounds', () => {
    expect(soundsFromLetters('cake')).toBe('k ˈ A k');
    expect(soundsFromLetters('meet')).toBe('m ˈ i t');
    expect(soundsFromLetters('ship')).toBe('ʃ ˈ ɪ p');
    expect(soundsFromLetters('nation')).toBe('n ˈ A ʃ ə n');
    expect(soundsFromLetters('little')).toBe('l ˈ ɪ t ᵊ l');
    expect(soundsFromLetters('notes')).toBe('n ˈ O t s');
  });

  test('a name is given sounds Parakeet heard as the name (measured, Kokoro then Parakeet)', () => {
    // Heard "Kubernetes", "Vercel", "Zustand" and "Hetzner" from exactly these sounds.
    expect(soundsFromLetters('kubernetes')).toBe('k ˈ u b ə ɹ n i t s');
    expect(soundsFromLetters('vercel')).not.toBe('');
    expect(soundsFromLetters('zustand')).not.toBe('');
  });

  test('the first vowel is stressed and later short vowels are a schwa', () => {
    expect(soundsFromLetters('lemon')).toBe('l ˈ ɛ m ə n');
    expect(soundsFromLetters('postgres')).toBe('p ˈ ɑ s t ɡ ɹ ə z');
  });

  test('every letter a–z alone, and after any other letter, has sounds (the rule table has no gap)', () => {
    for (const letter of 'abcdefghijklmnopqrstuvwxyz') {
      expect(soundsFromLetters(letter).length).toBeGreaterThan(0);
      for (const other of 'bcdfghjklmnpqrstvwxz') expect(soundsFromLetters(`${other}${letter}${other}`)).not.toBe('');
    }
  });

  test('total: anything that is not a–z is ignored, and a word with no such letter has no sounds', () => {
    expect(soundsFromLetters('')).toBe('');
    expect(soundsFromLetters('日本')).toBe('');
    expect(soundsFromLetters('Cake!')).toBe('k ˈ A k');
    for (const word of ['q', 'xyzzy', 'aeiou', 'bcdfg', 'eeeee', 'tchtch'])
      expect(soundsFromLetters(word).length).toBeGreaterThan(0);
  });
});
