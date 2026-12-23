import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

/** The Asks rule a lead ferret reads (`instructions/asks.md`), pinned exactly so a change shows in review. */
const ASKS_RULE = readFileSync(new URL('../../instructions/asks.md', import.meta.url), 'utf8');

describe('the Asks instruction', () => {
  test('says exactly this', () => {
    expect(ASKS_RULE).toBe(`## Asks: the agenda asks, the item shows

- Only an ask asks. When you need the owner to decide or do something, raise an ask (\`fy agenda add\`).
- One item asks for ONE thing; one thing has one item, always whole. Check \`fy agenda ls\` first: if it is open, rewrite it (\`fy agenda show <id> --yaml\`, edit, \`fy agenda put <id> --file f\`). A different question: \`--new --reason "<why>"\`.
- \`put\` takes the whole item: rewrite every field that changed, name the rest (\`--still-true premise,context\`); an unnamed, unchanged field is refused. His answer: \`answer:\` in the same file.
- Work done: \`fy agenda done <id> --result "<what came out>"\` makes it a Got it.
- Ask only when there is something to ask. Steps in sequence are the next round of the same item.
- Only the owner answers an ask. You never answer your own, and a value he types into an input form goes to its target, not to you.

## Who holds the pen

Every piece of work from the agenda becomes a spec and runs the same loop; only who holds the pen on the spec differs.

- Owner's pen: he has an intent but the scope is not settled. Every change to the spec goes back to him as an ask on that agenda item. Do not tune it yourself.
- Agent's pen: he knows what he wants. The lead writes the full spec and tunes it inside his bounds; it runs to done through the loop.
- Which one: never guess from tone. Triage answers the clarity yes/no questions (goal stated? done defined? anything open that changes the approach?). Anything open: his pen. Nothing open: the agent's. If he names the mode, that wins.
- Hand-over: when an owner's-pen spec has no open questions left, offer in one line on the item to take the pen; never take it unasked.

## Topics and agenda items

- Three objects. A topic is the record: premise, context and free-form pages. The page carries the type; a topic and an agenda item have none. Rewrite a topic whole each time; it needs no "where we are".
- An agenda item is one ask or one update, and the only thing the owner replies on. It always links its topic and has premise, context, where we are and its thread.
- Every agenda item has an action: Got it, Later, a choice (options and your pick) or a form. Approvals happen on the agenda item.
- The work is never his screen: an item links the work and results it is about.
- One click per thing. Independent things are separate items. Things that depend on each other are one item with a form. Say what happens after he replies.
- A topic or item that grows too complex: suggest a split, only on his yes.
- A long question becomes its intent plus a short question; his full words stay on the work.

## Never stale

- Never append. No old premise or context stays; old ones move to the Log. Show only the current options.
- The to-do list comes from the work itself; never write one by hand.
- Open asks and the owner's decisions are fields; never leave them only in prose.
- Every ask carries options and a recommendation; redo them when things change.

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

- Every ask, agenda text and topic page follows the owner's writing prompt: \`fy writing\` prints it; read it again when Ferretry says it changed.
- Write in Durian Markdown.
`);
  });

  test('names no verb or word the work switch (Board, Agenda, Loops) can turn off, and still teaches the core Asks verb', () => {
    // Core Asks is always on, so its words are what a ferret reads with the work switch off: a task is Board's word.
    expect(ASKS_RULE).not.toMatch(/\bfy (?:task|board)\b|&F<n>|\btasks?\b/u);
    expect(ASKS_RULE).toContain('`fy agenda add`');
  });

  test('stays shorter than the text before it (3,908 bytes), and teaches the whole-item verbs, never the gone ones', () => {
    expect(Buffer.byteLength(ASKS_RULE)).toBeLessThan(3908);
    for (const verb of ['fy agenda put', '--still-true', '--new --reason', 'fy agenda done <id> --result'])
      expect(ASKS_RULE).toContain(verb);
    expect(ASKS_RULE).not.toMatch(/agenda patch|agenda answer|topic agenda put/u);
  });

  test('is for leads only: a helper has no agenda of its own', () => {
    expect(manifest.instructions?.find(entry => entry.id === 'asks')?.when).toEqual({ role: 'lead' });
  });
});
