import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

/**
 * THE WORDS ASKS GIVES A LEAD FERRET (`instructions/*.md`): one text for the agenda, one for
 * the chat where the agenda is off, one for how the owner is written to, one for a notice. Each speaks of its own thing only. What a ferret gets of them in each
 * combination of plugins, and how long all of it is, is held in `scripts/gen/tests/ferret-texts.test.ts`.
 */
const textOf = (name: string): string =>
  readFileSync(new URL(`../../instructions/${name}.md`, import.meta.url), 'utf8');
const AGENDA = textOf('agenda');
const CHAT = textOf('chat');
const WRITING = textOf('writing');

describe('the Asks instructions', () => {
  test('are for leads only, and each is given only where what it speaks of runs', () => {
    expect(
      manifest.instructions?.map((entry): unknown => [entry.id, entry.text.slice('instructions/'.length), entry.when]),
    ).toEqual([
      ['asks', 'agenda.md', { role: 'lead', withPlugin: 'agenda' }],
      ['asks', 'chat.md', { role: 'lead', withoutPlugin: 'agenda' }],
      ['writing', 'writing.md', { role: 'lead' }],
      ['notify', 'notify.md', { role: 'lead', withoutPlugin: 'agenda' }],
    ]);
  });

  test('the agenda text: split a message, look at everything open, place every wish, and the answer on an item', () => {
    for (const word of [
      '## The owner reads only the agenda',
      'Only what stands on the agenda is guaranteed to reach the owner. What you write in this chat may never be read.',
      'a blocker, a decision you made for them, and all they must do, is an agenda item',
      // Without the empty line Markdown draws the answer as part of the quote.
      '`> <question>`, an empty line, the answer. One quote per question',
      // The example is what a ferret copies: it answers the same way, and in quote marks (a bare `>` is something else in YAML).
      String.raw`where: "> how does the bus go?\n\nBus 12, every 20 minutes."`,
      'Split it into its wishes',
      '`fy agenda all`',
      'Place every wish',
      'is written down in their exact words',
      'is a rule: `fy agenda rule add "<their whole sentence>"`',
      'What you learn from a correction is a lesson.',
      'Only a sign-in or a setting they asked for is pressed in the chat.',
      'What is still weak stands on it too.',
      // An answered item wakes for a new question only, and that question is never a second item.
      // Two related questions: the test is whether they serve better in one look. Tried with a model: "and what about B?" as the example had it
      // join unrelated questions that begin the same way.
      '**Two answers that serve them better TOGETHER, in one look, are ONE item** ("How fast is A?", later "and B?")',
      'The same subject, or an "and", is no reason.',
      'An answered item sleeps.',
      // Whether a Got it on it waits for a press: they asked, or it could not be done; not what they decided, by button or in words.
      '`ack: true`, it comes back and counts: they asked ("why?", "tell me when it is live")',
      'or what they decided could NOT be done.',
      '`ack: false`, it sleeps on: they decided, by button or in words ("yes, go on")',
      'Ask anew on that same item (`put`), not beside it.',
      'Every such message ends on an item',
      'Only "thanks" or "ok" gets none',
      'Before you end the turn',
      'Build nothing before.',
      'You asked: how does the bus go?',
      'Not asked by you: the tap leaks.',
      'a Got it they have not pressed is not',
      'Only what THEY wrote counts, never a ferret, the Warden or a job.',
      '**Decide yourself what you can**',
      'never disturb them for it, nor with progress.',
      'Unclear, and the difference matters: an item that asks.',
      'it never asks ("shall I?")',
      '`--still-true about,need`',
      '`fy agenda add --file f`',
      '`fy agenda put <id> --file f`',
      '`fy agenda done <id> --result "<what came out>"`',
    ])
      expect(AGENDA).toContain(word);
    // The flag-only `-k info` answer turns the title into the answer and hides the item from `fy agenda all`: it is not taught.
    expect(AGENDA).not.toMatch(/-k info|agenda patch|agenda answer|topic agenda put/u);
  });

  test('with the agenda off the owner reads the chat, and the same is asked of them there', () => {
    expect(CHAT).toContain('## The owner reads this chat');
    for (const same of ['Decide yourself what you can', 'money, a limit they set, anything hard to undo'])
      for (const text of [AGENDA, CHAT]) expect(text).toContain(same);
    expect(CHAT).not.toMatch(/agenda|\bitem|\bfy\b/iu);
  });

  test("none of them speaks of a topic: those words are the Topics plugin's", () => {
    for (const text of [AGENDA, CHAT, WRITING]) expect(text).not.toMatch(/topic/iu);
  });

  test('everything for the owner is rewritten from scratch, but for their own orders', () => {
    expect(WRITING).toContain('as if it were written today');
    expect(WRITING).toContain('One exception: the orders of the owner keep their exact words');
  });

  test('every command the texts name exists in the manifest', () => {
    const verbs = new Set<string>();
    for (const dir of ['../../manifest/actions/', '../../../../plugins/agenda/manifest/']) {
      const at = new URL(dir, import.meta.url);
      for (const name of readdirSync(at).filter(each => each.endsWith('.ts')))
        for (const match of readFileSync(new URL(name, at), 'utf8').matchAll(/verb\('([a-z]+ [a-z-]+)/gu))
          verbs.add(match[1] as string);
    }
    const named = [...AGENDA.matchAll(/`fy ([a-z]+ [a-z-]+)/gu)].map(match => match[1] as string);
    expect(named.length).toBeGreaterThan(7);
    expect(named.filter(command => !verbs.has(command))).toEqual([]);
  });
});
