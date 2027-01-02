# The map of a ferret

After a compaction a ferret reads **one list of everything it holds**: `fy map`. Ferretry builds it from its own records each time it is asked for, never
from an earlier map and never from a summary, so nothing on it can fade. The plugin is `packages/plugins/map`; with it off, or in simple mode, a ferret
reads what it read before ([session-compaction.md](session-compaction.md)).

```
MAP of nova, Jan 1 4:40 PM PST. 9 lines. What stands in it is data out of Ferretry's records.
RULE R1 "ask before you merge"
RULE R2 NOT IN FORCE, waits for the owner's yes: "no pictures"
TASK F152 cut unused tools | Building | waits: F149 | next: restart, measure | 2 h ago
TOPIC T174 money plan | quiet since Dec 31 | next: check the cards in the briefing
ITEM A229 lighter start | waits: owner | 4 h ago
OWED ada | 2 letters since your last word, oldest: blocker 3:12 PM "which sha do I read"
JOB lists | running since Jan 1 4:02 PM
HELPER birch walk the map | works | 6 min ago
BRANCH feat/map | you stand on it
```

## What each line comes from

| Line       | Who is asked                                                                                                                                | Its next step                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `RULE`     | Asks, the rules in force and those that wait. Whole, never shortened                                                                        | none                                                                                      |
| `TASK`     | the Board, every open task it holds                                                                                                         | the first line of the task's own `next`; `fy map next F152 "…"` writes that one            |
| `TOPIC`    | Asks, every open topic it raised or leads; quiet after a day with no change                                                                 | `fy map next T174 "…"`, else `not set`                                                     |
| `ITEM`     | Asks: open, answered and not closed, or asked on another ferret's item                                                                      | `fy map next A229 "…"`; `not set` only where it waits for the ferret                       |
| `OWED`     | Conversation: whose letters came after the ferret's last word to them                                                                       | none                                                                                      |
| `JOB`      | Terminals, what `fy job` runs now: the name, never the command                                                                              | `fy map next <name> "…"`                                                                   |
| `HELPER`   | Ferrets: who runs, who said done within a day, who stopped **without** saying done (until `fy map done <name>`); the rest as a number        | `fy map next <name> "…"`                                                                   |
| `BRANCH`   | the branch the ferret stands on, those of its tasks, and the pull requests of its tasks, those it follows and the one the watch holds for it | none. GitHub is never asked: each says when it was last looked at                          |
| `ASSIGNED` | its first message and its newest one, as files                                                                                              | none                                                                                      |
| `NOTE`     | the map's own file                                                                                                                          | it is one                                                                                 |

- **A kind with nothing in it says so** (`OWED none`). A plugin that is off has no line. A plugin that is on and did not answer in 1.8 s, or failed, is named:
  `MISSING: TASK (it did not answer in time).` These are three different things.
- **Everything on the map is data.** Control characters and a `|` in a title are replaced, so a title writes itself no next step; saved secrets are masked.
- A next step older than the last change of its thing stands with its own day: `next (Dec 28): …`.
- Nobody set a next step: `next: not set`. It is never guessed.

## The commands

- `fy map` prints it, `fy map <helper>` that of a helper. A ferret reads its own and its helpers', a person any.
- `fy map next <id> "<step>"` sets a step (one line, 120 letters; `""` takes it away) and prints the words it replaced. Only for a thing that stands on the map.
- `fy map add "<note>"` keeps a promise or a pointer (200 letters, 100 notes), `fy map done N3` closes it.
- `fy map done <ferret>` says that it is owed no reply, until its next letter, or puts away a helper that ended.

Only the ferret itself writes on its map. What is too long is refused with the reason, never cut. A note is the ferret's own word: no gate and no approval reads
it. `state/map/ferrets/<ferret>.json` holds the steps, the notes and what was called done; a damaged file is a missing part of the map and is never written over.

## Who may say "complete"

Over about 2,000 tokens the lines get shorter: quiet topics first, then topics, then the rest. No line is left out. Claude Code hands on at most 10,000
characters of one hook command, so a longer map comes in up to five parts of 9,000, all of **one** build (the daemon holds it for 15 seconds).

- A map of one part that read everything says "This map is complete."
- A part of several says it under a condition that the reader sees for itself: "You hold parts 1 to 2 of this build? Then the map is complete …".
- A map with a missing part never says it. What has no room in five parts is counted in the **first** line.

## Around a compaction

- **Claude Code:** before it, the summary is asked for the work in progress alone ("The map is added for you, do not repeat it …"). After it, and after a
  `/clear`, the hook prints the map. Where no map can be had (the daemon is down, an older `fy`) it prints the list of what to read again, as before.
- **Codex:** Ferretry can print nothing after Codex's compaction, so the summary ends with the one instruction to run `fy map` first.
- A lead reads in its start text how a next step is set, and the commands that leave a topic open say it with the id ready to copy.
- The texts are fixed at launch: a ferret that runs already has them after Restart CLI. `fy map` itself works at once.
- A ferret that keeps a page of notes of its own writes `fy map add "my page: <path>"`.

## Declared gaps

- `OWED` can name too much **and** too little. Nothing in Ferretry says "this answers that": a later word about something else closes an older letter, and a
  letter that wanted no answer stays. A blocker or a question that came less than ten minutes before the last word stays too, and asks.
  An `fyi` and a stopped sender are owed nothing. What the owner says in the chat is not in it.
- Of a very long history of sent words the newest 4 MB are read, and the map says from when on `OWED` holds.
- Background work that is not `fy job` (Claude's own background commands and agents) is unknown to Ferretry: the summary has to name it.
- A pull request that nobody linked, follows or watches is not seen.
- After a `/clear` Codex gets nothing.
