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
const WORK = textOf('work');

describe('the Asks instructions', () => {
  test('are for leads only but for how work goes, and each is given only where what it speaks of runs', () => {
    expect(
      manifest.instructions?.map((entry): unknown => [entry.id, entry.text.slice('instructions/'.length), entry.when]),
    ).toEqual([
      ['asks', 'chat.md', { role: 'lead', withoutPlugin: 'agenda' }],
      ['work', 'work.md', { withoutPlugin: 'board' }],
      ['writing', 'writing.md', { role: 'lead' }],
      ['notify', 'notify.md', { role: 'lead', background: false, withoutPlugin: 'agenda' }],
      ['background', 'background.md', { role: 'lead', background: true }],
    ]);
  });

  test('with the agenda off the owner reads the chat', () => {
    expect(CHAT).toContain('## The owner reads this chat');
    expect(CHAT).not.toMatch(/agenda|\bitem|\bfy\b/iu);
  });

  test('where nothing keeps tasks a lead and a helper read the short way of work, with no word of a task or a command', () => {
    for (const word of [
      '## How work goes here',
      'Size up every piece of work first: what it is, how big, how risky, what is unknown. A plain question is just answered.',
      'ask what only a person can say. Larger: say what you will do, and wait for the yes.',
      'Never without a yes: sign-in, money, deleting, going live.',
      'A helper stays inside what its lead gave it, and asks its lead.',
    ])
      expect(WORK).toContain(word);
    expect(WORK).not.toMatch(/agenda|\bitem|\bfy\b|\btasks?\b|triage|\bspec\b/iu);
  });

  test("none of them speaks of a topic: those words are the Topics plugin's", () => {
    for (const text of [CHAT, WRITING, WORK]) expect(text).not.toMatch(/topic/iu);
  });

  test('one thing stands in one place: look for a like one first, join two at once, and a yes is never carried over', () => {
    for (const word of [
      '## One thing, one place',
      '**Before you open a new one, look for a like one**',
      'the same thing in other words is the same thing. It fits: rewrite that one. What you ask is yours: look only for doubles of your own.',
      '**Two for one thing, and yours: join them at once.** All the owner wrote or answered moves over, word for word.',
      'A yes never moves: it counts for its own question.',
    ])
      expect(WRITING).toContain(word);
    expect(WRITING).not.toContain('another ferret');
  });

  test('everything for the owner is rewritten from scratch, but for their own orders', () => {
    expect(WRITING).toContain('as if written today');
    expect(WRITING).toContain("One exception: the owner's orders stay, word for word, until done");
    expect(WRITING, 'one name for one thing').toContain('Durian Markdown (= dh.md = dmd)');
  });
});
