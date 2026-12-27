import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

/**
 * THE WORDS ASKS GIVES A LEAD FERRET (`instructions/*.md`): one text for
 * the chat where the agenda is off, one for how the owner is written to, one for a notice. Each speaks of its own thing only; the text about
 * the agenda is the Agenda plugin's. What a ferret gets of them in each
 * combination of plugins, and how long all of it is, is held in `scripts/gen/tests/ferret-texts.test.ts`.
 */
const textOf = (name: string): string =>
  readFileSync(new URL(`../../instructions/${name}.md`, import.meta.url), 'utf8');
const CHAT = textOf('chat');
const WRITING = textOf('writing');

describe('the Asks instructions', () => {
  test('are for leads only, and each is given only where what it speaks of runs', () => {
    expect(
      manifest.instructions?.map((entry): unknown => [entry.id, entry.text.slice('instructions/'.length), entry.when]),
    ).toEqual([
      ['asks', 'chat.md', { role: 'lead', withoutPlugin: 'agenda' }],
      ['writing', 'writing.md', { role: 'lead' }],
      ['notify', 'notify.md', { role: 'lead', background: false, withoutPlugin: 'agenda' }],
      ['background', 'background.md', { role: 'lead', background: true }],
    ]);
  });

  test('with the agenda off the owner reads the chat', () => {
    expect(CHAT).toContain('## The owner reads this chat');
    expect(CHAT).not.toMatch(/agenda|\bitem|\bfy\b/iu);
  });

  test("none of them speaks of a topic: those words are the Topics plugin's", () => {
    for (const text of [CHAT, WRITING]) expect(text).not.toMatch(/topic/iu);
  });

  test('everything for the owner is rewritten from scratch, but for their own orders', () => {
    expect(WRITING).toContain('as if it were written today');
    expect(WRITING).toContain('One exception: the orders of the owner keep their exact words');
  });
});
