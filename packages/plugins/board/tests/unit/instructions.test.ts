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

/** What a lead reads instead while Loops is off. */
const WITHOUT_LOOPS = readFileSync(new URL('../../instructions/board-no-loops.md', import.meta.url), 'utf8').trim();

const HELPER_RULE = readFileSync(new URL('../../instructions/board-helper.md', import.meta.url), 'utf8').trim();

const declared = new Set<string>(manifest.actions?.cli?.map(entry => entry.verb) ?? []);

describe('the Board instruction', () => {
  test('says exactly this', () => {
    expect(BOARD_RULE).toBe(`## Board: the work behind the agenda

- Opt-in, enforced; overrides other rules. Task only if the project's board is on (\`fy board\`), under your task (\`--parent\`), or on the owner's yes (\`--approval <item>\`).
- Public = what the owner asked for: top-level, never \`--private\`. Private = your helper tasks.
- One outcome per task, no umbrellas. Read the open ones first: add to a related task.
- The owner never works on the board. A task (&F<n>) asks nothing: questions, tests and Done go on its agenda item, and the owner's answer moves the task, never you. Name a task on an item once at most ("For &F<n> Badge colour").
- Title names the wish. Each step: \`fy task show <id> --yaml\`, rewrite what is stale in title, summary, progress (PRs in doneSoFar) and howToTest (where, do, see; before try), then \`fy task patch <id> --file f\`.
- Stages: \`fy task stage <id> <stage> --reason "<why>"\`; planning is one. Waiting: \`fy task depend\`/\`block\`. PRs and merges move it; \`fy signal done\` records the result.

## From a wish to work

1. **Whose idea.** The owner's: its spec, or at least its intent, waits on an agenda item for their yes. "Can it do X?", and X would be work, is such a wish: the spec opens with the answer ("Not today: …"). Yours, or an experiment: write the spec and carry on. Discovery needs an intent, a question and a bound. Ask once per topic, before work other than Discovery: run on its own, or ask for every experiment?
2. **Triage** sets how much is needed. All clear: \`fy task triage F12 --kind make --size small --risk low --loop no --loop-why "<why>" --title "<wish, 2-5 words>"\`. For each question you answer no (doneCheckable, placeKnown, approachKnown, inputsReachable, noBlockingUnknowns, easyToUndo) add \`--no <question> --discovery <inquiry>\`; for noBlockingUnknowns also \`--assume-blocking "<what is unknown>"\`. Loop \`yes\` if a mistake hurts (rounds build), else \`no\` (you build, check, say). Their word wins: \`--loop-said "<words>"\`; later \`fy task loop F12 yes|no\`.
3. **Spec.** \`fy task stage F12 spec --reason "<why>"\`, \`fy task spec --template make > s.md\`, fill it in (its Fits line: \`fy task spec F12 --open-work\`), \`fy task spec F12 --file s.md\`. If it needs the owner's yes, that puts it on their agenda: add no second item. It starts with the intent: what for, why, what done looks like. Work you spin off keeps its parent's intent; something new: ask on the topic first. The owner's exact words stay on the task. One yes for spec and plan.
4. **Who holds the pen.** Goal stated, done defined, nothing open that changes the approach: yours. Write the spec, tune it inside the owner's bounds, run it to done. Anything open: theirs. Every change goes back to them on the item. If they name the mode, that wins. Nothing open: offer once on the item to take the pen; never take it unasked.
5. **Wait or go on.** Waits for the owner's yes: build nothing before it; else go on. Several approved: in the order of \`fy board plan\`, as many as the computer takes.
6. **Loop yes: rounds build it** (see Loops), after the yes or at once if none is needed; you build only if you have no Loops part. Tiny: a small, clear job where a plan would take longer than the work. You decide; do it, check it, end on one plain result item.`);
  });

  // The limit: at most 3,260 bytes (4,599 before the owner asked for a shorter start text; the text stands at 3,253). Whoever adds a rule folds first;
  // the next raise needs the lead's word.
  test('is at most 3,260 bytes, and begins with its own heading', () => {
    const text = readFileSync(new URL('../../instructions/board.md', import.meta.url), 'utf8');
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(3260);
    expect(BOARD_RULE.split('\n')[0]).toBe('## Board: the work behind the agenda');
  });

  test('keeps the rules that hold the board down: opt-in, the owner never works on it, a task asks nothing, and the steps of a lead', () => {
    for (const word of [
      'Opt-in, enforced',
      '`--approval <item>`',
      'The owner never works on the board',
      'A task (&F<n>) asks nothing',
      '## From a wish to work',
      '**Who holds the pen.**',
    ])
      expect(BOARD_RULE).toContain(word);
  });

  test('while Loops is off a lead reads the same text, but for the words of a loop, and none of those', () => {
    const lines = BOARD_RULE.split('\n');
    const without = WITHOUT_LOOPS.split('\n');
    expect(without).toHaveLength(lines.length);
    const other = without.filter((line, index) => line !== lines[index]);
    expect(other.map(line => line.slice(0, 14))).toEqual(['2. **Triage** ', '6. **Build it*']);
    expect(without[12]).toBe(
      (lines[12] ?? '').replace(' --loop no --loop-why "<why>"', '').replace(/ Loop `yes` if a mistake hurts .*$/u, ''),
    );
    expect(without[16]).toBe(
      '6. **Build it** after the yes, or at once if none is needed: build, check, say. Tiny: a small, clear job where a plan would take longer than the work. You decide; do it, check it, end on one plain result item.',
    );
    expect(WITHOUT_LOOPS).not.toMatch(/loop|round|review|another ferret/iu);
    expect(Buffer.byteLength(WITHOUT_LOOPS)).toBeLessThan(Buffer.byteLength(BOARD_RULE));
  });

  test('a helper says exactly this for its task lines', () => {
    expect(HELPER_RULE).toBe(
      "With a task: each step, `fy task show <id> --yaml`, rewrite its progress (now/doneSoFar/next, PR links) and howToTest, then `fy task patch <id> --file f`; `fy task note` adds a note. Link your PR `fy task link <id> --pr <url>` (or `--branch`); it moves itself (start, PR, merge). Lead's task? `fy task claim <id>`, don't ask. No task? Make none. After a compaction, read your task again (`fy task show <id>`) and keep its id and sitrep in the summary. Writing: every title, summary and spec you write follows the owner's writing prompt (given when you start; `fy writing` prints the current one: read it again when Ferretry tells you it changed, before your next write), in Durian Markdown.",
    );
  });

  test("is Board's own, in two roles: a lead reads the whole rule, a helper its task lines", () => {
    const entries = manifest.instructions?.filter(candidate => candidate.id === 'board') ?? [];
    expect(entries.map(entry => [entry.text, entry.when])).toEqual([
      ['instructions/board.md', { role: 'lead', withPlugin: 'loops' }],
      ['instructions/board-no-loops.md', { role: 'lead', withoutPlugin: 'loops' }],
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
      order: 10,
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
    for (const words of Object.values(BOARD_COMPACTION)) expect(String(words)).not.toMatch(/['%]/u);
  });

  test('is taken by the manifest as a launch.parts hook', () => {
    expect(manifest.hooks?.takes?.some(take => take.hook.name === 'launch.parts')).toBe(true);
  });
});
