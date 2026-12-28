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

  test('names each field of an item as the owner sees it', () => {
    for (const [field, name] of [
      ['need', 'What I need from you'],
      ['about', 'What this is about'],
      ['basis', 'Based on'],
      ['context', 'Context'],
      ['where', 'Where we are'],
      ['after', 'What happens after your answer'],
    ])
      expect(WRITING_GUIDE).toContain(`- \`${field}\`, "${name}": `);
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

describe('the guide to pages: tabs, links and what a page draws', () => {
  test('teaches subtabs the way the topic grouping reads them', () => {
    expect(WRITING_GUIDE).toContain(
      'title them `Plan`, `Plan / Costs`, `Plan / Risks` (a slash with a space on both sides)',
    );
    expect(WRITING_GUIDE).toContain('A page of a topic may hold pages below it, one level: title them');
    expect(WRITING_GUIDE).toContain("never for one lone page. An item's own tabs stay flat.");
  });

  test('keeps a link in its sentence, with words that say where it goes', () => {
    expect(WRITING_GUIDE).toContain('A link stands in the sentence that needs it');
    expect(WRITING_GUIDE).toContain('never a "Links" tab or a list at the end');
    expect(WRITING_GUIDE).toContain('`fy render guide references`');
  });

  test('teaches the parts a page draws, and the ones it shows as plain text', () => {
    for (const drawn of [
      '`mermaid`',
      '`chart`',
      '`filetree`',
      '`terminal`',
      '`tierlist`',
      '`alignment`',
      '`editor`',
      '`svg`',
    ])
      expect(WRITING_GUIDE).toContain(drawn);
    expect(WRITING_GUIDE).toContain('A page draws those');
    expect(WRITING_GUIDE).toContain(
      'It does not draw a picture or video named by `src:`, a `map`, `html` with script, a `task` pointer, `animation`, `:::tabs`, a Markdown image or raw HTML: they show as plain text.',
    );
  });
});

describe('the guide holds a writer to what it knows', () => {
  test('forbids unmarked sums and guesses, and prefers one table less', () => {
    expect(WRITING_GUIDE).toContain(
      'Only what you know: no sums or guesses of your own unless you mark them; one table less rather than one more.',
    );
  });
});
