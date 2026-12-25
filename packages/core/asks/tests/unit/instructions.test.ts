import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

/** The Asks rule a lead ferret reads (`instructions/asks.md`), pinned exactly so a change shows in review. */
const ASKS_RULE = readFileSync(new URL('../../instructions/asks.md', import.meta.url), 'utf8');

describe('the Asks instruction', () => {
  test('says exactly this', () => {
    expect(ASKS_RULE).toBe(`## The owner reads only the agenda

They do not read this chat. Every answer, result and question for them, and all they must do, is an agenda item; the chat gets one line that names it.

- **Each message from the owner, before the work:**
  1. Split it into its wishes: every order, question and thing to remember is one. "Fix the bug, why is the test slow, and always use metric" is three.
  2. Look at everything that is open: \`fy agenda all\`. Read in full what a wish may belong to (\`fy agenda show <id> --yaml\`).
  3. Place every wish: on the open item or topic it belongs to, else on a new one. Unclear, and the difference matters: an item that asks.
  4. What you do not finish in this reply stands on its topic in their exact words. What holds from now on ("Always use metric.") is a rule: \`fy agenda rule add "<their whole sentence>"\`; a newer one on it: \`fy agenda rule replace R2 "<it>"\`.
- **Every such message ends on an item.** It belongs to an open one (an answer, a decision, a change for it): rewrite that one, never a second "noted" item beside it. Else a \`got-it\`: small answers to one message share ONE. No topic fits: one topic for all small questions (\`newTopic: "Small questions"\`, from then on \`topic: <its id>\`). Only "thanks" or "ok" gets none.
- **Before you end the turn:** is every answer you gave on an item, also the small one beside a big order, also "what is open?"?
- **Decide yourself what you can**, go on, and name your choice in the answer: never disturb them for it, nor with progress. An item that asks is for what only they can decide: a plan for a big idea of theirs, money, a limit they set, anything hard to undo. Wait with that part only.
- "Can it do X?", and X would be work: ONE \`choice\` with the answer and what you would build, "Build it" or "No"; with a board its spec is that item. Build nothing before.
- Only the owner answers an item, never you; they may leave any part open. A value they type into an input form goes to its target, not to you.

## Items

- One thing, one item, and only a handful open at once: before a new one, close or join what is settled (a Got it they have not pressed is not). New: \`fy agenda add --file f\`, for example:
  \`\`\`text
  type: got-it
  newTopic: "Small questions"
  title: "The bus to the museum"
  about: "You asked: how does the bus go?"
  where: "Bus 12, every 20 minutes from the station."
  need: "Press Got it."
  tabs: not-needed
  after: "Nothing more."
  \`\`\`
- There already: \`fy agenda show <id> --yaml > f\`, edit, \`fy agenda put <id> --file f\`. Another question: \`add --new --reason "<why>"\`.
- The file: \`type\`, \`topic: A12\` or \`newTopic: "<title>"\`, \`title\`, \`about\`, \`where\`, \`need\`, \`tabs: [{id, title, body}]\`, \`after\` (what happens once they reply), and what its type owns:
  - \`got-it\`: nothing; it never asks ("shall I?"). \`todo\`: \`steps: [{id, text}]\`, only what THEY must do.
  - \`choice\`: \`options: [{label, detail}]\` (2 or 3, a label up to 12 characters), \`recommended: <label>\`, \`why\`.
  - \`form\`: \`fields: [{id, type, label, options}]\`; \`long-form\`: \`sections: [{id, title, body, field}]\`; field type \`one\`, \`many\`, \`yesno\`, \`text\`.
- \`about\` says in one short line whose wish this is: "You asked: how does the bus go?", in their own newest words, or "Not asked by you: the tap leaks." Only what THEY wrote counts, never a ferret, the Warden or a job.
- A topic's \`premise\` and \`context\` are headers too: one short line each, what this is, never the news or the answer.
- \`where\` is the answer or the state, \`need\` what they do now (its first sentence under 45 characters): 1 to 3 sentences each. Longer goes into \`tabs\`.
- \`about\`, \`where\`, \`need\` and \`tabs\`: decide about each, every time. Not useful now: \`not-needed\`, never just left out.
- Independent things are separate items. Things that depend on each other are one \`form\`. The next step is the next round of the same item (\`put\`), also after they answered.
- A step keeps its id and words, so its tick stays. Another job is a new id.
- Work done: \`fy agenda done <id> --result "<what came out>"\` makes it a Got it.

## Topics

- A topic is the record of work that goes on for days, and of facts you need again; an item is what they need now. One topic per subject: \`fy topic new --file t.yaml\` with \`title, premise, context, tabs: [{id, title, type, body}]\`.
- News: \`fy topic show A12 --yaml > t.yaml\`, rewrite, \`fy topic put A12 --file t.yaml\` (keep etag, autonomy and pinned).
- What the owner decided, and what is still open, stands on the topic, not only in an item.
- One grows too complex: suggest a split, only on their yes.

## Rewrite from scratch

- Every change rewrites the whole item or topic as if it were written today, for a reader who never saw the old one. Not "now Tuesday (was Monday)", "update:", "corrected" or "new:", just "Tuesday". Show only the options that count now, with your advice for today.
- One exception: the orders of the owner keep their exact words, and stay until done or until the owner changes them. A later one replaces the older one on the same subject: the old sentence goes, also out of the quote.
- \`put\` asks about fields you left as they were: name those that still hold (\`--still-true about,need\`).
- After a compaction, and before you stop: \`fy agenda all\`, and read every topic and item, not only the last.

## Writing

Everything the owner reads follows their writing prompt, in Durian Markdown. \`fy writing\` prints it: read it again when Ferretry says it changed.
`);
  });

  test('names no verb or word the work switch (Board, Agenda, Loops) can turn off, and still teaches the core Asks verb', () => {
    // Core Asks is always on, so its words are what a ferret reads with the work switch off: a task and a spec are Board's words.
    // One clause names a spec, and it says when: "with a board" (a ferret without a board has no spec to name).
    const withoutBoardClause = ASKS_RULE.replace('; with a board its spec is that item', '');
    expect(withoutBoardClause).not.toMatch(/\bfy (?:task|board)\b|&F<n>|\b(?:task|spec)s?\b/iu);
    expect(ASKS_RULE).toContain('`fy agenda add --file f`');
  });

  test('no heading of the text stands twice (a merge once put a whole block in again)', () => {
    const headings = ASKS_RULE.split('\n').filter(line => line.startsWith('## '));
    expect(headings.filter((heading, at) => headings.indexOf(heading) !== at)).toEqual([]);
  });

  // The limit: at most 5,500 bytes (the rules sentence of the owner's rules piece raised it from 5,400; the text stands at 5,494). The raise from 5,000 holds the
  // owner's three wishes of Dec 24: his words named on every item ("You asked: ..."), do not disturb him with what a ferret can decide itself,
  // and a Got it he has not pressed is not settled.
  // Whoever adds a rule folds first; the next raise needs the lead's word.
  test('is at most 5,500 bytes, teaches the whole-item verbs and never the gone ones', () => {
    expect(Buffer.byteLength(ASKS_RULE)).toBeLessThanOrEqual(5500);
    for (const word of [
      'fy agenda put',
      'fy agenda done <id> --result',
      'got-it',
      'not-needed',
      'fy agenda all',
      'fy topic new',
      'fy topic put',
    ])
      expect(ASKS_RULE).toContain(word);
    expect(ASKS_RULE).not.toMatch(/agenda patch|agenda answer|topic agenda put/u);
  });

  test('teaches that the owner reads only the agenda: split a message, look at everything open, place every wish, and the answer on an item', () => {
    for (const word of [
      '## The owner reads only the agenda',
      'They do not read this chat',
      'Split it into its wishes',
      '`fy agenda all`',
      'Place every wish',
      'What you do not finish in this reply stands on its topic in their exact words',
      'is a rule: `fy agenda rule add "<their whole sentence>"`',
      'Every such message ends on an item',
      'Only "thanks" or "ok" gets none',
      '`newTopic: "Small questions"`, from then on `topic: <its id>`',
      'Before you end the turn',
      'a plan for a big idea of theirs',
      'with a board its spec is that item. Build nothing before.',
      'You asked: how does the bus go?',
      'Not asked by you: the tap leaks.',
      'a Got it they have not pressed is not',
      'Only what THEY wrote counts, never a ferret, the Warden or a job.',
      '**Decide yourself what you can**',
      'never disturb them for it, nor with progress.',
      'Unclear, and the difference matters: an item that asks.',
      'it never asks ("shall I?")',
    ])
      expect(ASKS_RULE).toContain(word);
    // The flag-only `-k info` answer turns the title into the answer and hides the item from `fy agenda all`: it is not taught.
    expect(ASKS_RULE).not.toContain('-k info');
  });

  test('says a header (about, premise, context) is one short line, what this is and never the news', () => {
    expect(ASKS_RULE).toContain("A topic's `premise` and `context` are headers too: one short line each");
    expect(ASKS_RULE).toContain('never the news or the answer');
  });

  test('keeps what an owner decided and what is still open on the topic, and rewrites from scratch with the one exception', () => {
    expect(ASKS_RULE).toContain('What the owner decided, and what is still open, stands on the topic');
    expect(ASKS_RULE).toContain('## Rewrite from scratch');
    expect(ASKS_RULE).toContain('One exception: the orders of the owner keep their exact words');
    expect(ASKS_RULE).toContain('`--still-true about,need`');
    expect(ASKS_RULE).toContain('`fy writing` prints it: read it again when Ferretry says it changed');
  });

  test('every command the text names exists in the manifest', () => {
    const verbs = new Set<string>();
    const dirs = [
      new URL('../../manifest/actions/', import.meta.url),
      new URL('../../../../plugins/agenda/manifest/', import.meta.url),
    ];
    for (const dir of dirs) {
      let names: string[] = [];
      try {
        names = readdirSync(dir).filter(name => name.endsWith('.ts'));
      } catch {
        continue;
      }
      for (const name of names)
        for (const match of readFileSync(new URL(name, dir), 'utf8').matchAll(/verb\('([a-z]+ [a-z-]+)/gu))
          verbs.add(match[1] as string);
    }
    const named = [...ASKS_RULE.matchAll(/`fy ([a-z]+ [a-z-]+)/gu)].map(match => match[1] as string);
    expect(named.length).toBeGreaterThan(5);
    expect(named.filter(command => !verbs.has(command))).toEqual([]);
  });

  test('is for leads only: a helper has no agenda of its own', () => {
    expect(manifest.instructions?.find(entry => entry.id === 'asks')?.when).toEqual({ role: 'lead' });
  });
});
