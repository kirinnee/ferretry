import { describe, expect, test } from 'bun:test';
import {
  ENGINE_HOSTS,
  TINY_FINDER,
  TINY_PACKS,
  tinyHeard,
  TinyLanguageSchema,
  tinyLanguageOf,
  tinyPackFor,
} from '../../../contract/index.ts';

describe('the packs of TinyASR', () => {
  test('every language is heard by exactly one pack, English by the one that was measured best', () => {
    for (const language of TinyLanguageSchema.options)
      expect(TINY_PACKS.filter(pack => pack.languages.includes(language))).toEqual([tinyPackFor(language)]);
    expect(tinyPackFor('en').id).toBe('en-ru-uk');
    expect(tinyPackFor('es').id).toBe('en-es-it-pt');
    expect(tinyPackFor('de').id).toBe('fr-de');
  });

  test('every file is named by one commit of the page it comes from, on a host Install may reach', () => {
    for (const { url, sha256 } of [...TINY_PACKS, TINY_FINDER]) {
      expect(url).toMatch(/\/resolve\/[0-9a-f]{40}\/models\//u);
      expect(ENGINE_HOSTS as readonly string[]).toContain(new URL(url).hostname);
      expect(sha256).toMatch(/^[0-9a-f]{64}$/u);
    }
  });

  test.each([
    ['en-GB', 'en'],
    ['DE', 'de'],
    ['pt-BR', 'pt'],
    ['ja-JP', undefined],
    ['', undefined],
  ])("a device's language %s is %s", (tag, language) => {
    expect(tinyLanguageOf(tag)).toBe(language as ReturnType<typeof tinyLanguageOf>);
  });
});

describe('asking TinyASR', () => {
  const asking = (answers: Record<number, readonly string[]>) => {
    const asked: number[] = [];
    const words = tinyHeard(search => {
      asked.push(search);
      return answers[search] ?? [];
    });
    return { asked, words };
  };
  test('wide is enough when it wrote something', () => {
    expect(asking({ 4: ['stop'], 1: ['up'] })).toEqual({ asked: [4], words: ['stop'] });
  });
  test('narrow is asked only where wide wrote nothing', () => {
    expect(asking({ 1: ['up'] })).toEqual({ asked: [4, 1], words: ['up'] });
  });
  test('where both write nothing the answer is empty', () => {
    expect(asking({})).toEqual({ asked: [4, 1], words: [] });
  });
});
