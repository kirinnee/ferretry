import { describe, expect, test } from 'bun:test';
import { WRITING_GUIDE } from '../../../cli/lib/guide.ts';
import { needOf } from '../../../contract/v2/index.ts';
import {
  MAX_OVERVIEW_LABEL,
  MAX_OVERVIEW_LINES,
  MAX_OVERVIEW_MORE,
  MAX_OVERVIEW_TEXT,
} from '../../../contract/v2/item-words.ts';
import { contextTooPoor } from '../../../daemon/lib/topics/context-cold.ts';
import { firstTabProblem } from '../../../daemon/lib/topics/first-tab-words.ts';

describe('the guide to writing for the owner', () => {
  test('says what `now` tells, with a bad example and a good one that would be taken', () => {
    const [bad, good] = [...WRITING_GUIDE.matchAll(/ {2}now: "([^"]+)"/gu)].map(match =>
      (match[1] as string).replaceAll('\\n', '\n'),
    );
    expect(bad).toContain('P95');
    const overview = [{ label: 'Where we are', text: 'Three seconds, down from six. Only the map is left.' }];
    const item = { type: 'choice' as const, title: 'What happens to the map?', overview };
    expect(contextTooPoor({ ...item, now: `${bad}\n\nPick one.` })).toBeDefined();
    expect(contextTooPoor({ ...item, now: good as string })).toBeUndefined();
    expect(firstTabProblem({ now: good as string })).toBeUndefined();
    expect(needOf(good as string)).toBe('Pick what happens to the map.');
  });

  test('names the two fields of an item, and none that is gone', () => {
    expect(WRITING_GUIDE).toContain('- `overview`: up to 3 coloured boxes over everything else');
    // The numbers it names are the ones that hold.
    for (const said of [
      `a label has up to ${String(MAX_OVERVIEW_LABEL)} characters`,
      `a text up to ${String(MAX_OVERVIEW_TEXT)}`,
      `(up to ${String(MAX_OVERVIEW_MORE)} characters)`,
      `up to ${String(MAX_OVERVIEW_LINES)} coloured boxes`,
    ])
      expect(WRITING_GUIDE).toContain(said);
    expect(WRITING_GUIDE).toContain('- `now`: the first tab');
    for (const gone of ['`about`', '`where`', '`need`', '`basis`', '`around`'])
      expect(WRITING_GUIDE).not.toContain(gone);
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
      '`graph`',
      '`sequence`',
      '`state`',
      '`chart`',
      '`filetree`',
      '`terminal`',
      '`tierlist`',
      '`alignment`',
      '`editor`',
      '`animation`',
      '`:::tabs`',
      '`![what it shows](media:bed.png)`',
    ])
      expect(WRITING_GUIDE).toContain(drawn);
    expect(WRITING_GUIDE).toContain('A page draws every part of Durian Markdown, as the chat does');
    expect(WRITING_GUIDE).not.toContain('mermaid');
    expect(WRITING_GUIDE).toContain(
      'It does not draw an `fy-render` block, raw HTML or a picture from the web: they show as plain text.',
    );
  });
});

test('the guide says how a spec gets its yes on an item: shown in a tab, never asked for by the ferret', () => {
  expect(WRITING_GUIDE).toContain('`{id: spec, from-work: spec, task: F12}`');
  expect(WRITING_GUIDE).toContain('you ask for no yes yourself, no "Build it?" either: Approve is that question');
});

describe('the guide holds a writer to what it knows', () => {
  test('forbids unmarked sums and guesses, and prefers one table less', () => {
    expect(WRITING_GUIDE).toContain(
      'Only what you know: no sums or guesses of your own unless you mark them; one table less rather than one more.',
    );
  });
});
