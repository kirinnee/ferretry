# The planning skill

**Every ferret gets a skill named `ferretry-planning` while Board is on.** It teaches the same method to a lead and to a
sub-ferret, on Claude and on Codex: split work into one-agent units, start every ready unit at once, keep proofs
cheap, and show the impact of new work before it starts. Board owns it (`packages/plugins/board`); the launch is
[launch-settings.md](launch-settings.md); the board it plans for is [board.md](board.md).

## What a ferret gets

| Part          | What                                                                                          |
| ------------- | --------------------------------------------------------------------------------------------- |
| `skill`       | The folder `ferretry-planning/` (one `SKILL.md`), linked into the ferret's home as `skills/`. |
| `instruction` | One line: "Before you plan, split or start work, read the ferretry-planning skill."           |

Both come from Board's `launch.parts` hook, so they reach every launch: a start, a resume, a revive, a move. They are
**always on while Board is on**. There is no profile or config switch; an opt-out is a later, separate decision.

## Where the text lives

- The text is compiled into the binary: `daemon/lib/work/planning-skill/text.ts`.
- At a launch Board writes it into its own state tree, `state/board/planning-skill/ferretry-planning/SKILL.md`, when the
  stored file is missing or differs, then shares that folder (`roots.share`, `permissions.shareTrees`). A new release
  replaces last release's text on the next launch.
- A harness the family table does not record gets neither part. A launch that cannot write or share the folder starts
  without the skill and logs one fixed sentence: no path and no store message.
- The name `ferretry-planning` is reserved. A configured skill of the same name competes for the same folder in the ferret's
  home, and a launch keeps the first skill part it receives for a name. Do not give a configured skill that name.

## The method it teaches

Eight sections, in order: shape the intent; split into one-agent units (six tests: same file, hub files, lock files,
needs then waits, small enough, design first); waits are per step; run at full parallelism; the test ladder; trains;
joining new work; Board's commands.

The text is **generic**. It names no project's commands. Where a project keeps its own (test servers, test
configuration), the skill tells the ferret to look in that project's `AGENTS.md` or `CLAUDE.md`.

## Rules the text keeps

- No line of the whole file is over 28 words, frontmatter included. A test counts them.
- Every section carries one short example. A test checks it.
- It uses Board's words: "task" and "stage".
- Section 8 names only commands that exist. When Board ships its unit, train and join commands, those steps add one line.

## Declared gaps

- The skill cannot make a ferret read it. The instruction line asks, nothing enforces.
- The text is the same for every project; a project's own planning rules stay in its own files.
