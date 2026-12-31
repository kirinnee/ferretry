# Moving a ferret to the other harness (Claude ↔ Codex)

A ferret running on a Claude login can move onto a Codex login, and back, **keeping its conversation**.
Ferretry does this by **converting** the conversation into the other harness's own transcript format. No
model is involved: the conversion is a pure rewrite, checked by the target CLI before anything switches.

- **PWA:** Actions › **Move to Codex…** (or **Move to Claude…**). The sheet shows a preview first.
- **CLI:** `fy ferret move <id> --agent <codex-or-claude runtime> --convert`. Add `--preview` to see the
  preview and change nothing.
- **API:** `POST /v1/ferrets/:ferretId/conversion-preview` `{agent, model?}` for the preview; the move is the
  ordinary `POST /v1/ferrets/:ferretId/move` with `conversation: "convert"`
  (`packages/protocol/src/lib/session.ts`).

A same-harness move or Restart never converts: it resumes the transcript as it is
([launch-settings.md › The conversation](launch-settings.md#the-conversation)). Without `convert`, a
cross-harness move is still refused (`409 harness_mismatch`), and the refusal names `--convert`.

## A Claude ferret moved to another Claude account

Claude Code writes `session-owner` records (`accountUuid`, `organizationUuid`) into a conversation and stops a resume whose
owner is not the signed-in account, at "This session belongs to another account". So the move finishes by itself: when a Claude
ferret is relaunched on a login whose account is not the conversation's owner (a move, or a runtime switched to another
login), the claude-code plugin writes a **copy** of the conversation under a fresh id in the shared history, written whole under
a temporary name and then renamed, with every `session-owner` record naming the target login, and resumes that copy. The source
file is never edited; the new id is the ferret's conversation from then on, and a second resume of the copy changes nothing.
The target's two ids come from Logins (`LoginKind.account`, read from the login's own account file: ids only, never a token or an
email). The same account, or a conversation with no owner record, changes nothing. When the owner is another account's but the
target's ids cannot be read, or a helper (the Agent tool) the conversation started may still run (no finished notice for it is in the
conversation), or the helper folder holds a link or a file of an odd kind, or the copy would pass 256 MB, the launch is refused
with one plain sentence and starts nothing; a relaunch on the runtime and login the last launch ran on never refuses, whatever the account file reads now (a launch record from before the login was kept names the runtime alone, and the same runtime is then the same login).
**Helpers move with the conversation.** Claude Code keeps each helper's transcript in `<conversation>/subagents/agent-<id>.jsonl` and `agent-<id>.meta.json` (measured on 2.1.337 and 2.1.353; the files hold no owner record, and a copy resumed without them goes on and answers). A copy carries exactly those two kinds of file that are there, under the new id, with the same rewriting as the main file (the lines name the parent conversation's id) and each written whole and exclusive BEFORE the main copy gets its name, so a crash leaves strays under an id nothing resumes, never a half conversation, and a failure after them takes them back. A helper whose file is missing changes nothing (it may have been tidied away). Other folders in there (`model-calls`) and beside it (`tool-results`, `precompact.json`, `custom-title.json`) stay where they are: the source is never written, and its old lines name them by full path. A helper "may still run" when it was started (its launch was answered `async_launched`, or a finished one was spoken to again: the result of that message holds `resumedAgentId`) and no later `<task-notification>` naming its task id follows in the conversation or in a helper's file; the records are read in order, so a helper finished once and spoken to again runs until its second notice. A helper cut off by Restart CLI is ended by Claude Code's own notice at the next start. A helper file that got shorter or vanished while it was read is a file that changed: refused, nothing written. The Warden tells a refusal of the conversation itself (too large, odd file, not found) as refused for good; "a helper may still be running" and "a helper file changed while it was read" pass with time, so the Warden keeps the command and the retry for them.

The 256 MB bound applies only to a copy (an ordinary resume reads the owner records in windows, whatever the size); the transcript is found under the logical or the physical (linked-folder) spelling Claude keys it by, the copy is written beside it, the launch record names that folder (`project`) so Ferretry's own transcript reader (the mailbox's proof of a send) opens the file Claude resumes, and a conversation found under neither is said, not skipped. Nobody ever chooses
"Change login".

**A move asks first.** Every one of those refusals is also a read-only question the harness answers (`Harness.resumeRefusal`: the refusal's own sentence, or nothing). A move onto another login asks it BEFORE it writes or stops anything, and again right before the live pane is let go (a ferret that only wrote more still goes; one that ran a subagent in between does not). A no is a `409 conversation_unresumable` that ends "Nothing was changed.": the ferret stays alive where it is, the record untouched. A question that breaks is a refusal, never a yes; a harness without the question keeps the launch's own check.

That copy is written BEFORE the launch, so the launch already names it. Claude can also make such a copy by itself while a ferret
runs (its "Copy and continue" screen) or start another conversation (`/clear`); Ferretry then follows the conversation Claude
reports when the new file's own lineage line (`derived-from`) proves it came from the held one (an older Claude without it: a copy whose
carried records name the held conversation), so messages are read in it and a Restart resumes it ([launch-settings.md › The
conversation](launch-settings.md#the-conversation)). Gaps: `/resume` onto an older conversation inside Claude is not followed,
because nothing proves it was this ferret's, and an older Claude's `/clear` (no lineage line) is not followed either. A background `/fork` is
never followed and never reports (`CLAUDE_JOB_DIR`).

## The Move page

The page is one panel on the page's own paper, as wide as its text column: **Login** and **Model** and one line ("Its chat goes
along. A command it is running now would end."), then Cancel and **Move**. There is no review step: what is left to decide (a running
command, a smaller window) is asked after the press, where it is true. The Model is the app's own drop-down (`ModelSelect`): the
login's usual model first, the models the chosen login offers by name, the 1M kind as an entry of its own, and "Another model…"
last, which alone opens a text field. What is checked and told, the current login and the window note are folded under Details.

**The Login list** (Runtimes' panel in the `ferrets.move-account` slot) speaks in the words of the runtime tiles. The page opens on
ANOTHER login, so Move can be pressed at once: the ready one with the most room (it can start, nobody has to sign in, it is not spent, and
it has a reading). Not known is not much room: a login with no number, one that needs a sign-in or one that cannot start is never chosen
for a person, and when nothing is chosen one line says why: "No other login is ready to take it." only when every other login cannot
start, needs a sign-in or is spent, else "Choose a login. What is left on them is not known yet." (Usage off, a failed or a missing reading).
The choice is made once, when the list is first drawn with its numbers; numbers that arrive later never move it, and a choice a person
makes is never replaced: if that login is no longer offered the box is emptied, not filled with another. The form stays in the page,
hidden and inert, while the ferret is being moved and while a question is asked, so Back (or a move that did not go through) finds the
box, the choice and the login the ferret is on exactly as they were.
The Model stays the ferret's own wherever the chosen login has it. Under the box is one line of what is left ("87% left · refills in 3 h");
there is no Check now and no text about sign-ins or quota. Each row has one second line (model, what is left, or "needs sign-in"); the
ready login with the most room is on top, then those that wait for a person, then those that cannot start, and the one the ferret is on
last, marked "now". The ferret's own runtime is read from the first value the page hands the panel, so the slot's contract is unchanged.

## A move that finds the ferret running a command

The move route looks at what the ferret runs immediately before it writes, and refuses (`409 move_refused`, the inventory as
`inflight`) when something is not known safe to lose. The **Move** page answers that refusal with ONE calm panel, never a wall of
program words:

- The heading names the ferret and counts only what ends ("Willow is still running a command"; a real `fy job` is not counted); under it, from login to login in one line.
- At most three lines, each one command in plain short form (`git clone`, never the path) with its age and what becomes of it:
  **ends**, or **goes on** for a real `fy job` (its attachment is let go and the job itself is untouched). **"Job" is the word for a
  `fy job` only**; everything else the agent runs is a command.
- One sentence that names what ends and what goes on: "Moving now ends git clone. The job goes on. Willow is told what was cut." (three or more ending commands are counted, not named) A refusal that names nothing the page can read says it
  could not check, and the press stays.
- **Move now** and **Back**. The whole commands (each with a copy button), the numbers and the daemon's own inventory sit folded
  under **Details**.

**One command is one line.** The process table lists every process below the pane, and a command is several of them (Claude runs
it as a tool shell with the program below it, and that program's own children below that). The daemon's refusal gives a tool
shell and everything below it ONE item (`describeInflight`): named by the shell's own command, as old as the oldest of them,
as dangerous as the worst, blocking when any of them does; a Codex command and what it started are one by their parent chain.
The terminal's table and the report still list every process. Codex's footer line ("N background terminals, all listed above")
is no command and no count on the panel; terminals nothing else names read "a background terminal" / "N background terminals". Part of what
runs that could not be checked, beside commands that were read, adds "There may be more: Ferretry could not check everything."; an
agent the daemon only knows to be in the middle of its turn says that instead of "could not check".

**Move now** is the same flag as Restart's "Restart anyway": it asks again with `forceInflight: true` under a new request id, so
the daemon journals it (`session.move_forced`) and the replacement agent is told which commands were cut, once, in the restart
notice (`restart-notice.ts`: look at what it did, run it again if you still need it). Two presses are one move (the page locks and
the id is the same). The press belongs to the target: it rides a smaller-window question that follows, and is forgotten when the
account or model changes. A helper process of the agent's own and a kept `fy job` never refuse a move. There is no browser-side
decision about what is safe: the daemon's refusal is what puts the panel on screen.

## Who moved it, and a relaunch that fails

- **Who.** `session.migrating` and `session.migrated` (and `session.migrate_failed`) carry `by`: `owner` (the CLI
  or the app), `session:<id>` (a ferret that called the move, by its session id) or `warden` (the Warden's own
  move). The Warden's token cannot call the route; its moves are labelled by the Warden itself.
- **A refused move** is journalled as `session.move_refused` (`to`, `verdict`, `cause`, `blockers`, `by`) and changes nothing else.
- **A restart** is the same move onto the same login, so it carries `by` too: the person who asked
  (`owner`) or the ferret that ran `fy restart` (`session:<id>`). A restart that has to wait for a busy
  ferret keeps who asked in the queue and names them when it finally runs.
- **A failed relaunch.** The record is restamped onto the new login before the harness is relaunched, and the
  old pane is stopped before the new one starts, so a harness that is alive after a failed relaunch is usually
  the NEW one. The record is put back only when the pane registered for the session is provably the same one
  that served before the move (same pane id, pid and process start, and that pane is alive now: a registration that names a dead pane, or a
  replacement that started but never registered, proves nothing): then no replacement was ever started and
  the old login is still serving. Only the fields the move restamped are put back (login, harness, model,
  command, conversation lineage, migration history); a rename, the session credential or any other write made
  since stays. If the pane changed, the new harness started but its hand-over message was not delivered: the
  record keeps the new login and the failure says so. If the pane cannot be identified, the record is left and
  the failure says to restart the session. If an automatic retry was scheduled instead, the record keeps the
  new login because that retry needs it.
  GAP: a relaunch that rotated the session credential and then failed before a new pane was registered leaves
  an old pane holding the credential it was launched with; restart that session.

## What stays the same

- The ferret keeps its **id, folder, journal and name**. Only the login, the harness and the conversation file change.
- The **original transcript stays on disk**, untouched. The config records where the converted one came
  from (`config.conversion`: harness, conversation id, file, converter version, turns kept and left out),
  and the journal's `session.migrating` says `conversation: "converted"` with `convertedFrom`.
- **Restart afterwards resumes the converted conversation** (Codex `resume <thread>`, Claude `--resume <id>`).
  The lineage is kept across Restarts and dropped by _Start fresh_.

## What crosses, and how

| In the source                                                                      | In the target                                                                                                                |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| What the person said                                                               | The person's messages, in order, with their timestamps                                                                       |
| What the agent said                                                                | The agent's messages, in order                                                                                               |
| Shell commands (Claude `Bash`, Codex `exec_command`/`shell`) with their output     | The target's **own shell tool call** with its output (`Bash` ↔ `exec_command`), output kept to 6,000 characters              |
| Every other tool call (Read, Edit, apply_patch, MCP tools, web search, subagents…) | A **text line** in the agent's turn: `[ran Read: notes.txt] →` and up to 600 characters of the result                        |
| Images and files the person attached                                               | A reference line. An embedded file is **saved** in the ferret's folder (`conversions/<new id>/`) and the line gives its path |
| Ferretry's turn pointer ("Read the file …/turns/turn-007.md…")                     | The message that file holds, when it is this ferret's own hand-off document                                                  |

The target's history opens with a notice saying it was moved from the other harness, that other tools are
shown as text and may not exist there, and — when history was left out — `[earlier history omitted: N turns]`.

## Honest limits

- **Tool semantics become text.** Only shell commands stay structured. The target can read what happened,
  but it can't re-run or continue a Read, an Edit or an MCP call from the old harness, and tool names in the
  history may not exist in the new one.
- **Thinking is dropped.** Claude's thinking is signed for Anthropic and Codex's reasoning is encrypted for
  OpenAI; neither provider accepts the other's. The preview counts how many were dropped.
- **Subagents and sidechains are dropped.** A subagent's own conversation is not carried. A subagent's
  _result_ that came back into the main conversation (Claude's `<task-notification>`) is carried as a message.
- **Harness notes are dropped.** Reminders, environment and AGENTS.md blocks, skill listings, meta records and
  Codex developer messages — the target injects its own.
- **Compacted history stays compacted.** Like the source CLI itself, a conversion starts from the newest
  compaction: its summary becomes the first message and only what followed it is carried.
- **Size is bounded.** The newest **whole turns** (one thing the person said and everything done about it)
  that fit **60% of the target model's window** are kept; the rest is headroom for the target's own prompt,
  tools and further work. Tokens are estimated at 3 characters each, which errs towards keeping less. If the
  newest turn alone is too big, its opening message is shortened and its newest work kept. The preview shows
  the counts; no separate _context downgrade_ confirmation is asked.
- **Effort, fast mode and extra harness flags reset** to the target login's own settings: the two harnesses
  name them differently.
- **Attachments are references.** An image is not re-sent to the new model as an image; the agent can open
  the saved file with its own tools.
- **Claude's side folders** (file history, todos) and Codex's thread database entries are not converted.

## The validation run — nothing switches until the target accepts it

Before the ferret is touched, the daemon runs the **target harness CLI itself** (the binary harness
discovery finds, `harness.paths` / `FY_<HARNESS>_BIN`) non-interactively on a throwaway copy:
`claude -p --resume <id>` or `codex exec resume <id>`, in a throwaway home under the system temp folder,
with its model pointed at a loopback stub on 127.0.0.1 that answers "OK"
(`packages/daemon/src/adapters/transcript/conversion-check.ts`). No login, no token, no network: every
proxy variable points at a closed port.

It counts as accepted only when the CLI exits cleanly, it sent the stub a request, that request's history
contains **every carried message, tool line and shell result, in order**, and the target declares every
native tool the history uses. If the target doesn't declare its shell tool for the runtime's model, the
conversion is redone with shell commands as text and checked again. Any other doubt is a
`409 conversation_unresumable` with the reason, and **nothing was changed**.

The run checks the non-interactive resume. The interactive TUIs were verified by hand on every gated version
(the rollout's `model_provider` exists because Codex 0.145's TUI refuses a thread without one).

## Versions

The converter is **gated to the versions it was measured on** and, for Claude Code, refuses anything else on
either side, in plain words (`packages/daemon/src/lib/transcript/convert/versions.ts`). Codex has one exception,
below:

- Claude Code **2.1.2xx and 2.1.3xx** (measured: 2.1.281, 2.1.304)
- Codex **0.145, 0.156, 0.163, 0.164, 0.165** (measured: 0.145.0, 0.156.1, 0.163.0, 0.164.0, 0.165.0)

Codex 0.164.0's rollout is the 0.163.0 shape with one additive key (`content_item_metadata[].provenance` on
developer messages, which the writer neither needs nor emits), so the writer and `CONVERTER_VERSION` are
unchanged; its recorded fixture, the real-CLI `exec resume` contract and a by-hand TUI `codex resume` of a
converted conversation all pass.

Codex 0.165.0's rollout has exactly the 0.164.0 key set (it records three fewer `thread_settings_applied`
events, which the converter never reads), so again the writer and `CONVERTER_VERSION` are unchanged; its
recorded fixture and the real-CLI `exec resume` contract pass.

### A Codex outside the table: judged by the format it writes

Codex releases almost daily, and what the converter depends on is the **shape of its rollout**, not its
number. So a Codex version outside the table is not refused outright; it is classified by the records it
actually writes (`rollout-format.ts`, which lists the key paths the converter reads and writes):

- **Target side** — the first time a move targets such a binary, Ferretry runs it once (`codex exec`, one
  turn, a throwaway `CODEX_HOME`, the loopback model on 127.0.0.1, every proxy variable on a closed port,
  no login) and compares the rollout it leaves behind with the validated shape
  (`adapters/transcript/rollout-format-probe.ts`). The answer is remembered per binary path and version; a
  probe that could not run (timeout, the CLI refusing to start) is not remembered.
- **Source side** — a Codex rollout from an untested version is classified from its own text, with no probe.
- **Same shape** — the conversion proceeds, and the preview says so: "Codex X isn't one of the versions the
  converter was tested on; the conversation format it writes is unchanged from the one validated on Codex
  0.165." A key Codex _adds_ is not a difference; only a key the converter needs going missing is.
- **Different shape, or a probe that could not run** — refused, with the version table and what moved
  (`its response_item/message records no longer carry payload.role`).

This is the first line of defence, not the only one: the validation run above still resumes the converted
file in the real CLI before anything is moved. The shape check lets a harmless release through without a
pull request; the resume still proves the writer's output is accepted.

### Adding a harness version

1. Record its transcripts: `bun scripts/local/record-conversion-fixtures.ts --claude <path>` or
   `--codex <path>` (a scripted loopback model, throwaway homes, no network). They land in
   `packages/daemon/tests/fixtures/transcript/convert/`.
2. Add them to the round trips in `packages/daemon/tests/unit/transcript/convert.test.ts` and to `SOURCES`
   in `packages/daemon/tests/contract/conversion-acceptance.test.ts`, and run the contract suite against the
   new CLI (`packages/fleet/tests/contract/run.sh`, or the env it sets).
3. Resume a converted file in the new version's TUI once by hand.
4. Add the band in `versions.ts` and bump `CONVERTER_VERSION` if what the converter writes changed.

For Codex this is no longer urgent when the shape is unchanged: the format gate already lets the release
through (step 4 then just keeps the table, its fixtures and the "validated on" note current). It is needed
when the gate refuses with a changed shape, and the nightly report below is what says so.

### The nightly signal

The scheduled "Harness Contract (latest)" workflow runs the contract suite, including the conversion
acceptance, against the newest published `claude` and `codex`. A Codex outside the table passes there when
its format is the validated one, and fails when it is not. A failed scheduled run files one GitHub issue per
claude/codex version pair, labelled `harness-contract` (`scripts/ci/harness-contract-report.sh`), and later
nights' failures of the same pair are added to that issue as comments rather than as new issues.

## Where it lives

| Part                                             | File                                                                           |
| ------------------------------------------------ | ------------------------------------------------------------------------------ |
| Neutral conversation, readers, bounding, writers | `packages/daemon/src/lib/transcript/convert/`                                  |
| The move's plan and its ports                    | `packages/daemon/src/lib/migrate/conversation-convert.ts`                      |
| The validation run and the loopback model        | `packages/daemon/src/adapters/transcript/`                                     |
| The rollout shape the gate compares              | `packages/daemon/src/lib/transcript/convert/rollout-format.ts`                 |
| Wiring into migrate and the preview              | `packages/daemon/bin/fyd.ts` (`planConversion`, `convertRelaunchConversation`) |
| The preview route                                | `packages/daemon/src/lib/runtime/mounts/session-migrate.ts`                    |
| CLI                                              | `packages/cli/src/lib/migration/`                                              |
