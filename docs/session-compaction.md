# Session compaction readout

How a session's context compaction reaches a reader. The contract is `SessionCompactionSchema` in
`packages/protocol/src/lib/session-live.ts`; the daemon's rules are `packages/daemon/src/lib/session/live/compaction.ts`.

## What is real and what is absent

**Current Claude Code reports its own compaction progress; Codex and older Claude Code do not.** While
compacting, Claude Code paints, in its pane:

```
✢ Compacting conversation… (7m 14s · ↓ 37.4k tokens)
  ▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱ 49%
  ⎿  Tip: Use /btw to ask a quick side question without interrupting Claude's current work
```

Codex paints `• Compacting (3s • Esc to interrupt)` and nothing more, and writes no record until its
`compacted` record lands.

- **Running** is read from the pane, and only when the line has its glyph (`✢`, `✻`, `•`, …), its
  `Compacting` verb and a clock-or-interrupt parenthetical. Prose that merely says "Compacting" never
  starts one.
- **`percent` is the harness's own number.** It is read from the bar line **directly under** the
  Compacting line — filled/empty block glyphs, then a whole `0–100` percentage that ends the line —
  and nowhere else. **`tokensWritten`** is the `↓ N tokens` counter in the Compacting line's
  parenthetical (an `↑` counter is not one). Both are optional on the `live` frame and absent when the
  pane paints neither. They are re-read every sample, never remembered: a pane that could not be read
  carries no percent rather than a stale one.
- **Nothing is estimated.** With no `percent` a reader shows a spinner, the real clock and "Usually ~Ns
  here" — never a percentage derived from elapsed time. (The protocol no longer has an estimator.)
- **`expectedMs`** is how long a compaction usually takes here: the median of the compactions this daemon
  watched from start to end (kept by Usage in `compaction-history.json` under its state folder and asked for
  through the `ferrets.compaction-history` hook; `basis: history`). With
  none yet it is a fixed prior: 60 s for Claude, 40 s for Codex (`basis: typical`). Those priors are
  assumptions, not measurements. A reader shows it only when there is no real `percent`. A damaged history
  file reads as none and is left as it is (Usage carries on, and records nothing until it is repaired or
  removed). The v4 history is carried over by the v4→v5 converter; a 5.0 preview home's earlier history under
  the ferrets' state folder is accepted as lost, so its estimates start from the typical durations again.
- **Done** is read from the transcript's own boundary record (Claude `system/compact_boundary`, Codex
  `compacted`), so it survives a reload for as long as the record is in the tail the daemon reads.
  `tokensBefore` and `tokensAfter` are the harness's stated counts when it states them, else the context
  size of the usage records either side of the boundary; either may be absent, and a reader shows only
  what is present.

A compaction nobody is streaming (`?live=1`) is not measured, so it adds nothing to the history.

## Fixtures

`packages/daemon/tests/fixtures/compaction/claude-2.1.28x-compacting-progress.txt` is built from the exact
text (glyphs included) of a live Claude Code 2.1.28x pane while it compacted; the surrounding lines of that
frame are filler. The bar-less Claude frame and the Codex frame are reconstructions of the documented
shapes. If a harness version changes its wording, the tests will not notice; capture a real frame and add
it before trusting a new version.

## What a ferret reads again after its context is lost

**While the map is on ([map.md](map.md), it is unless somebody switched it off) a ferret reads that one list in place of everything below**, and the summary is asked for
the work in progress alone. What follows is what a ferret reads with the map off, and what Claude's hook prints when no map can be had.

A ferret that loses its context owes the same things afterwards: its assignment, the messages it still owes a reply to, and
what the plugins that are on have for it (its task; the owner's rules, its topics and open items, which `fy agenda all` prints on one page). The
frame is written once, in `packages/core/ferrets/contract/compaction-text.ts`, and names no plugin: each plugin hands in its own lines
([launch-settings.md](launch-settings.md)), so one that is off is not spoken of. Each harness hands the text over its own way.

| Start                                       | Claude Code                                                                              | Codex                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compaction                                  | `SessionStart` hook, matcher `compact`: the page, opening "You were just compacted…"     | The compaction prompt ends the summary with the same lines                                                                                                                                                                                                                                            |
| `/clear`                                    | `SessionStart` hook, matcher `clear`: the same page, opening "Your context was cleared…" | **Nothing** (declared gap): the four Codex hooks Ferretry installs (`Stop`, `PermissionRequest`, `PreCompact`, `PostCompact`) only report and print no text, and it installs no `SessionStart` hook (a unit test pins both). Whether Codex would hand such a hook's text to the model is not measured |
| Resume (a restart, a copy to another login) | Nothing printed, on purpose                                                              | Nothing printed                                                                                                                                                                                                                                                                                       |
| First start                                 | Nothing printed (the assignment is the first turn)                                       | Nothing printed                                                                                                                                                                                                                                                                                       |

- **A clear needs no conversation file.** After `/clear` Claude goes on in a NEW conversation file, which Ferretry does not follow
  for every login (an API-key login included). The hook is Claude's own and runs in the ferret's pane: while the agenda is on it asks `fy agenda all`
  with the ferret's `FY_SESSION_ID`, so it arrives for every login, whichever file Claude writes to.
- **A resume prints nothing.** A resumed conversation comes back whole, the earlier page included, so a second copy would double it
  and tell a ferret it lost something it still holds. The one resume that loses its context is a start that finds no conversation to
  resume: that is a fresh start, and a fresh start prints nothing (a first start must not either; a hook cannot tell the two apart).
- A hook that cannot reach `fy` (missing, failing, silent for 4 s) prints the plain re-read sentence instead, with the same true
  opening, and always exits 0.

### What the texts name, and why not `fy logs --turn`

- **The assignment is a file**: the text names `<ferret's session folder>/turns/turn-001.md` (only if it is there: a ferret started by hand
  may have none). The folder is `FY_HOME` + `state/ferrets/sessions/` + the ferret's id (Claude's hook builds it from `FY_HOME` and
  `FY_SESSION_ID`; Codex's prompt takes it from the launch's readable folders and says so when a launch has none). `fy logs <id> --turn 1`
  is NOT named any more: the reader finds a turn only where the transcript says one **started**, which Claude's transcript never does
  (every Claude ferret got `turn_partition_unavailable`, measured on a server), and it counts from zero where Codex's does, so for Codex
  `--turn 1` was the second turn, not the assignment.
- **After a `/clear`, the long messages are files too**: Ferretry follows the ferret into the NEW conversation, so `fy transcript <id> --tail`
  shows only what came after the clear. The text names `turns/turn-002.md` and later and `channel/queued-*.md` (read the newest first),
  keeps the transcript line with what it shows, and says plainly that short messages sent before the clear are not listed anywhere. After
  a compaction the conversation is the same one, so its transcript line is unchanged.

The page `fy agenda all` hands over after a compaction or a `/clear` also holds the owner's rules first (`docs/agenda.md`, "The owner's rules a
ferret keeps"): they are never the part the 8 KB limit cuts, and a daemon without the route gives the page as it was.

### The texts name the owner's rules (while the agenda is on)

The three texts a ferret reads after it loses its context (the summary request, the re-read list and the page the hook prints) name the
owner's standing rules beside its topics and items, so a ferret that holds a rule and no topic still knows to look:

- **The summary is asked to keep them**: "the rules in force from the owner (their ids and words)" sits in the keep text, and the re-read sentence
  names "the rules" too.
- **The re-read list** (Codex always; Claude when the page cannot be had) names `fy agenda rules`; a lead's also names
  `fy agenda all`, which prints the rules first. A helper, which raises nothing for the owner, is told of its rules alone.
- **The page** (Claude, after a compaction and after a `/clear`) says "Your rules in force are printed below", and to a lead that everything it holds open is there too.

With the agenda off the rules themselves stand in the list instead (`docs/agenda.md`). They are the owner's own words inside a shell command, so Claude's
hook spells out every quote, percent sign and backslash: nothing in a rule can end the text or run.

What the page prints when the topics are late is not in this text: `fy agenda all` itself decides it (`packages/core/asks/cli/lib/all.ts`).
