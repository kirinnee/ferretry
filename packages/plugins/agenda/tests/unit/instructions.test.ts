import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

/**
 * THE WORDS THE AGENDA GIVES A LEAD FERRET (`instructions/agenda.md`). It speaks of its own thing only; how it stacks with the other
 * plugins' texts, and how long all of them are, is held in `scripts/gen/tests/ferret-texts.test.ts`.
 */
const AGENDA = readFileSync(new URL('../../instructions/agenda.md', import.meta.url), 'utf8');

describe('the Agenda instructions', () => {
  test('are for leads that may ask the owner (not one that works in the background), and stand before every other text', () => {
    expect(manifest.instructions).toEqual([
      { id: 'agenda', text: 'instructions/agenda.md', when: { role: 'lead', background: false }, order: 0 },
    ]);
  });

  test('the agenda text: split a message, look at everything open, place every wish, and the answer on an item', () => {
    for (const word of [
      '## The owner reads only the agenda',
      'Only what stands on the agenda is guaranteed to reach the owner.',
      'a blocker, a decision you made for them, and all they must do, is an agenda item',
      // The owner, 30 Dec 2026: the answer first, never his question on top; one short line at the end, his words under More.
      '**The answer first**, never their question on top',
      'last, one line `You asked: how fast is A?`',
      'Several: each answer after its bold short name (`**New fruit:** Tuesday.`), then ONE line `You asked: the fruit day, and the address.`, no list of questions.',
      // The example is what a ferret copies: the answer, then the line, and his words in the box (a bare `>` is something else in YAML).
      String.raw`now: "Bus 12, every 20 minutes.\n\nYou asked: how does the bus go?"`,
      'more: "how does the bus go?"',
      // A real ferret put the answer to a plain question on an item alone, and the chat it was asked in stayed without one.
      // The chat first, then the item, then the line that names it: the same order as the item's own.
      'Asked in the chat: write the answer there first, then make the item; the chat ends `It also stands on ^A3.`',
      'Split it into its wishes',
      '`fy agenda all`',
      'Place every wish',
      'What you do not finish in this reply is written down in their exact words, on an item if it has no better place.',
      'A standing order ("Always use metric.") is a rule:',
      "is a rule: `fy agenda rule add - <<'EOF'`, their whole sentence, `EOF`",
      'What you learn from a correction is a lesson.',
      'Waiting rules: ONE got-it for them alone, `fy agenda rule on <item>`; reuse it.',
      'Only a sign-in or a setting they asked for is pressed in the chat.',
      'Say on it what is still weak.',
      // An answered item wakes for a new question only, and that question is never a second item.
      // Two related questions: the test is whether they serve better in one look. Tried with a model: "and what about B?" as the example had it
      // join unrelated questions that begin the same way.
      '**Two answers that serve them better TOGETHER, in one look, are ONE item** ("How fast is A?", later "and B?")',
      'The same subject, or an "and", is no reason.',
      'An answered item sleeps.',
      // The sign of an item, taught: a rules file of before says `!A3`, and a ferret that writes that writes dead text.
      'in a text it is `^A3`, also where a rule says `!A3`.',
      // Whether a Got it on it waits for a press: they asked, or it could not be done; not what they decided, by button or in words.
      '`ack: true`, it comes back and counts: they asked ("why?", "tell me when it is live")',
      'or what they decided could NOT be done.',
      '`ack: false`, it sleeps on: they decided, by button or in words ("yes, go on")',
      'Ask anew on that same item (`put`), not beside it. Rewrite it for their answer; a field asked again keeps its `id`.',
      'Every such message ends on an item',
      'Only "thanks" or "ok" gets none',
      'and "what do you still need?": name your open items in the chat.',
      'read every item: is every answer on one, and no two for one thing?',
      'Before you end the turn',
      'Build nothing before.',
      'overview: [{label: "Context", text: "Your trip on Sunday.", more: "how does the bus go?"}]',
      // The owner, 28 Dec 2026: cards on top with whole sentences; a raw quote of theirs had stood there, cut in the middle.
      '"Context", "Where we are", "Decided before", "Still open", "Risk"',
      "1-2 short sentences of YOURS, 240 characters; a person's own words only in its `more`. Left out, `now` makes them.",
      'the LAST paragraph says what they do now, in one sentence (its own box).',
      '`detail`: what it does',
      // The owner, 26 Dec 2026: "context should really give the person with NO CLUE what's happening what's happening here".
      'for somebody who knows NOTHING of it. What this is, what happened, the answer or the state, why it comes up now.',
      // Past 90 the ferret is told so under its write (`first-tab-words.ts` in Asks): said here, so the first try reads well.
      '`now`, what they read first, about 80 words, more in `tabs`',
      'In an item that asks, the LAST paragraph says what they do',
      '`fy agenda guide`',
      'a Got it they have not pressed is not',
      'Two for one thing: all of it into the older (`put`), then `fy agenda dismiss <other> --note "now in ^A3"`.',
      '**Decide yourself what you can**',
      'never disturb them for it, nor with progress.',
      'Unclear, and the difference matters: an item that asks.',
      'it never asks ("shall I?")',
      'Then do what its answer says.',
      // One command with no temporary file: a ferret copies it as it stands, and nothing in the text is worked out by the shell.
      "New, in one command:\n  ```text\n  fy agenda add --file - <<'E'\n  type: got-it\n",
      'after: "Nothing more."\n  E\n  ```\n',
      '`fy agenda put <id> --file f`',
      '`fy agenda done <id> --result "<what came out>"`',
    ])
      expect(AGENDA).toContain(word);
    // The owner, 26 Dec 2026: an item that OPENS on "You asked:" reads as a quoted leftover. The line stands LAST, in a Got it only (30 Dec 2026).
    expect(AGENDA).not.toMatch(/now: "You asked/u);
    // The flag-only `-k info` answer turns the title into the answer and hides the item from `fy agenda all`: it is not taught.
    expect(AGENDA).not.toMatch(/-k info|agenda patch|agenda answer|topic agenda put/u);
  });

  test("it does not speak of a topic: those words are the Topics plugin's", () => {
    expect(AGENDA).not.toMatch(/topic/iu);
  });

  test('every command the text names is a verb of the Agenda or of Asks', () => {
    const verbs = new Set<string>();
    for (const dir of ['../../manifest/', '../../../../core/asks/manifest/actions/']) {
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
