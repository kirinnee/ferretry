/**
 * The planning skill every ferret gets while Board is on (owner ask, 20 Dec: teach ALL ferrets how to schedule work and run
 * it at the highest safe parallelism). The text is GENERIC: it names no project's commands; where a project keeps its own
 * (test servers, config names) the skill says to look in that project's AGENTS.md or CLAUDE.md.
 *
 * Compiled into the binary and written into Board's own state tree at boot (`adapters/planning-skill-tree.ts`); the doc is
 * docs/planning-skill.md. Short lines, answer first, one rule a line. The words are Board's: "task" and "stage".
 */

/** The skill's folder and frontmatter name. */
export const PLANNING_SKILL_NAME = 'ferretry-planning';

/** The one line a launch's instructions carry: it points at the skill and does not repeat it. */
export const PLANNING_SKILL_INSTRUCTION = 'Before you split work or start helpers, read the ferretry-planning skill.';

/** The section headers, in order: a test pins that each is in the text. */
export const PLANNING_SKILL_SECTIONS = [
  '## 1. Shape the intent first',
  '## 2. Split into one-agent units',
  '## 3. Waits are per step',
  '## 4. Run at full parallelism',
  '## 5. Keep tests cheap: the ladder',
  '## 6. Ride in trains',
  '## 7. Join new work',
  '## 8. Board commands',
] as const;

/** The longest line the skill may carry, in words: a line a reader cannot take in at a glance is split. */
export const PLANNING_SKILL_MAX_LINE_WORDS = 28;

export const PLANNING_SKILL_TEXT = `---
name: ${PLANNING_SKILL_NAME}
description: >-
  How to plan, split and schedule work for speed.
  Use it before you split a task, start helpers,
  choose how much to run in parallel,
  build a merge train or pick a test strategy.
---

# Plan work for speed

A plain question and a tiny job need none of this.

**The answer:** split the work into one-agent units, start every unit whose waits are done at once, and keep each proof cheap.

One agent owns one unit. Units that share no file run side by side. Finished units ride together in a train.

## 1. Shape the intent first

Nothing joins the work path unshaped. Triage it before you split it.

- Say what is asked, in one line.
- Say what is unknown. Something unknown that changes the work is a Discovery task first, never a guess.
- A Discovery changes nothing. It ends with an answer and the next tasks, and each of them is triaged too.
- Name the smallest proof that shows the ask is met.
- Ask the owner only what a person must decide. Pick the recommended answer for the rest and say which one you picked.

Example: "make search faster" is not shaped. "Search of 10,000 tasks answers under 200 ms; measure it first" is.

## 2. Split into one-agent units

A unit is the work ONE agent does, in order, on one branch. Check every unit against these six tests.

1. **Same file, same unit.** Two steps that edit one file belong to one agent.
2. **Hub files do not count.** A hub is an index or a registry.
   Give each unit one registration line there. Keep its real code in its own module.
3. **Lock files belong to the train.** Lockfiles and generated hash files are not unit work. A unit commits only the lock change its own dependency edit needs.
4. **Needs, then waits.** If B needs code A adds: same package means same unit; otherwise B waits. A publishes its contract first so B can start early.
5. **Small enough.** About one day or 1,500 lines at most. Bigger: split along file lines, with a wait between the halves.
6. **Design first.** A unit with an open design waits on a short spec check: the owner's yes, or the recommended pick.

Parallel only if disjoint: two units run at once only when they share no file.

Example: five steps edit one parser file and one test file. That is one unit with five steps. It is not five units.

## 3. Waits are per step

A wait belongs to a step, not to a whole unit. Start every step whose own waits are done.

- A step that waits on another unit's merge may still be coded now, on a branch stacked on what it waits for.
- Only its merge waits.
- Units on the critical path code early for this reason.
- Waves are a picture of the order. They are not a gate.

Example: step 2 needs unit A's contract and step 3 needs A's merge. Step 2 starts as soon as the contract is published.

## 4. Run at full parallelism

Speed comes from running every ready unit at once, so do not queue what could start.

1. Start one agent per unit, and start every ready unit in the same moment.
2. The same agent does its unit's steps in order and makes one commit per finished step.
3. Brief each agent fully: its goal, its files, its waits, what to report. It knows nothing else.
4. Stop an agent when its unit is done. An idle agent costs money and CPU.
5. Do small things yourself. A unit that is one command is not worth an agent.

Check the machine's load and the project's capacity before you start the last few units. Never raise a limit to make room.

Example: six units are ready and capacity is four. Start four now, and start the other two as soon as one finishes.

## 5. Keep tests cheap: the ladder

Run the smallest test that proves the step. Climb only when it passes.

1. The tests of the files you changed (seconds).
2. The tests of the package you touched.
3. Integration and system tests, once per finished step. Use the project's test servers if it has them.
4. The full suite only in the merge train's CI. Never run it on your own box.

- Commit per finished step, not per edit. Every commit can run a full type check.
- Run one browser test file at a time, and close any browser a run leaks.
- Look in the project's AGENTS.md or CLAUDE.md for its own commands and servers. Use those, not a guess.

Example: you changed one parser file. Run that file's test first, then the parser's package, and only then the integration tests.

## 6. Ride in trains

A train is a set of finished units that share no file. They merge together.

- One red stops one unit, not the whole train.
- Keep the train's units disjoint. Two units on one file never share a train.
- Give each feature its own doc, so many PRs stop editing one hot file. Add one link line to the shared doc.

Example: a unit that edits docs/board.md for its feature moves its text to docs/<feature>.md and leaves one link line.

## 7. Join new work

When a new intent arrives, shape it first. Then show its whole impact before any work starts.

1. Work out ALL the work it needs, as units with their steps.
2. List the units it invalidates or supersedes.
3. List the waits, in both directions: what it waits for and what now waits for it.
4. List the file clashes with units already running.
5. Show that list to the lead or the owner. Start only after it is shown.

Example: a new ask edits the parser that unit B is changing. The list says B must finish first, so the new unit waits on B.

## 8. Board commands

Board keeps your task, its stage and its notes.

- \`fy task show <task id>\` reads a task. \`fy board status\` says whether the board is on.
- \`fy task triage <task id>\` comes first. \`fy task answer <task id>\` ends a Discovery and makes the next tasks.
- \`fy task note\` records a unit, its waits and its files on the task, where the next reader finds them.
- Board's own unit, train and join commands are still to come.
- Until they ship, do sections 2, 6 and 7 by hand. Write the result in the task's notes.

Example: write "unit parser: files a.ts, b.ts; waits on unit config" with \`fy task note\`, so the next reader needs no guess.
`;
