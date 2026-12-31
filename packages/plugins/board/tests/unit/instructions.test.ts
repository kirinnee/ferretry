import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import { TINY_FILES, TINY_FILES_LINES, TINY_LINES } from '../../daemon/lib/work/outgrown.ts';
import { BOARD_COMPACTION, boardCompactionParts } from '../../daemon/lib/compaction.ts';
import manifest from '../../manifest.ts';

/**
 * The words the Board puts in a lead ferret's prompt: one text about tasks alone (`instructions/board.md`), and a few lines for
 * tasks with an item and tasks with a topic. Every command they name is checked against the verbs this plugin declares. What a
 * ferret gets in each combination of plugins, and how long it is, is held in `scripts/gen/tests/ferret-texts.test.ts`.
 */
const textOf = (name: string): string =>
  readFileSync(new URL(`../../instructions/${name}.md`, import.meta.url), 'utf8').trim();
const BOARD_RULE = textOf('board');
const WITH_ITEMS = textOf('tasks-agenda');
const WITHOUT_ITEMS = textOf('tasks-chat');
const WITH_TOPICS = textOf('tasks-topics');
const HELPER_RULE = textOf('board-helper');

const declared = new Set<string>(manifest.actions?.cli?.map(entry => entry.verb) ?? []);

describe('the Board instruction', () => {
  test('keeps the rules of the board: on unless the owner turned it off, the owner never works on it, a task asks nothing, and the steps of a lead', () => {
    for (const word of [
      '### Tasks',
      'Board off (`fy board`): no `--new`, tasks only under yours (`--parent`).',
      'The owner never works on the board',
      'a task (`&F12`, never `#F12`) asks nothing. Their wishes: top-level, never `--parent`.',
      '### From a wish to work',
      '**Who holds the pen.**',
    ])
      expect(BOARD_RULE).toContain(word);
  });

  // The owner, 28 Dec 2026: every wish goes through triage, out of the box and always.
  test('opens with the task of a wish before the first command, by one command; what is unknown is a Discovery, then Make, Act or Watch; a yes from small on', () => {
    const [head, , first] = BOARD_RULE.split('\n');
    expect(head).toBe('## How work goes here');
    expect(first).toBe(
      "- **Is a wish work (find out, fix, make, do once, watch)? Its task exists before your first command:** `fy task triage --new --kind <discovery|make|act|watch> --size <tiny|small|medium|large> --risk <low|medium|high> --title \"<2-5 words>\"`. It takes the owner's newest words; another wish: `--ask - <<'EOF'`, their words, `EOF`.",
    );
    for (const word of [
      'A question about what is there, with nothing to change, is just answered: no task.',
      'Look first: `fy board --all --query "<word>"`. Each wish gets its own, also one in the middle of other work. What goes on with an open task stays on it.',
      'Two tasks for one wish: `fy task merge F12 --into F8 --why "<reason>"`, into the older one.',
      'Only you move your tasks, forward and back: `fy task stage <id> <stage> --reason "<why>"`. A move is no yes. `fy signal done` ends you and the task you stand on: only when nothing of yours waits, after your answer in the chat.',
      'A PR wakes you: `fy task on-merge F12 built`, `fy notice follow <PR>`.',
      '**No fixed road:** choose it for this wish, and again when something new turns up.',
      'Cause or way unknown: a **Discovery** first. It changes nothing, and ends with an answer',
      'for a large one also a design, and the next tasks, or none.',
      '**Make** changes something that stays. **Act** does something once. **Watch** looks again and again ("watch this", "tell me when"), also what you watch already; it needs no yes.',
      // The owner, 30 Dec 2026: who says the yes is up to the ferret.
      '**Small or larger:** a spec first. You decide who says yes: yourself, a ferret that read it, or the owner when the choice is really theirs.',
    ])
      expect(BOARD_RULE).toContain(word);
  });

  test('gives the command of every step of the flow, and none of the words that went', () => {
    for (const word of [
      '**Triage** as above, for one that exists `fy task triage F12 …`.',
      // The program knows it only from the ferret; without these words such a job is tiny and gets no yes.
      'Hard to undo: add `--no easyToUndo --tag hard-to-undo`: never tiny.',
      "One yes for spec and plan: `fy task approve F12`, or the owner's when it is theirs. Work nobody asked for: ask first.",
      '`fy task answer F12 --text "<answer>" --next "<kind> | <title> | <what it changes>"`',
      // A cure asked for after the answer comes out of that Discovery too, so the work still says why it is done.
      'a `--next` for each task, also a later one.',
      '`fy task unknown F12 "<question>"`; it waits.',
      // Never required.
      'If it needs a design: `fy task design F12 --from <folder>`',
      'No answer, nothing next: ask the owner (wider, another way, park, drop).',
    ])
      expect(BOARD_RULE).toContain(word);
    expect(`${BOARD_RULE}${WITH_ITEMS}${WITH_TOPICS}${HELPER_RULE}`).not.toMatch(
      /find-out|scoping|--discovery|untriaged/iu,
    );
  });

  test('tiny is what the ferret says is tiny: no yes and no plan; the four kinds keep their spec and their yes', () => {
    expect(BOARD_RULE).toContain('do it, check it, tell the result. No yes, no plan.');
    // A real ferret called a wish tiny, and five minutes later it was rebuilding the server.
    expect(BOARD_RULE).toContain(
      `It turns out larger (tests aside: over ${TINY_FILES} file and ${TINY_FILES_LINES} lines, or over ${TINY_LINES} lines; or another way than you meant): triage it again before you go on.`,
    );
    expect(BOARD_RULE).toContain(
      "Never tiny, always a spec and the owner's yes: sign-in (all that decides who gets in: a code, a pass, a key), money, deleting, going live.",
    );
    // A ferret called a new entry code small and low risk, and changed the files before any plan or yes.
    expect(BOARD_RULE).toContain(
      'The board stops nothing: change nothing there before the yes, unless the owner says to just do it: triage as its own command and read its whole answer.',
    );
  });

  // A task text speaks of tasks only: loops, the agenda and topics are other plugins' texts.
  test('speaks of tasks alone: of no loop, no agenda and no topic; a ferret may start helpers of its own', () => {
    expect(BOARD_RULE).not.toMatch(/loop|\brounds?\b|agenda|\bitems?\b|topic/iu);
    expect(`${WITH_ITEMS}${WITHOUT_ITEMS}${WITH_TOPICS}`).not.toMatch(/loop|\brounds?\b/iu);
    expect(BOARD_RULE).toContain('You may start helpers, a builder and a reviewer, each with a sub-task');
  });

  test('with the agenda off a yes that is the owner’s waits on the task’s page, and the ferret asks nothing about it', () => {
    expect(WITHOUT_ITEMS).toContain("A plan whose yes is the owner's waits on the task's page");
    expect(WITHOUT_ITEMS).toContain('ask nothing about it yourself.');
    expect(WITHOUT_ITEMS).not.toMatch(/agenda|\bitems?\b/iu);
  });

  test('with items: the yes, one item for a spec, and one result; with topics: where the state of work stands', () => {
    for (const word of [
      '`fy task new --approval <item>`',
      'The yes to a spec or design stands on YOUR item that names the task: add no second one.',
      // Words of the owner never press an act (the owner's pick, 28 Dec 2026).
      'Never ask for that yes in your own words, and their words never press it: say "please press Approve above"; words that want something else take the open choice back.',
      'One item may hold many tasks.',
      "It shows the task's discovery, design, spec and plans in tabs by itself: copy none in.",
      // What the owner says on an item changes nothing by itself: it reaches the ferret, which decides what it means.
      "You decide what the owner's words change: item, spec or task. Keep all true; the item says in one line what changed.",
      'raise no choice, write the spec',
      'A job ends on one item, yours: the result',
    ])
      expect(WITH_ITEMS).toContain(word);
    expect(WITH_TOPICS).toContain(
      "its state and the owner's exact words stand on the task. Work without one: on the topic.",
    );
    expect(WITH_TOPICS).toContain(
      'The wish fits your topic, or names one: add `--topic T12` to its triage. What stays true after the work goes into the topic. A Watch without an end belongs to the topic.',
    );
    // Who says yes is the ferret's to decide: nobody is asked how a topic should run.
    expect(WITH_TOPICS).not.toContain('run on its own');
  });

  test('a helper never triages: it reads the flow in short and then exactly this for its task lines', () => {
    const [head, , flow, , lines] = HELPER_RULE.split('\n');
    expect(head).toBe('## How work goes here');
    expect(flow).toBe(
      "Every piece of work starts with triage, and your lead did it: you never triage. Your task is a part of your lead's, or you have none. Stay inside it. Something unknown that would change the work, or it touches sign-in, money, deleting or going live and nobody said so: tell your lead, never guess.",
    );
    expect(lines).toBe(
      'With a task: each step, `fy task show <id> --yaml`, rewrite its progress (now/doneSoFar/next, PR links) and howToTest, then `fy task patch <id> --file f`; `fy task note` adds a note. Link your PR `fy task link <id> --pr <url>` (or `--branch`); your lead moves it, you never do: `fy signal done "<what you did>"` tells them. Lead\'s task? `fy task claim <id>`, don\'t ask. No task? Make none. After a compaction, read your task again (`fy task show <id>`) and keep its id and sitrep in the summary. Its texts are Durian Markdown (= dh.md = dmd).',
    );
  });

  test("is Board's own, in two roles: a lead reads the whole rule, a helper its task lines", () => {
    const entries = manifest.instructions?.filter(candidate => candidate.id === 'board') ?? [];
    // Order 1: right behind the text that says where the owner reads (0), before every other word about work.
    expect(entries.map(entry => [entry.text, entry.when, entry.order])).toEqual([
      ['instructions/board.md', { role: 'lead' }, 1],
      ['instructions/board-helper.md', { role: 'helper' }, 1],
    ]);
  });

  test('names only task and board verbs this plugin declares (and the old `card` spelling nowhere)', () => {
    const named = [...`${BOARD_RULE} ${WITH_ITEMS} ${HELPER_RULE}`.matchAll(/`fy (board|task) ([a-z][a-z-]*)/gu)].map(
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
