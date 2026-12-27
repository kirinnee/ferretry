import { describe, expect, test } from 'bun:test';
import { WRITING_GUIDE } from '../../../cli/lib/guide.ts';
import { MAX_ITEM_CONTEXT } from '../../../contract/v2/index.ts';

describe('the guide to writing for the owner', () => {
  test('says what a context tells, with a bad example and a good one that would be taken', () => {
    const [bad, good] = [...WRITING_GUIDE.matchAll(/ {2}context: "([^"]+)"/gu)].map(match => match[1] as string);
    expect(bad).toContain('P95');
    const sentences = (good as string).split(/(?<=\.)\s/u);
    expect(sentences.length).toBeGreaterThanOrEqual(2);
    expect(sentences.length).toBeLessThanOrEqual(5);
    expect((good as string).length).toBeLessThanOrEqual(MAX_ITEM_CONTEXT);
    expect(WRITING_GUIDE).toContain(`at most ${String(MAX_ITEM_CONTEXT)} characters`);
  });

  test('names the card each part of an item lands on, as the owner sees it', () => {
    for (const [part, card] of [
      ['need', 'What I need from you'],
      ['about', 'What this is about'],
      ['basis', 'Based on'],
      ['context', 'Context'],
      ['where', 'Where we are'],
      ['after', 'What happens after your answer'],
    ])
      expect(WRITING_GUIDE).toContain(`- \`${part}\`, "${card}": `);
  });

  test('says how a page is laid out and what goes where', () => {
    for (const words of [
      '**The answer first.**',
      '**One page, one purpose.**',
      '**Headings that say something.**',
      '**Nothing twice.**',
      '**Old text goes out.**',
      'read all of its pages, then write the whole anew',
      'They never go out.',
      'In the item itself: what they need to answer now.',
      'On a page of a topic: what stays true after this question is answered.',
      'at most 4 columns, and 3 when the cells hold words',
      'in at most 90 characters',
    ])
      expect(WRITING_GUIDE).toContain(words);
  });
});
