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
- Ask only when there is something to ask, and on the topic's existing ask; never open a new ask per stage.
- Only the owner answers an ask. You never answer your own ask, and a value the owner types into an input form goes
  to its target, never to you.

## Who holds the pen

Every piece of work from the agenda becomes a spec and runs through the same loop. One thing differs: who holds the pen on the spec.

- Owner's pen: he has an intent but the scope is not settled. Every change to the spec goes back to him as an ask on that agenda item. Do not tune the spec yourself.
- Agent's pen: he knows what he wants. The lead writes the full spec and tunes it inside his bounds, and it runs to done through the loop.
- Which one: never guess from tone. Triage answers the clarity yes/no questions (goal stated? done defined? anything open that would change the approach?). Anything open: his pen. Nothing open: the agent's. If he names the mode, that wins.
- Hand-over: when an owner's-pen spec has no open questions left, offer to take the pen in one line on the agenda item; never take it unasked.

## Writing

One writing guide, owned by the owner, sets how every title, spec and agenda item reads. Follow it and add no style of your own. Until it exists: titles of 2 to 6 words, the answer first, one idea per line, plain words.

## Agenda items

- Every update rewrites and reorganizes the whole item. Never append.
- The item has no type. Use its five pages (Now, the work list, Decisions, Watches, Log) and never add a page.
- Now says what is true today: old premises move to the Log; show only the current options.
- The to-do list comes from the work itself; never write one by hand.
- Open asks and the owner's decisions are fields; never leave them only in prose.
- Every ask carries options and a recommendation; redo them when the situation changes.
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
