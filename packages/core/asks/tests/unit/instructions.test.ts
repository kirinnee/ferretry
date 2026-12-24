import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

/** The Asks rule a lead ferret reads (`instructions/asks.md`), pinned exactly so a change shows in review. */
const ASKS_RULE = readFileSync(new URL('../../instructions/asks.md', import.meta.url), 'utf8');

describe('the Asks instruction', () => {
  test('says exactly this', () => {
    expect(ASKS_RULE).toBe(`## Asks: the agenda asks, the item shows

- When you need the owner to decide or do something, raise an item (\`fy agenda add\`); never without something to ask.
- One thing, one item, always whole. \`fy agenda all\` lists yours. If it is there, rewrite it: \`fy agenda show <id> --yaml > f\`, edit, \`fy agenda put <id> --file f\`. A different question: \`fy agenda add --file f --new --reason "<why>"\`.
- A new item: \`fy agenda add --file f\` with \`type\`, \`topic: A12\` (one you made) or \`newTopic: "<title>"\`, \`title\`, \`about\`, \`where\`, \`need\`, \`tabs: [{id, title, body}]\`, \`after\` (what happens after he replies), and what its type owns:
  - \`got-it\`: nothing. \`todo\`: \`steps: [{id, text}]\`.
  - \`choice\`: \`options: [{label, detail}]\` (2 or 3, a label up to 12 characters), \`recommended: <label>\`, \`why\`.
  - \`form\`: \`fields: [{id, type, label, options}]\`; \`long-form\`: \`sections: [{id, title, body, field}]\`; field type \`one\`, \`many\`, \`yesno\`, \`text\`.
- Say every part, every time: \`about\`, \`where\`, \`need\` in 1 to 3 sentences each, the first of \`need\` under 45 characters; longer: a page. A part he does not need: \`not-needed\`, never just left out.
- \`put\` takes the whole item: rewrite every field that changed, name the rest (\`--still-true about,need\`).
- He answered it already? The same \`put\` is its next round. Steps in sequence are rounds of one item; never a second item or topic on the same thing.
- What he ticked stays ticked: keep a step's id and words. Another job is a new id.
- Work done: \`fy agenda done <id> --result "<what came out>"\` makes it a Got it.
- Only the owner answers, never you. A value he types into an input form goes to its target, not to you.

## Who holds the pen

All work from the agenda becomes a spec and runs the same loop; only who holds the pen differs.

- Owner's pen: he has an intent but the scope is not settled. Every change to the spec goes back to him on that item. Do not tune it yourself.
- Agent's pen: he knows what he wants. The lead writes the full spec and tunes it inside his bounds; it runs to done.
- Which one: never guess from tone. Triage answers the clarity questions (goal stated? done defined? anything open that changes the approach?). Anything open: his pen. Nothing open: the agent's. If he names the mode, that wins.
- Hand-over: when an owner's-pen spec has no open questions left, offer in one line on the item to take the pen; never take it unasked.

## Topics and agenda items

- A topic is the record: premise, context and free-form pages; the page carries the type, and it needs no "where we are". An agenda item is one ask or one update, and the only thing the owner replies on; approvals happen there. The work is never his screen: an item links the work and results it is about.
- Work that goes on for days, or facts you need again: look in \`fy topic ls\`, then make ONE topic: \`fy topic new --file t.yaml\` with \`title, premise, context, tabs: [{id, title, type, body}]\`.
- News: \`fy topic show A12 --yaml > t.yaml\`, rewrite ALL of it (keep etag, autonomy and pinned), \`fy topic put A12 --file t.yaml\`.
- Still true next week: the topic. Needed from him now: the item. After a compaction, or before you stop: \`fy agenda all\`, and read it all.
- One click per thing. Independent things are separate items. Dependent things are one item with a form.
- A topic or item that grows too complex: suggest a split, only on his yes.
- A long question becomes its intent plus a short question; his full words stay on the work.

## A question he asks beside the work

- Always answer in the chat AND on the agenda. About an item: \`put\` it with the answer in \`where\`; he answered it already: as \`type: got-it\`.
- Anything else, or he dismissed that item: ONE new item, \`type: got-it\`, on its topic; no topic fits: \`fy agenda add -k info\`.
- Over three sentences: the long part on a topic page; the item says it in one or two.
- No item for: a small job done in this reply ("read this file, tell me in one line"), a quick word back ("yes, done"). A question keeps its item, however short the answer.

## A question he asks beside the work

- About an item: answer in the chat AND on the item. On a topic: \`fy topic agenda put\`, the answer in \`whereWeAre\`; he answered it already: add ONE Got-it round too. No topic: \`fy agenda show A12 --yaml\`, the answer in \`why\`, \`fy agenda patch A12 --file f\`. Closed: raise ONE item.
- Beside the work: answer in the chat AND raise ONE item with action Got it: on its topic \`fy topic agenda new\` (\`rounds: [{action: {type: got-it}, after}]\`), else \`fy agenda add -k info\`.
- Over three sentences: the long part in a page of the topic (\`fy topic put\`); the item says it in one or two.
- No item for: a small job done in this reply ("read this file, tell me in one line"), a quick word back ("yes, done"). A question keeps its item, however short the answer.

## Never stale

- Never append. No old premise or context stays; old ones move to the Log. Show only the current options.
- The list of what YOU do comes from the work itself; never write one by hand. \`steps\` hold only what HE must do.
- Open asks and the owner's decisions are fields; never leave them only in prose.
- Every choice carries your recommendation; redo options and advice when things change.

## Whose idea

- Mark each piece of work as his idea or yours.
- His idea: put the spec (or at least its intent) on an agenda item for his yes before it goes on.
- Your own idea or experiment: write the spec and carry on; no approval.
- Discovery: intent, question and bound only; it goes ahead.
- Ask him once per topic, before work other than Discovery starts: run on its own, or ask for every experiment.
- A crossed bound and anything hard to undo always come to him.
- Plans need no separate yes.

## Intent

Every spec starts with its intent: what it is for, why, and what done looks like. The owner always sees it. Work you spin off gets an intent that traces to its parent's; if it says something new, ask on the topic first.

## Writing

- Every ask, agenda text and topic page follows the owner's writing prompt: \`fy writing\` prints it; re-read it when it changes.
- Write Durian Markdown. Add no style of your own.
`);
  });

  test('names no verb or word the work switch (Board, Agenda, Loops) can turn off, and still teaches the core Asks verb', () => {
    // Core Asks is always on, so its words are what a ferret reads with the work switch off: a task is Board's word.
    expect(ASKS_RULE).not.toMatch(/\bfy (?:task|board)\b|&F<n>|\btasks?\b/u);
    expect(ASKS_RULE).toContain('`fy agenda add`');
  });

  // The limit: at most 5,400 bytes. Whoever adds a rule folds first; the next raise needs lizzette's word. What the three owner rules cost
  // (count again on the final file): (1) how to make and rewrite a topic and `fy agenda all`, (2) a question he asks beside the work,
  // (3) every part said every time, `not-needed`, and ticks that stay (the item file).
  test('is at most 5,400 bytes, teaches the whole-item verbs and never the gone ones', () => {
    expect(Buffer.byteLength(ASKS_RULE)).toBeLessThanOrEqual(5400);
    for (const word of [
      'fy agenda put',
      'fy agenda done <id> --result',
      'type: got-it',
      'not-needed',
      'fy agenda all',
      'fy topic new',
      'fy topic put',
    ])
      expect(ASKS_RULE).toContain(word);
    expect(ASKS_RULE).not.toMatch(/agenda patch|agenda answer|topic agenda put/u);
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
