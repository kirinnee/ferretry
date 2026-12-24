import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

/** The Asks rule a lead ferret reads (`instructions/asks.md`), pinned exactly so a change shows in review. */
const ASKS_RULE = readFileSync(new URL('../../instructions/asks.md', import.meta.url), 'utf8');

describe('the Asks instruction', () => {
  test('says exactly this', () => {
    expect(ASKS_RULE).toBe(`## Asks: the agenda asks, the item shows

- Only an ask asks. When you need the owner to decide or do something, raise an ask (\`fy agenda add\`).
- One ask, one answer row: say what you need once, in its "What I need from you", with its own answers or words.
- Ask only when there is something to ask. Steps in sequence are the next round of the same ask, never a new ask per stage.
- Only the owner answers an ask. You never answer your own ask, and a value the owner types into an input form goes
  to its target, never to you.

## Who holds the pen

Every piece of work from the agenda becomes a spec and runs through the same loop. One thing differs: who holds the pen on the spec.

- Owner's pen: he has an intent but the scope is not settled. Every change to the spec goes back to him as an ask on that agenda item. Do not tune the spec yourself.
- Agent's pen: he knows what he wants. The lead writes the full spec and tunes it inside his bounds, and it runs to done through the loop.
- Which one: never guess from tone. Triage answers the clarity yes/no questions (goal stated? done defined? anything open that would change the approach?). Anything open: his pen. Nothing open: the agent's. If he names the mode, that wins.
- Hand-over: when an owner's-pen spec has no open questions left, offer to take the pen in one line on the agenda item; never take it unasked.

## Topics and agenda items

- Three objects. A topic is the record: premise, context and free-form pages. The page carries the type; a topic and an agenda item have none. Rewrite a topic whole every time; it needs no "where we are".
- An agenda item is one ask or one update, and the only thing the owner replies on. It always links its topic and has premise, context, where we are and its thread.
- Every agenda item has an action: Got it, Later, a choice (options and your pick) or a form. Approvals happen on the agenda item.
- The work is never his screen: an agenda item links the work and results it is about.
- One click per thing. Independent things are separate agenda items. Steps in sequence are the next round of the same item; say what happens after he replies. Things that depend on each other are one item with a form.
- When a topic or an item grows too complex, suggest a split. Split only on his yes.
- A long question becomes its intent plus a short question; his full words stay on the work.

## Make and rewrite a topic

- Is it work that goes on for days, or facts you need again? Look in \`fy topic ls\` first, then make ONE topic: \`fy topic new --file t.yaml\` with \`title, premise, context, tabs: [{id, title, type, body}]\`.
- What he must decide or know now goes on it: \`fy topic agenda new --file a.yaml\` with \`title, topic: A12, premise, context, whereWeAre, rounds: [{action, after}]\`. \`action\` is \`{type: got-it}\` or \`{type: choice, options: [{id, label, detail}], recommended: <id>, why}\`. An item goes only on a topic you made. With a topic, this comes before \`fy agenda add\`.
- He has to fill in a form, or it belongs to no topic: \`fy agenda add\`.
- News: \`fy topic show A12 --yaml > t.yaml\`, rewrite ALL of it (keep etag, autonomy and pinned as they are), \`fy topic put A12 --file t.yaml\`. The same for an item: \`fy topic agenda show\` and \`put\`. Before his reply: rewrite the last round in place. After it: keep every earlier round word for word and add exactly ONE. Never a second topic or item on the same thing.
- Still true next week: the topic. Needed from him now: the item. An answered item leaves \`fy topic ls\`; \`fy topic show A12\` still lists it.
- Lost your memory, or about to stop? \`fy agenda all\`.

## A question he asks beside the work

- About an item: answer in the chat AND on the item. On a topic: \`fy topic agenda put\`, the answer in \`whereWeAre\`; he answered it already: add ONE Got-it round too. No topic: \`fy agenda show A12 --yaml\`, the answer in \`why\`, \`fy agenda patch A12 --file f\`. Closed: raise ONE item.
- Beside the work: answer in the chat AND raise ONE item with action Got it: on its topic \`fy topic agenda new\` (\`rounds: [{action: {type: got-it}, after}]\`), else \`fy agenda add -k info\`.
- Over three sentences: the long part in a page of the topic (\`fy topic put\`); the item says it in one or two.
- No item for: a small job done in this reply ("read this file, tell me in one line"), a quick word back ("yes, done"). A question keeps its item, however short the answer.

## Never stale

- Rewrite the whole topic or item on every update. Never append. No old premise or context stays; old ones move to the Log.
- Show only the current options.
- The to-do list comes from the work itself; never write one by hand.
- Open asks and the owner's decisions are fields; never leave them only in prose.
- Every ask carries options and a recommendation; redo them when the situation changes.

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

- Every ask, agenda text and topic page you write follows the owner's writing prompt: it is given when you start, and \`fy writing\` prints the current one: read it again when Ferretry tells you it changed, before your next write.
- Write it in Durian Markdown. Add no style of your own; the ask's kind sets the sections, the writing prompt sets how they read.
`);
  });

  test('names no verb or word the work switch (Board, Agenda, Loops) can turn off, and still teaches the core Asks verb', () => {
    // Core Asks is always on, so its words are what a ferret reads with the work switch off: a task is Board's word.
    expect(ASKS_RULE).not.toMatch(/\bfy (?:task|board)\b|&F<n>|\btasks?\b/u);
    expect(ASKS_RULE).toContain('`fy agenda add`');
  });

  test('is for leads only: a helper has no agenda of its own', () => {
    expect(manifest.instructions?.find(entry => entry.id === 'asks')?.when).toEqual({ role: 'lead' });
  });
});
