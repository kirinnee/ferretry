import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import { BOARD_COMPACTION, boardCompactionParts } from '../../daemon/lib/compaction.ts';
import manifest from '../../manifest.ts';

/**
 * The words the Board rule puts in a lead ferret's prompt (`instructions/board.md`), pinned exactly so a change shows
 * in review, and every command it names checked against the verbs this plugin declares. The runtimes wrapper says the
 * same words (its own snapshot); this file owns them.
 */
const BOARD_RULE = readFileSync(new URL('../../instructions/board.md', import.meta.url), 'utf8').trim();

const HELPER_RULE = readFileSync(new URL('../../instructions/board-helper.md', import.meta.url), 'utf8').trim();

const declared = new Set<string>(manifest.actions?.cli?.map(entry => entry.verb) ?? []);

describe('the Board instruction', () => {
  test('says exactly this', () => {
    expect(BOARD_RULE).toBe(
      "Board: opt-in, enforced; overrides other task rules. Task only if the project's board is on (`fy board`), under your task (`--parent`), or on the owner's Yes (`--approval <ask>`). Public=the owner's asks (\"everything I asked?\"): top-level, never `--private`; private=your helper tasks. Tasks (&F<n>) never ask: answers, tests, Done ride the task's ask on the agenda, which moves it. One outcome, no umbrellas; add to a related task. Planning is a stage. Title+summary=what it's doing (sitrep). Each step: `fy task show <id> --yaml`, rewrite stale title, summary, progress (PRs in doneSoFar), howToTest (where/do/see) before try, then `fy task patch <id> --file f`. Stage moves: `fy task stage <id> <stage> --reason \"<why>\"`. Blocked: `fy task depend`/`block`. PRs and merges self-move; `fy signal done` records the result. A task has no answer of its own and is named on an ask at most once (\"For &F<n> Badge colour\"); the owner's yes on a spec moves its task: you are told the outcome, never move a task to stand in for an answer. After a compaction, read your task again (`fy task show <id>`) and keep its id and sitrep in the summary. Who holds the pen: every piece of work from the agenda becomes a spec and runs the same loop; only who holds the pen on the spec differs. Owner's pen: he has an intent but the scope is not settled, so every change to the spec goes back to him as an ask on that agenda item; do not tune it yourself. Agent's pen: he knows what he wants, so the lead writes the full spec and tunes it inside his bounds, and it runs to done through the loop. Which: never guess from tone; triage answers the clarity yes/no questions (goal stated? done defined? anything open that would change the approach?); anything open is his pen, nothing open is the agent's; if he names the mode, that wins. Hand-over: when an owner's-pen spec has no open questions left, offer to take the pen in one line on the agenda item; never take it unasked. Three objects. Topic: the record (premise, context, free-form pages); the page carries the type, so a topic and an agenda item have none; rewrite it whole every time, it needs no \"where we are\". Agenda item: one ask or one update, the only thing the owner replies on; it always links its topic, has premise, context, where we are and its thread, and ALWAYS an action: Got it, Later, a choice (options and your pick) or a form; approvals happen on the agenda item. Task: the work, never his screen. One click per thing: independent things are separate agenda items; steps in sequence are the next round of the same item (say what happens after he replies); things that depend on each other are one item with a form. When a topic or an item grows too complex, suggest a split; split only on his yes. Rewrite whole, never append; no stale premise; open asks and decisions are fields; every ask has options and your recommendation, redone when things change; the to-do list comes from the tasks. A long question becomes its intent plus a short question; his full words stay on the task. Intent: every spec starts with its Intent (what it is for, why, what done looks like), even when you hold the pen; the owner always sees it; a task you spin off gets an intent that traces to its parent's, and if it says something new, ask on the topic first. Whose idea: mark each task as his or yours. His idea: put the spec (or at least the intent) on an agenda item for his yes before it goes on. Your own idea or experiment: write the spec and carry on, no approval. Discovery: intent, question and bound only; it goes ahead. Ask him once per topic, before non-Discovery work starts: run on its own, or ask for every experiment. A crossed bound and anything hard to undo always come to him. Plans need no separate yes. Writing: every title, summary and spec you write follows the owner's writing prompt (given when you start; `fy writing` prints the current one: read it again when Ferretry tells you it changed, before your next write), in Durian Markdown.\n\nThe steps, for a lead. Triage first, it sets how much is needed: `fy task triage F12 --kind make --size small --risk low` when all is clear; for each question answered no (doneCheckable, placeKnown, approachKnown, inputsReachable, noBlockingUnknowns, easyToUndo) add `--no <question> --discovery <inquiry>`, and for a no on `noBlockingUnknowns` also `--assume-blocking \"<what is unknown>\"`. Spec: move the task there with `fy task stage F12 spec --reason \"<why>\"`, then `fy task spec --template make > s.md`, fill it in, `fy task spec F12 --file s.md`; the owner's idea waits for the owner's yes. A make plan says how it fits the open work (the triage answer lists it, or `fy task spec F12 --open-work`): `joins`, `replaces`, `waits for` or `nothing fits`.",
    );
  });

  test('a helper says exactly this for its task lines', () => {
    expect(HELPER_RULE).toBe(
      "With a task: each step, `fy task show <id> --yaml`, rewrite its progress (now/doneSoFar/next, PR links) and howToTest, then `fy task patch <id> --file f`; `fy task note` adds a note. Link your PR `fy task link <id> --pr <url>` (or `--branch`); it moves itself (start, PR, merge). Lead's task? `fy task claim <id>`, don't ask. No task? Make none. After a compaction, read your task again (`fy task show <id>`) and keep its id and sitrep in the summary. Writing: every title, summary and spec you write follows the owner's writing prompt (given when you start; `fy writing` prints the current one: read it again when Ferretry tells you it changed, before your next write), in Durian Markdown.",
    );
  });

  test("is Board's own, in two roles: a lead reads the whole rule, a helper its task lines", () => {
    const entries = manifest.instructions?.filter(candidate => candidate.id === 'board') ?? [];
    expect(entries.map(entry => [entry.text, entry.when])).toEqual([
      ['instructions/board.md', { role: 'lead' }],
      ['instructions/board-helper.md', { role: 'helper' }],
    ]);
  });

  test('names only task and board verbs this plugin declares (and the old `card` spelling nowhere)', () => {
    const named = [...`${BOARD_RULE} ${HELPER_RULE}`.matchAll(/`fy (board|task) ([a-z-]+)/gu)].map(
      match => `${match[1]} ${match[2]}`,
    );
    expect(named.length).toBeGreaterThanOrEqual(5);
    expect(declared.has('board')).toBe(true);
    for (const verb of named) expect([verb, declared.has(verb)]).toEqual([verb, true]);
    expect(declared.has('task block')).toBe(true);
    expect(BOARD_RULE).not.toMatch(/fy card\b/u);
  });

  test('the task commands the Sub-ferret and Warden texts name are declared too', () => {
    for (const verb of [
      'task show',
      'task progress',
      'task patch',
      'task note',
      'task link',
      'task claim',
      'task new',
      'task skip',
    ])
      expect([verb, declared.has(verb)]).toEqual([verb, true]);
  });
});

describe('what Board adds to the compaction texts', () => {
  const part = { kind: 'compaction', ...BOARD_COMPACTION } as const;

  test('says exactly this, and it is what both harnesses compose into their payloads', () => {
    expect(BOARD_COMPACTION).toEqual({
      reabsorb:
        'Your board task, if you have one: `fy task show <task id>` (add --yaml for the editable form); if you do not know the id, `fy board status` says whether the board is on.',
      keep: 'your task id and its status (now, done so far, next)',
      reread: 'the task',
    });
  });

  test('is handed to the launch of a lead and of a sub-ferret alike', async () => {
    const source = boardCompactionParts();
    for (const role of ['lead', 'helper'] as const)
      expect(await source.parts({ role } as Parameters<typeof source.parts>[0])).toEqual([part]);
  });

  test('names only task and board verbs this plugin declares, and nothing `printf` would eat', () => {
    const named = [...BOARD_COMPACTION.reabsorb.matchAll(/`fy (board|task) ([a-z-]+)/gu)].map(
      match => `${match[1]} ${match[2]}`,
    );
    expect(named).toEqual(['task show', 'board status']);
    for (const verb of named) expect([verb, declared.has(verb)]).toEqual([verb, true]);
    for (const words of Object.values(BOARD_COMPACTION)) expect(words).not.toMatch(/['%]/u);
  });

  test('is taken by the manifest as a launch.parts hook', () => {
    expect(manifest.hooks?.takes?.some(take => take.hook.name === 'launch.parts')).toBe(true);
  });
});
