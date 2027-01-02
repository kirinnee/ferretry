# When a setting reaches a running ferret

A ferret is a CLI process — Claude Code or Codex — and a process keeps what it read when it started. So
every setting reaches a ferret at one of three moments: **live** (the next thing the ferret does already
uses it), **on restart** (its CLI has to be relaunched), or **only for new ferrets** (it is decided once,
when a ferret is created).

## Live

| Setting                                                           | Why it is live                                                                                   |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Model and effort switched from Info › Change, `/model`, `/effort` | sent to the running CLI; a pick in Ferretry is written for its next restart at once              |
| Fast mode, from the ⚡ switch or `/fast`                          | sent to the running CLI and confirmed by what it reports ([fast-mode.md](fast-mode.md))          |
| What other devices may do (grants, operator password)             | the daemon decides every request with the document as it is now ([grants.md](grants.md))         |
| What agents may control (terminals, browsers, files, …)           | the daemon asks the policy on every agent call ([agent-tools.md](agent-tools.md))                |
| The writing prompt, whenever the file's version in effect changes | re-instructs every running ferret with a queued message ([writing-prompt.md](writing-prompt.md)) |
| Passive learning, per ferret (Actions)                            | re-instructs the running ferret with a queued message ([lessons.md](lessons.md))                 |
| Warden, speed-up keys, secrets in the secret store                | the daemon reads them when it uses them, never the CLI                                           |

**One secret is not live: the key of a ferret's own login.** The CLI is handed it at launch and keeps it, so a ferret that was running
when the key changed is refused until it is restarted. It gets the **restart-needed** mark, and the login's page names it.

The model, effort and fast switches go through `POST /v1/ferrets/:id/runtime` (Runtimes mounts it, Ferrets serves it over the
ferret's own harness). **A person may switch any ferret; a ferret may switch only itself and its helpers (its descendants), never its lead** — anyone else
is refused `403 forbidden`. A harness that cannot be switched while it runs answers `422 runtime_control_unsupported`.

**Agents with no pane (Antigravity, Kiro, Ferretry Free and Strict, dsh, OpenCode, Copilot).** Their model and thinking level are
changed through the same route, by a service of its own (`DirectRuntimeControlService`), and the picker shows the list their
runtime serves, the same one New ferret shows. The change goes in this order, and what counts is what the agent CONFIRMS:

1. **Live**, when the harness has a `directSwitch` and the agent is idle between turns: the agent is told with
   `session/set_config_option` (only the option names of the launch's own closed list). A busy ferret is refused `busy`
   **before** the request id is spent, so it waits as a Claude or Codex ferret does. The agent's answer decides: the value
   it reports is recorded (start options, session document, launch basis: a resume, a Restart and a daemon restart start with
   it, and nothing is then marked "restart needed"); a different model than asked is recorded as reported and said plainly as
   "did not take"; an answer that reports nothing is **never claimed**, it falls to the restart.
2. **Restart**, when it cannot be live (the agent refuses or does not know the method, reports nothing, is not running as an
   ACP agent, or the harness has no `directSwitch`, as OpenCode and Copilot today): Ferretry relaunches the ferret on its own
   runtime, with the same conversation and the new model, through the move onto its own runtime. It is the Restart's own gate:
   work that would be lost refuses, in words, and nothing is changed. A ferret cannot restart itself this way; a person or its lead can.

**The gate of a Restart and of Change login, for such an agent.** It keeps no log the gate can read open tools from, so the gate asks the
agent's own runner (`Runner.quiet`, one answer: is anything under way?): a turn, a tool, a question held for a person, a message
held or being written, an options change, or an approved extension call (it runs outside a turn) is `busy` and is refused in the plain
sentence "The agent is in the middle of a turn. Try again when this turn has ended.", as a model change is, and `setOptions` reads the
same function. A runner that cannot answer is NOT free: it refuses. An agent nothing runs is not in anybody's way. A force press says
that what the agent was in the middle of is lost.
An agent that runs in a **pane** (Copilot by default; Kiro, Antigravity and OpenCode when their channel is the pane) has no
`quiet`: its runner is read once (`look`), and only a prompt with nothing working, no permission question, no dialog and no request is
at rest; a look that answers nothing or fails refuses ("could not look" is never "free").

Speed (fast) is not offered for these agents, and the app shows no control for it. Claude and Codex keep their pane switch unchanged.

Which models a ferret may be switched to is what **the runtime it was started on** serves, read from the ferret's own record
(never from the request). Claude Code switches by typed command, so a request names a model **or** an effort **or** fast mode,
not two of them; a model the runtime does not serve is refused unless its catalog takes custom ids. A ferret with no recorded
runtime, or whose runtime serves no model, answers `503 runtime_catalog_unavailable` rather than guessing.

### A ferret changes its own settings

A ferret may change **its own** model and thinking effort — or a helper's — with the `ferret_settings` tool, or at a shell with
the verbs below. **Fast mode is not part of this: it costs more, so it stays the owner's, and there is no `fy ferret fast`.**
Each change goes through the same runtime control as the browser's chips (above), so **who may touch whom is unchanged**: a
ferret reaches itself and its helpers, never its lead; a person reaches any. The tool is admitted exactly as the route is
(`operator` on `fleet.configure`): **a Warden is refused on both**, and a Warden is never read as a person.

| Verb                                         | Changes                                         |
| -------------------------------------------- | ----------------------------------------------- |
| `fy ferret model <model> [--effort <level>]` | the model (and, in the same change, its effort) |
| `fy ferret effort <level>`                   | how hard it thinks (its reasoning effort)       |
| `--ferret <id>` on either, `--json`          | another ferret; the receipt as JSON             |

The `ferret_settings` tool takes `{ model?, effort?, ferret? }` and runs the very same change, so a ferret and a person get one
behaviour. "Thinking" is the effort: the levels a model takes are its harness's own catalog's.

**There is no owner ceiling yet.** A ferret may pick **any model its runtime serves, at any effort the model takes**, including the
most capable one at the highest level; nothing ranks models or caps effort. A cap is the first follow-up after 5.0. What a ferret
cannot do: pick a model the runtime does not serve, a level the model does not take, or reach a ferret that is not itself or its
helper. **The login's spend budget still applies exactly as before** ([budgets.md](budgets.md)): it is keyed on the login, not on
the model or effort, so a change here does not move a ferret off it. (As before, a model with no price adds nothing to the budget, and a login that takes any model id, such as a gateway, lets a ferret pick one: a cap is the follow-up.) — a login past its trigger starts nothing new, and past its
hard limit Usage stops every ferret on it through Ferrets' own stop (a waiting change is then discarded, never typed).

**Where the owner sees it.** In the ferret's own runtime controls (the model and effort the harness reports, read from the
ferret's state as for any switch), in the ferret's history (`control.settings_requested`, `_applied`, `_failed`, `_discarded`)
and in the audit log (`fleet.configured:ferret-settings`). **There is no line in the ferret's chat and no Asks notice**: the
change shows in the controls, the history and the audit log only.

**What is allowed is what the owner's runtime allows.** The change is judged by the runtime control's own plan (`check`) before
anything waits: a model the ferret's runtime does not serve, or a level that is not in its harness's own list of levels, is refused `422
runtime_control_unsupported` in the harness's own words (a level the harness lists but a third-party model behind it does not take, such as `xhigh` on a gateway model with three levels, is NOT refused here: the harness decides), `fy` exits non-zero and the tool answers an error. Nothing is queued
that could not be applied.

**Model and effort.** A model and an effort are two controls where the harness takes them one at a time (**Claude**: the model
first, then the effort, never one combined control, which Claude refuses) and one picker drive where it takes both (**Codex**,
whose effort has no command of its own: an effort alone is refused in Codex's words unless the model has an effort to target, so
name the model with it). The effort is judged against the model it is switched to, not the one in force. The model is always
attempted **before** the effort, so an effort is never applied to the old model.

**When it applies.** A request waits until the ferret is idle and its pane is at its prompt, normally right after this turn. It
is attempted at least every 30 s while the ferret is idle and within 60 s of any state change. A ferret that asks **from inside
its own turn** (the usual case: its pane is busy) is never refused as busy: the receipt says _"Queued … It applies when the
ferret is back at its prompt (normally right after this turn)."_ The request is authorised and journalled as the caller that
asked for it, and each step it types is applied as that caller.

**How a waiting request is driven (level-triggered).** One worker (`#run`) owns the request from admission to its end and is the
only thing that frees the ferret's slot. It never relies on an event arriving at the right moment: it waits for a wake (a flag,
so a wake that falls while it is busy is kept) or a timer, **re-reads the level** — the registry's state and its own stop flag —
and acts on what it reads, at every await. `ferret.changed` latches a stop (or removal) before waking it. The request pins the
registry's runner handle (pane id) at admission, and **the runtime control checks that handle again under the ferret's lifecycle
lock before any ledger entry or key**: a stop followed by a resume between the worker's look and the control cannot type an old
request into the resumed pane.

- While the ferret is `working` or `starting`: wait for a wake, with a 60 s backstop (an in-memory read).
- While it is `idle` but the runtime control answers `busy` (a parked prompt, a dialog): back off 1 s → 2 → 4 … capped at 30 s;
  a wake resets the backoff. There is no expiry: the request ends when it applies, fails or the ferret stops.
- A registry state that is `stopped`, or gone, is a stop, and is read as a level too. A keystroke already typed cannot be
  recalled, so it is recorded as applied and then the stop wins: **later steps are never typed**, and the caller hears _the
  ferret stopped before this change was applied_.
- A ferret parked at `needs-input` counts as `idle`, so a request stays pending ("next turn"); it costs one pane read per ≤ 30 s.

**One change at a time.** A ferret has **one** settings request, from the moment it is accepted until it is **done**: every step
applied, a step failed, it was refused while being admitted (a spent id, a validation refusal), or the ferret stopped (the
discard is recorded). While one exists a new one for that ferret (any id) is **refused at once** (`a settings change is already
waiting for this ferret; try again when it is applied`). Nothing is folded, merged or replaced: the request applies **whole and
in its own order**, and a step that fails fails the rest of **that** request with the step's reason. Another ferret has its own
request. The caller awaits one receipt that only the worker tells, once, at the first of: refused, applied, failed, stopped, or
"it has to wait" (`queued`); anything after `queued` goes to the ferret's history only (`control.settings_applied`, `_failed`,
`_discarded`).

The lifecycle (every row but the last has a test):

| #   | State + event                                                              | →                                                           | Receipt / record                                                                      |
| --- | -------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 1   | no slot + new request                                                      | create the slot (same tick as the lookup), start the worker | —                                                                                     |
| 2   | any non-done state + another request                                       | refused `ALREADY_WAITING`                                   | the original untouched                                                                |
| 3   | ADMITTING: id spent / `check` refuses / a throw                            | done (refused)                                              | the receipt rejects with the reason                                                   |
| 4   | ADMITTING: stop latched or incarnation changed before the first step       | done (stopped)                                              | rejects `STOPPED`. Nothing typed                                                      |
| 5   | ADMITTING ok                                                               | WAITING                                                     | —                                                                                     |
| 6   | WAITING + latched stop or changed incarnation                              | done (stopped)                                              | rejects `STOPPED`; any queued history append gets a matching `settings_discarded` row |
| 7   | WAITING + registry not idle                                                | wait (wake or 60 s)                                         | first time: tell `queued`                                                             |
| 8   | WAITING + registry idle                                                    | APPLYING the next step                                      | —                                                                                     |
| 9   | APPLYING ok, more steps, no stop                                           | APPLYING the next                                           | —                                                                                     |
| 10  | APPLYING ok, then latched stop or changed incarnation before the next step | done (stopped)                                              | the applied part is recorded. Later steps never typed                                 |
| 11  | APPLYING ok, last step                                                     | done (applied)                                              | `applied`, or a `settings_applied` row                                                |
| 12  | APPLYING + `busy`                                                          | WAITING, backoff 1 s → 30 s                                 | first time: tell `queued`                                                             |
| 13  | APPLYING + any other refusal or throw                                      | done (failed), the rest not typed                           | the reason; if stopped, `STOPPED` instead                                             |
| 14  | APPLYING a model + "Switch model?" still open                              | done (failed, `CONFIRM_WAITING`)                            | as 13                                                                                 |
| 15  | any state + a wake while the worker is not waiting                         | sticky flag; the next wait returns at once                  | no lost edge                                                                          |
| 16  | the worker throws unexpectedly (including while parking after queued)      | `finally` releases                                          | untold → reject; told → a `settings_failed` row                                       |
| 17  | the daemon restarts with a request WAITING                                 | lost (in memory)                                            | **declared gap**: the history shows `queued` with no outcome row                      |

**A request id is one request, used once.** A call may name its request (`x-fy-request-id`). The id is checked **once, before
anything else is done**, against the runtime's effect ledger (`FerretRuntimeControl.requestUsed`, asked with the request's first
control id, which every request that typed anything typed first; a runtime no-op types nothing and so does not spend a ledger
id): an id the ledger holds is refused with `request id <id> was already used; use a new id`, identical payload or not, so a
finished id never replays an old effect and never conflicts. The settings service keeps no second record of spent ids. There is
no retry-joining: a caller that is unsure whether its first call landed reads the ferret's state, or asks again under a new id.

**A step refused after the receipt said `queued`** (the picker did not take it) fails the rest of its request: it is journalled
as `control.settings_failed` (one row, naming everything that was not applied) and logged, as the caller that asked for it, and
what was behind it is never typed. A caller still waiting hears the failing step's own reason instead of a receipt that says
applied. The history rows are a record, not a gate: a row that cannot be written is warned about and the request is already safe.

**Audit.** Each request — applied or queued — is one `fleet.configured:ferret-settings` row, whichever door it came through, and
one `control.settings_requested` row in the **target ferret's** own history naming the caller, the outcome and the change (the
tool's audit row has no field for the target ferret).

**Claude's "Switch model?" confirm.** Claude asks it after a switch it did not type itself. The startup-screens path answers it
(`HarnessQuirkService.afterInject` → `Runner.answerModelSwitch`, PR 4014, already in this train), so no dialog is left for a
person. If the confirmation is nevertheless still open when the change is applied, the change fails with a sentence that names
it and types nothing more into the pane (the effort behind it is dropped): press Enter in the ferret's pane, or switch the model
from the app.

**What is not enforced (older than this change).** `POST /v1/ferrets/:id/runtime` with `{action:"fast"}` has no refusal for a
ferret caller, so "fast mode is the owner's" is an instruction, not a gate; it belongs with the owner-cap follow-up.

## On restart

Everything the CLI itself reads at launch. **Restart CLI** (Actions, or Info › Runtime's Settings row), a
revive of a stopped ferret, the relaunch of a pane that died with `fy daemon restart`, and a migration onto
another login all apply them, because all four build the launch the same way:

| Setting                                                           | Where it lives                                                                                                                                                            |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The login's agent permission mode                                 | the generated wrapper (`--permission-mode`)                                                                                                                               |
| The login's profile: its environment and credential               | the generated wrapper, and the credential resolved again at launch                                                                                                        |
| The fixed layer: Ferretry tools, its instructions, fixed settings | the generated wrapper and `<harness home>/.fy/fixed.json`                                                                                                                 |
| MCP servers, skills and instruction files the CLI loads           | the harness home and the project, read by the CLI when it starts                                                                                                          |
| The arguments Ferretry launches with                              | built by the daemon at every launch (below)                                                                                                                               |
| Ferret limits (`limits.yaml`)                                     | the file in effect, read at launch; a ferret keeps the limits it started with ([ferret-limits.md](ferret-limits.md))                                                      |
| Compact memory at, per ferret or per runtime                      | the launch's `--settings` (Claude) or `-c` (Codex) ([compact-at.md](compact-at.md))                                                                                       |
| Replies: a runtime's `channel` (Live or Normal)                   | Codex: every launch (start, resume, revive); an ACP harness: only when the ferret is created. Nothing reaches a running ferret ([reply-streaming.md](reply-streaming.md)) |

A Codex login made with **its own model provider and key** (a DeepSeek key, say) is read the same way: at every launch the
ferret reads its login's template and puts the provider's `-c model_providers.…` flags in front of the profile's own flags — the key
is never a flag, only the variable that holds it is named — through the one builder the runtime's wrapper uses
(`packages/plugins/logins/contract/codex-provider.ts`). A provider or model the profile's own settings name wins, the model the
launch asks for wins over the provider's, an unset `{VARIABLE}` in its base URL refuses the launch in the provider's own words, and a
withheld template or a failed read starts the ferret as a plain login (said in the log, never a value). The provider is part of the
`settings` fingerprint only when there is one, so a login without one reads exactly as before. Not carried: the model catalog file
the wrapper also hands Codex (a declared GAP).

A restart **keeps the conversation, the model, the effort and fast mode** the ferret is on — including a model the
owner switched to with `/model`, and an effort typed by hand where the harness names it (below) — unless the person
restarting it picks another.

**The effort.** It is given to Claude Code as `--effort` on the command line: Claude Code does not read the `effortLevel` of the
home's own `settings.json` (measured). In this order: the newest effort picked in Ferretry (at the start, or changed on the running
ferret in the app or with `fy ferret effort`), else the `effortLevel` of the person's own Claude settings, else no flag, which leaves
the model's default. A level set by hand in a Claude ferret's terminal (`/effort`, typed or taken from its list) counts as picked: it is
read from the line Claude Code answers the command with, never from the level of an answer, which a skill can name for its own turn.
`/effort auto` gives the pick up. **GAP:** one set by hand in another agent's terminal lasts until its next restart; change it in the
app to keep it.

A model picked for a running ferret drops a level picked before that the new model does not take.

### The conversation

Restart CLI, and a move onto another login of the **same harness**, relaunch the CLI into the conversation the
ferret is bound to — as if only the process had restarted:

- Claude relaunches with `--resume <the same id>`; Codex with `resume <the same thread>`.
- Moving to another login copies the transcript into that login's harness home first, at the path its CLI
  resumes from (`projects/<folder>/<id>.jsonl` for Claude, the same `sessions/…` path for Codex). It is a copy,
  never a link, so the login left behind keeps only what it had.
- When the conversation **cannot** go with it — nothing records one, Codex has not yet proved which rollout
  is this ferret's, or the target login declares no harness home — the daemon refuses with
  `409 conversation_unresumable` and changes nothing. It never quietly starts a new conversation.
  **Start fresh** (`conversation: "fresh"`, `fy ferret move … --conversation fresh`) is the person's explicit way
  past.
- A relaunch on the **same login** (resume, Restart CLI, a queued restart) whose conversation the harness
  **proves is not in the ferret's home** (`Harness.hasConversation` answers `false`: Claude finds `<id>.jsonl` in NO
  `projects/*` folder of the home, after listing them all, because its own folder spelling can differ from Ferretry's
  for a folder reached through a link or one spelled over 200 characters; Codex walks every rollout under `sessions/`
  and none names it) starts a NEW
  conversation instead of a `--resume` the CLI would fail ("No conversation found…"), and says so out loud: the
  ferret's history gets `session.conversation_not_found` naming the old id, and an autonomous ferret's revive turn
  is typed after a fixed sentence telling it so and pointing at its assigned task (`turn-001.md`). The old id and
  transcript pointer are dropped from the record. Any doubt (a link, an unreadable file, a capped walk) resumes as
  asked. The case this exists for is a ferret converted from Ferretry 4, whose chats were left behind.
- **A Codex conversation is recorded once it is proved.** Codex names its conversation after launch, so a start
  records none. When the ferret stops, and again before a plain resume or Restart (never a move, which names its own),
  Ferrets asks the harness for the conversation its last launch PROVABLY wrote (`Harness.provedConversation`: the one
  new rollout carrying the correlation marker only that launch typed, or the native id it resumed; any doubt answers
  nothing) and writes it to the record as `harnessConversation` and a `correlated` transcript, journalled once as
  `session.conversation_recorded`. The relaunch then runs `codex resume <id>`. Claude Code names its conversation on
  the launch argv and is never asked. A record that names one is never re-proved.
- A relaunch with **no conversation to resume at all** (nothing was ever proved: a Codex ferret stopped before its
  first turn wrote a rollout, or a v4 ferret whose rollout v4 never found) starts a NEW one and says so the same way:
  history `session.conversation_not_found` with `{ unknown: true }`, and a fixed sentence before an autonomous
  ferret's revive turn, so it never forgets everything in silence.
- **Going back to the earlier conversation** (`--conversation previous`) is **not built yet (GAP)**, so the app does not
  offer it. A Restart or a move that asks for it is refused `unavailable` (503 `agent_unavailable`: "going back to an
  earlier conversation is not built yet") before anything is written or killed, as `convert` is. The ferret homes of one
  harness normally share one history pool, so it waits for proof that a conversation was this ferret's own, never a text match.

Moving between harnesses is not a restart: a plain move stays refused (`harness_mismatch`). It is done by
**converting** the conversation (Move to Codex…/Move to Claude…, `--convert`) — see
[migration-cross-harness.md](migration-cross-harness.md).

**Info › Runtime › Settings** says whether a restart would change anything: "Running with older settings —
Restart to apply", with the reason, and a one-tap Restart. It reads
`GET /v1/ferrets/:ferretId/relaunch-settings`, which answers `{ current, reasons }`:

- **settings** — the ferret's own harness says what it launched the process under differs from what it would
  launch it under now. Ferrets never reads a harness's files: Claude Code and Codex each keep, per ferret, one
  fingerprint per section of their OWN launch settings (`state/<harness>/launch-settings/<ferret>.json`, written
  at every start and resume) and compare it with their configuration on each read (`Harness.launchSettings`).
  The sections are the permission mode and the fixed layer, and for Claude Code also its settings and hooks
  items. Only hashes are kept, never a value, a path or an environment value, and the answer names a kind of
  drift and nothing else. The hashes are plain SHA-256 with no salt, so a low-entropy input (the permission
  mode, or a short secret in a settings item) could be confirmed by guessing it: accepted, because the record is
  0600 in the daemon's own state and no route serves it. A harness reads the configuration once per launch and
  records exactly the settings it launched with.
- **arguments** — today's second reason (the launch arguments a relaunch would build differ from the recorded
  ones) is not answered yet in 5.0: each harness builds the argv from the launch at each launch, and nothing
  records one to compare (declared gap below).

A ferret may read only its own and its helpers' answer, as for every move route. A harness that is not loaded,
offers no comparison, has no record for the ferret (launched before this, or its record could not be written),
or cannot read it answers `{ current: true, reasons: [] }`: nothing to say, so no Restart is offered on it.

**Info › Runtime › Instructions** says what the running process was told: which Ferretry sections its launch put into
its instruction file (`CLAUDE.md`, `AGENTS.md`) it carries (the tools, the settings rules, the Notify rule, the Board rules, and each of Hypermedia, Pack mode, Agenda mode and
Learning whose switch was on) with each one's size, its mode, and whether it may ask the owner a question.
It reads `state.launchInstructions` (`SessionLaunchInstructionsSchema`), which the daemon records from the
environment each pane is launched with — at every start, restart and revive — so a switch flipped since
shows in its own row and here only after the next launch. It holds section names and sizes, never the
prompt text. A ferret last launched before the field existed has none, and the row says "Recorded from the
next launch".

**A Claude ferret that goes on in another conversation by itself is followed.** The ferret's reader opens the conversation
its home names, and only a launch writes that name, so a ferret whose Claude moves to another conversation while it runs
used to be read at the old file for good: a sent message never counted as read and could be typed a second time.
Claude does this at its screen "This session belongs to another account" > Copy and continue and at `/clear`. Each writes a
NEW `<new id>.jsonl` in the SAME project folder whose first records include a lineage line (measured on Claude 2.1.353):
`{"type":"derived-from","v":1,"sessionId":"<new id>","sessions":[{"type":"claude_code_session","id":"<earlier>","via":"<how>"},…]}`,
oldest first. `via` is `clear` for a `/clear`, `branch` for Copy and continue (`fork` and `compact` entries can follow), `resume` for a conversation that was resumed before (it repeats that conversation's own id), and `background`
for a `/fork` that runs in the background. The ferret's own hooks report the id Claude hands them (`SessionStart` for every
source and `UserPromptSubmit`, below), and Ferrets follows it only on **proof by lineage**: the file is a plain file (never a link)
in the same project folder, every record in the front of it names that id, and its FIRST `derived-from` line has `v` 1 and
that id as `sessionId`, lists the conversation Ferrets holds, and every entry from the held conversation's first place to the
end has a `via` in {`clear`, `branch`, `fork`, `compact`, `resume`}. A `background` step, an unknown `via` or an odd shape is "no". A file with
no `derived-from` line at all (an older Claude) is proved only by the old mark: every carried record says
`forkedFrom: {sessionId: <held id>}`. Time proves nothing: a file that merely began after the launch is not this ferret's. A file whose complete records say nothing yet about where it came from (no lineage line and no mark) is still being started: the proof answers "not there yet", so the ten-second retry looks again and nothing is journalled early.
Only the front of the file is read (4 MiB), and any doubt, error or odd shape is "no". The proof also says whether a `clear`
stands between the two conversations and how long the file was when proved.
Then, under the ferret's own queue and only while it runs on the pane and launch that reported, no other ferret's record may
name that conversation and its lease must be free or the ferret's own. Ferrets claims the new lease, writes the record
(`harnessConversation`, a transcript provenance that named the old one, `earlierConversation` after a `/clear`, and a fork's
`spendFrom` boundary moved onto the new file at the end of what the copy carried, so the source ferret's spend is not counted
twice), then the home, journals once, moves the new lease to the pane's pid and frees the ferret's other leases, so a Restart, a
resume and a revive use the new id. **A switch that was left half-done is finished by the ferret's next report**: a report of the
id the record already holds writes the home if it is still the old one, journals, and does the lease work (an unknown pane pid or
a failed lease move keeps the old lease and is tried again; once confirmed for that ferret, pane, launch and conversation it is not repeated, and a daemon that restarted has no such memory, so it runs the lease step once at the first report of the ferret: a renewal of the pane's own lease and a free of the others, safe to repeat). A report that comes in while the same
id is being retried is not lost: it is looked at once more when the first ends. The journal says `session.conversation_followed`
(`from`, `to`; no `from` when a restarted daemon finished it) or, once per id, `session.conversation_not_followed` (`to`, `why`).
**A background copy says nothing:** Claude's `/fork` runs outside the pane WITH the ferret's hooks and credential, and sets
`CLAUDE_JOB_DIR` (the pane never has it); every report command, state reports such as `Stop` included, sends nothing at all when it
is set, so a background copy's turn is never taken for the ferret's.
**Back onto an earlier conversation of its own** (`/clear`, then `/resume` of the old one in the same pane) is proved the other
way round: the file of the conversation Ferrets HOLDS lists the reported one, and every step from there to its end is one of
the same five. The reported file must be a plain file in the project folder, in good shape, that only does not name the held
conversation. That lineage does not say whose the earlier conversation was (a fork's source is another ferret's), so the
ferret's OWN journal must also say it was in it: a `session.conversation_followed` from it or to it. The journal is
read whole (one over 16 MiB is a no), and one line in it that cannot be read, is torn, is another ferret's or is out of order makes the answer no. The record and lease rules above hold too. A report of the old conversation that arrives late, after the new one was followed, therefore moves the record back until the
next report of the new one moves it forward again.
**Declared gaps:** `/resume` onto a conversation that is not in the held one's lineage, or that this ferret's journal does not
name, is not followed, because nothing proves it was this ferret's. That also refuses a conversation that WAS its own when a crash cut
the line short (no `from`, or no line at all), or when the ferret passed through it while the daemon did not follow (the line then
names only the two ends); the record stays on the newer one; an ARCHIVED ferret's record is not asked whether it names the
conversation, so a person's `/resume` onto the conversation of an archived fork is followed; **on a custom endpoint (GLM, MiniMax, DeepSeek) `/clear` is probably not followed: the app stays on the old conversation** and
shows nothing that is said after it. Claude 2.1.353 writes the lineage line with an Anthropic login (seen), and wrote none on a custom endpoint with
no login and a stand-in model (seen), where the `/clear` is refused after ten seconds; a real GLM, MiniMax or DeepSeek was not tried, so for them this is not proved; on an older Claude that writes no lineage line, `/clear` is not followed either (nothing in
its new file names the old one), and its messages keep being read from the conversation Ferretry holds. After a daemon restart
the "done" memory is gone: the next report re-checks the home and the leases once (the follow journal line may then be missing for a switch a crash cut short).

### Where a plugin's instruction words come from

A plugin declares an instruction in its manifest (`instructions: [{ id, text: 'instructions/<file>.md', when }]`). The kernel
snapshot reads the words through `instructionText`, and `fyd` answers it from `packages/core/kernel/src/generated/instructions.ts`:
`scripts/gen/registries.ts` writes one text import per declared file, keyed `<plugin id>/<path>`, so the compiled `fyd` carries the
words. A declaration without that map reaches no ferret, and a file the map cannot read is left out rather than guessed.
`scripts/gen/tests/instruction-texts.test.ts` pins it over the real workspace.

- **Texts stack.** A plugin's text speaks of its own thing only: it says "ask the owner", never where. Where the owner reads is said by one text, `agenda.md` (the Agenda plugin's) or, with it off, `chat.md` (Asks').
  A rule about two plugins is a few lines of their own, given only while both run (`when.withPlugin`): `agenda-topics.md`, `tasks-agenda.md` (`tasks-chat.md` with the agenda off), `tasks-topics.md`. Topics has its own three in its plugin (`topics-chat.md` only with the agenda off). The loop's text (`loops.md`) alone says when a loop is worth it.
  `scripts/gen/tests/ferret-texts.test.ts` puts the texts together for each combination and holds, among others: no word of what is off, nothing twice, at most 11,750 characters for all of them.
  **How work goes** stands once in every combination, for a lead and for a helper, right behind where the owner reads (`order: 1`): `board.md` and `board-helper.md`, or, with the Board off, the short `work.md` (Asks').

### Ferretry's own rules

The words Ferretry itself tells every ferret stand as `instruction` launch parts, written into every harness home like a plugin's
rule (Claude's `CLAUDE.md`, Codex's `AGENTS.md`). They once stood only in a runtime's wrapper file, which a 5.0 launch never runs
(the harness program is started directly), so no ferret held them. The words stay where they were, in
`packages/plugins/runtimes/daemon/lib/account/fixed-layer.ts`: the wrapper and the launch read the same constants, so a rule is
changed in one place. Runtimes' source (`lib/own-rules.ts`) answers in an `after` step, once every other source has said its
switches (`LaunchPartSource.after`, Ferrets), and reads them as the wrapper did: the last `env` part wins, a switch nobody set is off.

| Section (part id)                                                        | Said to                                                        | Switch                                        |
| ------------------------------------------------------------------------ | -------------------------------------------------------------- | --------------------------------------------- |
| Ferretry tools (`ferretry-tools`)                                        | every ferret                                                   | always                                        |
| Ferretry settings files (`ferretry-settings`)                            | every ferret                                                   | always                                        |
| Sub-ferret: report to your lead, never the owner (`ferretry-sub-ferret`) | a helper (role `helper`, or any ferret with a parent)          | the record                                    |
| Browser (`ferretry-browser`)                                             | every ferret; the words follow the stealth switch              | `FY_BROWSER_STEALTH` (`1`: the stealth words) |
| Hypermedia (`ferretry-hypermedia`)                                       | a ferret whose switch is `1`; an interactive ferret by default | `FY_HYPERMEDIA`                               |
| Pack mode (`ferretry-pack`), with the routing line                       | a ferret whose switch is `1`                                   | `FY_PACK`, `FY_PACK_ROUTING`                  |

- **Agenda mode has a text at launch only when it is off** (`agenda-off`, a lead's last word on it: answer in the chat, make no new item). Its old
  words taught verbs and an item shape 5.0 does not have. `FY_AGENDA` withholds no instruction yet: a lead that starts with it off reads the
  agenda's text and then that it does not hold. A running ferret hears a switch with its next message
  ([agenda.md](agenda.md#agenda-mode-is-a-switch)). The rules for asking are the instructions of the Agenda (`agenda.md`) or, with it off, of Asks (`chat.md`, `notify.md`), which reach a lead
  whatever the switch says. `fy instructions` says this on the Agenda line, and tells a helper (`FY_SUB_FERRET=1`): "not for a helper;
  report to your lead". A new section added to the wrapper's lists must be said here or named in
  `NOT_SAID_AT_LAUNCH`: the launch test walks both lists.
- **Order**: every plugin's instruction files first (they are in the launch's own list), then Ferretry's own sections (contribution order 20),
  then the other plugins' parts (the default, 50), and the person's profile rules LAST (90). Only the last place is a promise: a
  plugin's rule file may stand before Ferretry's own sections, because all of them are Ferretry's words. Nothing is said twice: the
  wrapper's copy of these words is not on any launch.
- **By file only, never by command line.** No rule text of Ferretry's or the person's stands in a harness's argv (Claude's
  `CLAUDE.md`, Codex's `AGENTS.md`); everybody on the machine can read an argv. A launch test over a real daemon (Claude Code) and the
  real-Codex test read the whole command line of every launch through a shim and find no sentence of any section in it. The one
  value that is text and stays an environment variable is the Pack routing line (`FY_PACK_ROUTING`, readable by the same user only); its
  words are also in the home file.
- **Never silent when a rule is missing.** If Ferretry's own rules cannot be worked out (or take longer than 5 s), the ferret still starts,
  its home holds a part `ferretry-rules-missing` that says so and tells it to tell the person (Restart CLI tries again), and the
  daemon log says it. If only Pack mode's routing line cannot be worked out, Pack mode stays on, the routing line is left out, the
  part `ferretry-pack-routing-missing` says so, and the log says it (Packs sets `FY_PACK_ROUTING_FAILED=1`).
- **The switches are read as the pane gets them**: from `env` launch parts, the last one winning. A development shell's `FY_*` names
  are left out of the pane, so they turn no rule on or off here; a switch nobody set is off (hypermedia: on for an interactive ferret).
- **Words a Codex ferret replays after a resume** (its earlier turns hold the rules it was started with) may differ from today's files
  until its next Restart CLI: the launch rewrites `AGENTS.md`, never the conversation already held.
- **When a running ferret gets them**: at its next launch (a Restart CLI, a resume after a stop, a move, a revive). A ferret that is
  running now holds what it started with.
- The launch record names each part by id and size, never the words.

### Profile instructions: the person's own rules

A profile's `contents:` may name `instructions/<name>` items (`config/instructions/<name>.yaml`). Runtimes hands every
launch of a runtime on that profile one `instruction` launch part per item (`packages/plugins/runtimes/daemon/lib/profile-instructions.ts`),
so every harness home that writes `instruction` parts (Claude `CLAUDE.md`, Codex `AGENTS.md`, the built-in agent, ACP, Copilot,
Antigravity) holds them with no harness code. Settings and hooks reach a launch the other way, by each harness's own read of the
profile (`selectedComponents`); instructions need no harness-specific form, so they ride the one launch-part door.

- **Read at every launch**: a start, a resume, a Restart CLI, a runtime switch, a revive and a helper (a helper's own runtime's
  profile), from the files as they are in effect (a broken file keeps its last good version). Nothing is stored. An edit therefore
  reaches the NEXT launch: a running ferret needs one **Restart CLI**. No "Restart needed" mark is raised for it (that needs a stored
  section in the launch record; a declared gap).
  A restarted Codex ferret reads the new rules, its old ones still stand further up in the conversation (Codex replays the
  resumed conversation's history).
- **Order**: Ferretry's own sections, then every plugin's parts (Lessons' included), then the profile's items last (contribution
  order 90; the default is 50). Inside the profile: its layers' order, a `profile/<base>` layer expanded where it stands, an item
  named twice once, a text that two items hold once.
- **Once, whoever holds the words**: Ferrets keeps ONE copy of an instruction text that two sources hold (a profile item whose
  text is also in the Global lessons document, say): the LAST one stands, so the person's own rules keep their place at the end
  (`instructionsOnce`, `launch-preparation.ts`).
  Only IDENTICAL text is kept once: an older, different copy of a rule in a profile item stands beside the newer one in
  Global lessons. Before a machine goes live on this, take such old instruction items out of the profiles (or edit them to match),
  so a ferret does not read two versions.
- **A renamed runtime**: a launch that still names a runtime's former name (a rename cut off before it reached the ferret's record) gets the
  current runtime's profile, by the same lookup admission uses.
- **A switch of runtime and a helper**: a launch reads the profile of the runtime the ferret's record names NOW, so a ferret moved
  to another runtime gets the new profile's rules and none of the old, and a helper gets its own runtime's.
- **Which harness**: an item with no `harness:` goes to every harness; `harness: claude` or `codex` only to that harness. The
  built-in agent and every harness Runtimes has no word for get the generic items.
- **The built-in `ferretry-work-alone`** text arrives when the profile names it and the person wrote no item of that name.
- **As written**: no `${secret:NAME}` is resolved or read; the launch record names each part (`profile-<item>`) and its size only.
- **When something cannot be read**: the ferret still starts and its home holds a part named `profile:rules-missing` that names
  the missing items, so the ferret tells the person; the daemon log says how many (names never values).
- **Length**: nothing is cut. Measured with the real Codex 0.170.0: `CODEX_HOME/AGENTS.md` of 56,547 bytes reached the model whole
  (`project_doc_max_bytes` limits the project's files only; Codex prints a warning line on screen).

### Instructions that changed since the launch

A harness reads its instruction file (`CLAUDE.md`, `AGENTS.md`) once, at launch, and neither Claude Code nor Codex can read it again in the
middle of a conversation. So a rule Ferretry rewords in an update would reach a long-running ferret only when it restarts. Instead the ferret is
told, once for each change, with the next message it gets anyway:

> From Ferretry, not from the owner: Ferretry changed some of its own rules since you read them. Before you go on, read the new words once: `fy instructions --text changed`. They replace the old ones.

- **What is compared.** Ferretry's own rules: the sections of Runtimes (tools, settings, browser, Hypermedia, Pack mode, a helper's reporting:
  `rulesNow` of `own-rules.ts`) and every plugin's instruction file (Notify, the Board rules, the agenda, …), as a launch would say them now to this ferret
  (its role and harness, and the switches its own launch recorded). Only a section the ferret **has** is compared: one without Pack mode hears nothing
  of Pack mode. **Never compared:** a person's own words (profile items, Lessons, the Writing prompt) and what was added for one ferret alone (Pack's routing line).
- **Against what.** Which sections a ferret has is its `launch-record.json`. Which words it read is a fingerprint per section, never the words, that each launch keeps beside it
  (`rules-read.json`, tied to the launch by its instant). A launch that kept none (one by a version from before this, also after a way back to one) is compared by the
  sizes in its record. Pack's size there holds the routing line too, so a ferret with both is told once of Pack mode whether or not its
  words changed. A ferret with no record is told nothing, because nothing says what it has.
- **When.** Conversation looks once at every living ferret after each start of the program (`rules.feature.ts`): only an update changes the words. Every start in
  which no rule changed leaves nothing. On a slow computer the program serves before every ferret is read: those that are there are told, and the look runs again until
  all are. A section turned on or off is no change of words and is not told here.
- **How it goes.** As [a note that goes with the next message](message-delivery.md#a-note-that-goes-with-the-next-message): no turn starts, nobody is woken,
  the line stands under no slash or shell command, and the app takes it off the sender's bubble. One line, whatever number of sections changed; of two that wait only the newest goes.
- **The words** come from `fy instructions --text changed`, for the ferret whose credential asks (anybody else gets one sentence). It prints each changed section whole, by its name, and last that
  these words replace the same parts of its instructions, while what the owner said and the work already done stay as they are. Asked again it prints the same, so a squeezed conversation can read them again;
  it prints them also when the reading cannot be written down, and they are then told once more.
- **Once.** Only that reading moves the record on (`told.read`): a line that was left, or that landed and was not followed, is not counted as read, so its sections are in
  the next reading too. Words that go and come back are two changes.
- **A restart** reads the rules as they are and records them anew. A line that still waited from before it goes with the next message all the same, and the command then says that nothing changed.
- **Agenda mode** holds from the ferret's next message on ([agenda.md](agenda.md#agenda-mode-is-a-switch)).
- **Declared gaps:** words of the very same length are not seen where only sizes are known; a section that is new, or that is gone, is not told to a ferret that runs; whether the ferret follows the line is its own doing; a line that could not be left is tried at
  the next start of the program.

## Questions an ACP agent asks while one waits

An ACP agent (Antigravity, OpenCode, Kiro, Copilot, dsh) may ask a second question before the first is answered. They **line up**, in
the order they came: one question at a time, each its own id, so a yes given to one can never fall on the next; sixteen wait at
most, and the seventeenth is refused to the agent as invalid params, as every second one was before. **Stop** answers all of them
cancelled; the end of the turn or of the agent clears them; a question an MCP App's call caused leaves with its request. A message
still stays refused (not delivered) while a question waits. This is the same on the old way (a child of the daemon) and on a held
agent that outlives a restart of Ferretry (all of them but Kiro, on Linux: [updating.md](updating.md#ferrets-keep-running)).

On a held agent, the open questions and "an answer is on its way" (never WHICH answer) are in the run file. After a restart the question
comes back with its old id, so the Agenda holds no second one and a question read twice makes no second line in the chat. A question
whose answer was on its way and whose tool then said nothing comes back saying "Not sure your answer arrived: answer again."; Ferretry
sends nothing by itself. Whether a question may be allowed is judged by the settings of that moment ("allow once", grants), never by
what was saved. An answer counts as given only when it was written to the agent: when it was not (a restart is letting go) nothing is committed and the line is read again at the join. Declared gap: "written" means taken into the writer's queue, not in the pipe, so an answer queued but never sent when the daemon lets go (`detach` reports unsent > 0) is settled while the agent still waits; only with a full pipe, and Stop frees the agent.

**Declared gap of a held agent (later, not built):** an agent of another format whose output never rests holds that ferret's doors until a stop. A restart in the seconds between "set the model" and the agent's answer leaves the model unknown after the join: the agent may run the new model while Ferretry still says the old one, until the next change or restart of that ferret.

## Restart only when it is needed

Owner: "what's the restart for? restart should only be if we truly need to, like the underlying harness upgrade."

A ferret is **outdated** (the mark, `fy restart --outdated`, "Restart outdated (N)") only while a restart is the one
thing that can apply something, and the daemon says WHICH in words. There are exactly these reasons:

| Reason     | When                                                                                                                 | Words                                              |
| ---------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `harness`  | the harness version installed now differs from the one the CLI was started from (the old binary runs until relaunch) | "Claude Code was upgraded (2.1.4 → 2.1.9)"         |
| `runtime`  | the ferret's runtime is not the one it was launched with                                                             | "runtime changed to work"                          |
| `login`    | the ferret's login is not the one it was launched with                                                               | "login changed to spare"                           |
| `login`    | a key its login refers to was stored again after the launch: the CLI holds the old one                               | "the key of studio changed"                        |
| `model`    | the model the ferret is set to launch with is not the one it was launched with                                       | "model changed to sonnet"                          |
| `settings` | the harness says its own launch settings the person edits (permission mode, settings, hooks) drifted                 | "launch settings changed (permission mode, hooks)" |

**Never a reason: Ferretry's own instructions.** A Ferretry build rewording its prompt, adding or dropping a section, or a
switch the live note already delivers does NOT mark a ferret, and neither does the harness's `fixed-layer` (Ferretry's
tools and words): after an update of Ferretry no ferret shows the mark. A running ferret is told of the new words with its next message
([above](#instructions-that-changed-since-the-launch)), and **Info › Runtime › Settings** still says "Running with older settings —
Restart to apply" for every launch difference (it is a read on its own, not a mark).

### What "outdated" means

Every launch records what the CLI ran on (`state/ferrets/<ferret>/launch-basis.json`: the harness version and the runtime,
login and model it was started with; never the words of any instruction). The daemon compares that with the machine as it
is now (`packages/core/ferrets/daemon/lib/ferrets/launch-basis.ts`, a pure function). **No proof, no mark**: a ferret with
no record (launched before it was kept, or a damaged one), a fact either side could not read, a stopped ferret, or a read that
fails is never marked, and a queued outdated-only restart whose check cannot be read is dropped.

The result is `outdated: { reasons: [{ kind, words }] }` on the ferret's summary and view (`SessionOutdatedSchema`). It is
absent on a ferret that is fine, never an empty list. It is computed daemon-side and cached for a few seconds; the page only
counts the marks and shows the daemon's words, it never re-derives the comparison. `GET /v1/restarts` lists the same reasons.

### Restarting is never forced

A restart here is the same-login migrate with the conversation resumed. It goes through the migrate's
in-flight inventory and is **never forced past it**: a running test, a held process or an unanswered
question all refuse it. A refusal is not an error; the ferret is **queued** and restarted at its next idle
moment (its turn is the owner's, or it declared a wait), once the inventory agrees.

| Outcome   | Meaning                                                                                                           |
| --------- | ----------------------------------------------------------------------------------------------------------------- |
| restarted | idle, and the inventory agreed: restarted now                                                                     |
| queued    | `mid-turn`, `in-flight` (the inventory refused), `own-session` (see below), or `blocked` (below); restarted later |
| skipped   | not found, or not running                                                                                         |
| failed    | the restart itself failed; the others carry on                                                                    |

- **A restart never stops a ferret it cannot start again.** It is ONE relaunch that replaces the live pane (as a
  move is): the runtime and its login, the folder, the start gate and the harness are judged first, and only then is
  the old harness stopped. When the runtime cannot start (a login that needs sign-in, a runtime switched off) the
  ferret keeps running untouched and the restart is **queued `blocked`**; its history says why once
  (`session.restart_blocked`, with the reason), not on every try, and the drain tries again on the backoff below, so it
  restarts by itself once the owner signs the login in (`fy login signin <login>`). Any other refusal (a folder the
  fence refuses never clears by itself) also leaves the ferret running, and gives up (`session.restart_gave_up`, with
  the reason), as does a launch that fails after the stop.
- **`when: "now"` is the owner's choice to interrupt.** The request's optional `when` is `idle` (the default, and
  what an absent field means) or `now`: with `now` a ferret that is mid-turn is restarted at once instead of
  queued `mid-turn`, its turn interrupted and its conversation resumed. Everything else above still holds (the
  runtime is proved first, a `blocked` restart is queued, the caller's own session waits). The Add MCP form
  offers the choice and asks before sending `now`.
- **The caller's own session is always queued.** A ferret that runs `fy restart` never restarts itself
  mid-turn: the CLI sends its own session id and the daemon waits until its turn has ended.
- **The queue is durable** (`FileRestartQueue`, in the daemon state home), so a daemon restart does not
  lose it. A timer drains it every ten seconds. An entry made by `--outdated` is dropped, not restarted, if
  the ferret is current by the time it is idle.
- **The drain is cheap.** The daemon holds the queue in memory after its first read, so an empty queue costs
  nothing; a pass reads only the queued ferrets, never the fleet; and a ferret the inventory refused is
  asked again after a backoff (10 s, doubling to at most 2 min) rather than on every tick — at once,
  though, when its turn, wait, open tools or subprocess change. A queue that kept everything is not
  rewritten.
- **A repeat is harmless.** The request id is optional (a repeat restarts nothing that is already current),
  and the same id answers the same result.

### The surface

`POST`, `GET` and `DELETE /v1/restarts` (operator scope, as the migrate it drives is).

```text
fy restart                       # show who needs a restart, and why, and what is waiting
fy restart --outdated            # restart every ferret that truly needs one
fy restart --all                 # restart every running ferret
fy restart <id|callsign>...      # restart these
fy restart --cancel              # clear the restarts that are waiting
```

Each prints what restarted now, then what is queued and why. `--json` prints the result as it is.

### In the app

A **restart-needed** mark (its tooltip is the reason: "Needs a restart: Claude Code was upgraded (2.1.4 → 2.1.9)") sits on the ferret list's row and in **Info › Overview**, beside Restart, of every outdated ferret (a reader who may not restart it still sees it), and a
**Restart outdated (N)** row in the ferret list's **⋯** menu (the ⋯ wears the count as a badge while any ferret is outdated, so it is found without hunting) offers the restart. It sends the same request as `fy restart
--outdated` and shows the same result, restarted now and queued, until it is dismissed. Nothing restarts
automatically: a restart interrupts a ferret, so the owner presses it.

The rows answer the press at once, before the list refreshes: a ferret that restarted now drops its mark, one
that is queued reads **Queued** in a muted chip, and the count falls by both (the row and the badge disappear at 0,
leaving the result line). **Dismiss** forgets the answer and the rows go back to what the daemon says. The
daemon's `outdated` flag stays the source of truth: the page's memory of the press only bridges the gap.

The action is in the sessions bar rather than the header or Settings because the owner scans that list to
choose a ferret and sees the marks there, so the action is beside the thing it acts on and shows its own
count. It covers the ferrets of the machine whose page it is, even in the all-machines view.

## Only new ferrets

| Setting                                                                                                                 | Decided                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The default runtime for new agents                                                                                      | when a start names no runtime                                                                                                                                                                                                                                         |
| The machine's passive-learning default                                                                                  | at start ([lessons.md](lessons.md))                                                                                                                                                                                                                                   |
| What the start asked for: mode, board access, remote control, the owner's harness flags, name, parent, folder, timeouts | at start, then kept for every relaunch                                                                                                                                                                                                                                |
| Secure browser (`fy start --secure-browser`): every page the ferret opens is a throwaway one                            | at start (a helper inherits its caller's; a project's `browser.secure` default applies; an agent cannot weaken either), then kept for every relaunch; Browsers reads it at each page open ([browser-mode.md](browser-mode.md#secure-mode-a-fresh-profile-every-time)) |

## How a launch is built

One builder (`buildLaunchArgv`, `packages/daemon/src/lib/session/launch/`) makes every launch argv, in this
order: the login's wrapper; the remote-control arguments if the ferret has that surface; the arguments that
name its conversation (Claude `--session-id`, turned into `--resume` once the CLI has written it; Codex
`resume <thread>` once its rollout is known); the `Read(...)`
rules for its hand-off folders; `--model` and the effort; the owner's harness flags last, so an explicit
flag still wins.

A start builds it from the request. A revive and a restart build it from the ferret's own documents and the
fleet **as it is now** — never by replaying the argv the start recorded — and record what they built and
the settings digest they launched under, which is what the Settings row compares against.

Fast mode is built the same way, and only when it was ever decided: a ferret launched with `fast` (or switched
since) has its state named on the argv — Codex `-c service_tier=…`, Claude an inline `--settings` that carries the
login's fixed overlay with it — and one that never decided asserts nothing ([fast-mode.md](fast-mode.md)).

## Remote Control is off unless asked for

Claude Code publishes a session to claude.ai/code and the Claude app (Remote Control) when
`remoteControlAtStartup` is true. It reads that from, in order, org policy, the `--settings` file, the
config dir's `settings.json`, the legacy global config, and finally the account's own default. A runtime
imported from an owner who turned it on, or an account with the default on, therefore started every ferret
with it on. Ferretry's **fixed layer** now writes `remoteControlAtStartup: false` into the overlay it passes
as `--settings` (and fast mode's replacement overlay carries it), which outranks everything but org policy.

The one thing that turns it on is the ferret's own `remoteControl` field, set by **New session › Advanced
options › Start with Remote Control on** (or `fy start --rc`): that adds `--chrome --rc …` to the argv. Info ›
Runtime › Remote control shows which it is. A change takes effect at the next launch, and the fixed layer's
change shows up as "Running with older settings" on ferrets launched before it. Codex has no Remote Control to
switch, so its form box is disabled and its Info row says so.

Declared gap: an org-policy lock on Remote Control outranks the overlay, and `--rc` is ignored by Claude Code
for a login whose organisation it cannot determine; the contract test therefore pins the off switch against
the user-settings control and the `--rc` argv in the unit tests.

## The question tool is withheld from every ferret

Owner decisions !A527 ("disable question tool, so we dont get blocked") and 2026-11-17 ("make sure ferrets dont use
question tool"): **no ferret has the harness's question tool, an interactive one included, and there is no setting to
turn it back on**, because a form only the pane shows stops a ferret nobody is watching. A ferret asks through the
agenda instead (`fy agenda add`). Whatever the ferret's mode, each harness spells it the same way:

| Harness     | Every launch (start, resume, Restart CLI, migration, revive)                         |
| ----------- | ------------------------------------------------------------------------------------ |
| Claude Code | `--disallowed-tools=AskUserQuestion`                                                 |
| Codex       | `-c features.default_mode_request_user_input=false` (an explicit OFF, never silence) |

Codex's `request_user_input` stays available in its own Plan mode; the feature above only governs Default mode, and
no flag was found that turns Plan mode's off. The Runtimes wrapper spells the same two lines. The pane is also handed
`FY_SESSION_MODE` (`interactive` or `auto`), from the ferret's record and after every launch part. The question tool
is outside the recorded launch's fixed-layer fingerprint, so it can never make a running ferret read as outdated. The Claude `dangerousRmWaiver` setting is the
exception: its EFFECT (the setting on AND bypass mode) is in the `fixed-layer` fingerprint, so turning it off leaves a
ferret launched with it on **Restart needed**. A record from before this reads as off, so no earlier ferret is flagged.

## The light start: what a Claude ferret starts without

Claude Code sends the description of every tool and skill it has with each start, used or not. A ferret starts without the ones Ferretry
has another way for, or that no ferret uses (`contract/light-start.ts` of the Claude Code plugin is the one list):

- **Tools, refused by name in `permissions.deny`:** `Artifact`, `ScheduleWakeup` (`fy wait` and `fy job wait` do it), `ReportFindings`,
  `Workflow` and `ListAgents` (Ferretry's own helpers are `fy new` and `fy status --subtree`). `enableArtifact` is `false`. Claude's
  `Agent` tool stays, but for a ferret with Pack mode on ([pack-mode.md](pack-mode.md)): without `fy new`, a skill that needs
  helpers would look for a worse way.
- **Skills, in `skillOverrides`:** the ones a ferret has no use for are `off`; the rest of Claude's own are `name-only`, so they can be used
  and only their description stays away. `workflow-authoring` is `name-only` on purpose: `off` made the start larger.

It is written into the ferret's own `settings.json` at every start, a lead's and a helper's alike. A Claude a person starts by hand is not
touched. Two things follow from how Claude reads its files: a list in one of our settings files replaces the same list of the file before,
and a tool one file denies no other file can allow. So the list is added **beneath** the person's settings and never as a file beside them,
and **`permissions.deny` adds up** over the settings files of a profile, as it does over Claude's own files: no guard goes because a second
file denies something too. That holds for a ferret's home and for the command a person starts by hand.

**A change reaches the home of a runtime that a person starts by hand within seconds** (`homesStand`, `#republish`), whether it was saved in
Ferretry or written on the disk: the settings, the instructions and the MCP servers of its profile. Before Ferretry says that nothing
changed, it asks each home whether it holds what the files say. Only its own part is compared, so what the harness or the person put beside
it is no change, and one edit is one write. **A settings file that says already what the files say is not touched** (`leavesFile`,
`leavesHome`), so an edit writes the settings of the homes it concerns and of no other. **GAP:** where it does change, the file is taken aside
and made anew, so for some milliseconds there is none; the instructions, the links and the launch files of every home are still made anew by
each such write. **What a file no longer denies leaves the home too**, the last rule as well: the home's record
knows, as hashes, which rules Ferretry wrote there, so a rule the person denied from inside Claude stays, also when a file names the same
rule for a while. **A key that the profile names is the profile's word**: changed from inside Claude, it goes back at the next saved file,
whichever file that is. A window that is open keeps its
home as it is until the next start (`windows.ts`). **GAP:** a home from before the record knew this is written once more, by the older rule:
the profile's list takes the place of the other. A copied folder is not compared, and an edit of an instructions file that lies outside
Ferretry's folder is heard only with the next change of a file Ferretry keeps.

**Switching something back on** is said in Claude's own words, in a settings file of the profile or in the project's approved
`.claude/settings.json`:

| To get back | Write                                                              |
| ----------- | ------------------------------------------------------------------ |
| a tool      | `permissions: { allow: [Workflow] }` (or `ask`, or for some calls) |
| Artifact    | `enableArtifact: true`, or the tool in `permissions.allow`         |
| a skill     | `skillOverrides: { loop: on }`                                     |

It counts from the ferret's next start. Where the person switched Artifact off themselves, a project cannot switch it on. With Pack mode on,
`Agent` and `Workflow` stay off whatever a file says. The list is part of the `fixed-layer` fingerprint, so a ferret that started before
it is never marked **Restart needed** for it.

**When an update makes every start larger.** Once an hour Usage reads the first request of each Claude ferret started since (it starts no
Claude and spends nothing) and keeps, per version of Claude Code, the smallest start without what Ferretry, the project and the brief
added (`state/usage/start-size.json`: counts and versions, no text). When three starts of the new version and three of the one before
it can be compared (same runtime, model, servers, skills and instructions) and the new ones are more than 3,000 tokens larger, the owner
gets **one** agenda notice without a ping. Not seen: an update in the same hours as an update of Ferretry itself (the count begins anew,
since nobody could say whose change it was), and a version fewer than three comparable ferrets were started on.

## Claude's questions reach the app from the screen, not a hook

An interactive ferret's `AskUserQuestion` is offered as a question only when the daemon knows the question is
open. Claude Code 2.1.281 writes the call to its transcript only in the same write as its answer, so the transcript says
nothing while the form waits. The fixed layer used to put a `PreToolUse` hook in the overlay for that; **it no longer
writes one** (M7, owner: "dont use hooks"). The conversation plugin's question watch
(`questions/lib/watch.ts`) reads the pane instead, through the same form seam the answer driver uses:

- a pane that shows Claude's own form — its rule and `☐ Header` chip or tab strip, exactly one selection cursor, and its
  `Enter to select` / `Esc to cancel` footer — is stored as `question.json`, the same file the hook produced, so the
  mailbox waits on it as before (`reasonForWaiting`: `question`). A numbered list in prose never has that footer or top,
  and a pane the runner reads as a permission prompt or dialog is never read as a question;
- a `tool_use` of the question tool in the transcript with no result (a Claude that writes it early) is stored under its
  own id, as Codex's is;
- an open chat is told the moment it is stored, and that word can be lost; so while the ferret stands on a person, or a
  question is shown, the chat reads the question again with every read of the ferret (3 seconds; 10 without a page);
- it ends when the transcript records a result for those words after it was asked (an answer or a dismissal), when the
  answered stamp names it, or when a readable pane has shown no numbered surface for two looks running.

The pane is read only for a ferret that is working (or already holds a pane question), never every idle ferret.
Declared gaps: a form of SEVERAL questions shows one tab at a time, so only the visible question is stored (it asks, so the
mailbox waits, but the app cannot answer it for the person); a ferret launched before this change still has the hook in its
settings and its file is still read; and the Ferrets observer's own `awaiting_question` state still comes from that file
alone, so a new launch does not read as `awaiting_question` (the mailbox does not use it).

## After a compaction a Claude ferret re-reads what it owes

A compaction keeps a summary and drops the rest, so a ferret can lose its assignment, its open agenda
items and the messages it still owes a reply to. The **fixed layer** puts two more hooks into the `--settings` overlay
(`daemon/lib/harness/compaction.ts` in the Claude Code plugin), and never in a settings entry:

- `PreCompact` (manual and auto) prints what the summary must keep: the assignment, owed messages, PR links, and what each plugin adds;
- `SessionStart` with the matcher `compact` prints, once the compaction is done, what to read again (and a second group, matcher `clear`, below):
  the file `<session folder>/turns/turn-001.md` (the first turn; `fy logs --turn` does not find it), then what each plugin adds, then
  `fy transcript <session> --tail` and `fy reply <id> <text>`. The only value it reads is
  `FY_SESSION_ID`; it prints no credential and always exits 0. **Core names no plugin.** Each plugin that is on hands in its own lines as `compaction` launch parts (`CompactionExtras`), as many as it has things to read again, each with its place in the list; a plugin that is off says nothing. Board adds the task (a lead and a sub-ferret alike), Agenda the owner's rules (both) and the topics and open items (a lead whose agenda mode is on). While Agenda is on the hook also asks `fy agenda all` and prints that page in place of those lines; with it off no page is asked for.

- `SessionStart` with the matcher `clear` prints the same page after a `/clear` (which keeps nothing, not even a summary), opening
  with "Your context was cleared…" instead of "You were just compacted…". It is a second group beside the `compact` one and nothing
  else changed: there is **no** group for `resume` or `startup` (a resumed conversation comes back whole, the earlier page included;
  a first start has its assignment as its first turn), so each of the four sources prints the page once or not at all. A Codex ferret
  gets nothing after a `/clear`: its four hooks only report and none prints, so it is a declared gap
  ([session-compaction.md](session-compaction.md)).

Both are in the `fixed-layer` fingerprint, so a ferret launched before them keeps the old ones until Restart CLI; the fixed layer is Ferretry’s own and never marks a ferret **Restart needed** (`outdatedReasons` in `launch-basis.ts`). A Codex ferret
gets the same two texts (written once, in `compaction-text.ts` of the Ferrets contract, with each plugin's lines added the same way) through Codex's own
compaction prompt, which replaces Codex's summary prompt: it asks for the summary, asks it to keep the same things
and ends it with the same re-read instructions. No hook is involved, so no `hooks.state` trust entry is needed. The
text is a file in the ferret's own Codex home (`fy-compact-prompt.md`, written before every launch; `daemon/lib/compact-prompt.ts` in the
Codex plugin). The command line only names it (`-c experimental_compact_prompt_file=...`) and carries no text of it, because everybody on
the computer can read command lines and a search by name hits them. An empty `-c compact_prompt=""` stands beside it: Codex takes a text
in any `config.toml`, the project's included, over a file, so without it a person's own prompt would now win where it never did.
Codex does not start on a file that is missing, so a launch that does not find it leaves Codex's own prompt in charge and says so in the
daemon's log. This text is in no fingerprint: a changed one reaches a running Codex ferret at its next launch and marks nothing.

The model a relaunch asks for is the one the ferret is on: the CLI's own report when it is newer than the
daemon's last decision (start, migration, or the previous relaunch) and names a model the login serves;
otherwise the recorded decision. A model the login has stopped serving falls back to its default.

A move onto **another runtime** keeps the model only when the person picked it: a `/model` switch, or a launch
that recorded `launchModelSource: requested` (an explicit `--model`). A model that was only the source login's
default (`account-default`) is dropped, so the target's own default decides. A session document with no record is
read by comparing its model with the source login's current default. A Restart never drops it.

The record follows the model through every step that persists one: a Restart or a revive that persists a newer
`/model` switch records `requested`; one that falls back to the login's default because the model is no longer
served records `account-default`; a refused move puts the record back with the rest of what it restamped. A fork or
a handover freezes the provenance with the resolved model in its plan, so a fork that named no model stays
`account-default` however the binder re-plans it.

## Claude's start files hold one copy of our parts

Two of Ferretry's `SessionStart` hooks write shell text into the file Claude names for them (`CLAUDE_ENV_FILE`, in
`session-env/<conversation>/`): our own `pkill`, `killall` and `kill` ([ferret-limits.md](ferret-limits.md)) and a project's own tools
([project-tools.md](project-tools.md)). Claude reads all these files as one text at its first command after a start, keeps it until it
ends, and hands it to the shell of every command as **one argument**. Linux takes 128 KiB in one argument: with more, no command of that
conversation starts ("the command line plus environment exceed the OS exec argument limit").

- **Claude 2.1.353 and later empty the file before each run of a hook; older ones do not** (seen with 2.1.317 and 2.1.327). There a hook
  that only appends makes it longer at every start and every compaction.
- **A hook replaces its part.** It stands between `: ferretry own-kill begin` and `: ferretry own-kill end` (or `project-tools`). What
  stood there goes, what anybody else wrote in that file stays, and the new text is moved over the old file in one step.
- **Before every resume the daemon takes our parts out** of that conversation's files, and the hooks of that start write them once.
  Only whole parts that are ours word for word go, those of earlier versions too. That reaches a ferret whose running hooks are older.
- **A Claude that runs is not changed by this, and need not be.** It holds the text it read at its start, so a compaction does not
  break it and a smaller file does not free it. A ferret that is refused already is free after its next start (Restart CLI).

## A Claude ferret's own hooks report its state

Claude's own hooks are the exact signal for the moments a pane can only be guessed at: the turn is done, a permission
prompt is waiting, the context is being compacted (owner 2026-12-10: "yes" to one small hook per harness that reports
state). The **fixed layer** puts them in the same per-launch `--settings` overlay as the compaction hooks above
(`daemon/lib/harness/signal-hook.ts` in the Claude Code plugin), so they exist only in a ferret's own launch and never in
the owner's `~/.claude`, a repo's settings or the home's `settings.json`:

| Claude event                                              | Report                         |
| --------------------------------------------------------- | ------------------------------ |
| `Stop`                                                    | `turn-done` (and `background`) |
| `Notification`, matcher `permission_prompt`               | `waiting-permission`           |
| `Notification`, matcher `idle_prompt`                     | `waiting-idle`                 |
| `PreCompact` (beside the print hook)                      | `compaction-start`             |
| `SessionStart`, matcher `compact` (beside the print hook) | `compaction-done`              |
| `SessionStart` (every source), `UserPromptSubmit`         | `conversation-seen`            |

Each runs ONE command that posts `{"kind": …}` to `POST /v1/ferrets/hook-event` on the daemon's own Unix socket
(`$FY_HOME/run/fyd.sock`), as the ferret: `FY_SESSION_TOKEN`, handed to `curl` on its standard input so it is never on a
command line. The `curl` runs in the background with a 1 s connect and 2 s total limit and every stream closed, and the
command **exits 0 on every path** (no credential, no home, no `curl`, a daemon that is down, restarting or silent), so a
daemon that is away never blocks or slows the harness; a report that does not arrive costs the Warden one minute (its
timer) and nothing else. The `Stop` report reads its standard input to the end (a background job on a copy of the descriptor, drained on every path, so the
hook still exits 0 at once and Claude's write never meets a closed pipe) for ONE fact: Claude's own `background_tasks` (shells and
agents still running) and `session_crons` (timers). It looks for the UNESCAPED `"background_tasks":[` and `"session_crons":[` anywhere in
the stream (inside a JSON string every quote is escaped, so a prompt or a last message that contains that text cannot say it) and sends
`{"kind":"turn-done","background":"none"}` when both lists were there and empty, `"some"` when either held an entry, and just
`{"kind":"turn-done"}` when either list is missing: not said is unknown. Never a command, a description or a prompt text. A launch with
no `curl`, no credential or `CLAUDE_JOB_DIR` sends nothing, as before. The daemon keeps that word in memory for ONE end of a turn
(an older word than the last sign of a new turn, a prompt submitted or the registry `working`, is unknown) and it feeds the judge of a
helper's turn that ended without done ([pack-mode.md](pack-mode.md#parent-and-child)). The other state reports never read the hook's
standard input, so a notification's message (which can quote a command) is not forwarded. The `conversation-seen` report reads ONE bounded piece of it (4 KB, in the background job, never waiting for the stream to end), takes the first real `"session_id":"…"` key (every `sed` runs with `LC_ALL=C`, so a character cut at the 4 KB edge cannot hide it; the job drains the rest of the stream on every path, a background `/fork` and a pane with no credential included, and never waits for `curl`, so a prompt of a megabyte never breaks Claude's pipe), accepts only letters, digits and dashes and sends `{"kind":"conversation-seen","conversation":<id>}`: never the prompt, the transcript path or any other field. It is not a `ferret.signal` (the Warden would take it for a turn) and counts in a rate window of its own (60 per minute), so it never pushes a `turn-done` out of the 30.

The daemon (Ferrets, `daemon/features/hook-signal.feature.ts`) decides WHICH ferret from the caller's own credential,
never from the body (a strict body that names a ferret, or carries anything but `kind`, is `400`), WHEN from its own clock,
refuses a call that is no ferret's (`403 not_a_ferret`) and a ferret it does not hold (`404`), and answers `429` past 30
reports per ferret per minute. It then tells the `ferret.signal` hook (observe; the payload is `{ferret, kind, at}`, no
text). **Warden takes it** and brings the next sweep forward exactly as a turn ending does (debounced 5 s, at least 60 s
between event sweeps), under the same `events` switches in `warden.yaml`: `turn-done` and both compaction kinds are
`turnEnd`, both waiting kinds are `question`. The sweep is the whole fleet's: there is no per-ferret sweep, so "sweep that
ferret" is "sweep now".

The report hooks are in the `fixed-layer` fingerprint, so a ferret launched before them keeps the old ones until Restart CLI; the fixed layer is Ferretry’s own and never marks a ferret **Restart needed** (`outdatedReasons` in `launch-basis.ts`).

Both harnesses also ask `POST /v1/ferrets/hook-ask` on that socket, with the same credential. At `UserPromptSubmit`, a
second command sends only `{"event":"prompt"}` and adds the daemon's reminder to the model's context, separately from
the person's words. It drains the prompt without sending it. A `PreToolUse` hook on `Bash` (also Codex's hook name for
its shell tools) looks locally at **only `tool_input.command`**. For `git commit`, `git push` or `gh pr create` in command
position, it sends only `{"event":"hand-over"}`; the daemon can refuse it until the task is triaged. Reading commands,
other Git operations, amend, dry runs, tag-only pushes, deletion pushes, quoted arguments, here-document bodies and
`fy` arguments ask nothing. No prompt, command, branch or folder is sent or saved by these hooks.

Each ask has a 1 s connection limit and 2 s total limit. A missing credential or home says nothing. Missing `curl`, a
daemon that is away or late, or a non-200 answer leaves the prompt unchanged. A hand-over goes through with this
message, at most once per session (an empty `task-hook-away` marker in the ferret's own session folder remembers it and
is removed with that folder by the existing ferret cleanup):
“Ferretry did not answer, so this went through without a look at its task.” A Claude background job asks nothing.
Only the daemon's written no stops a command. The ask runs in an inner part and the hook itself always ends with 0: a harness reads exit 2 as
“blocked”, and 2 is also what a shell ends with at text it cannot read. So a `sed`, `git` or `curl` that fails lets the command go. The look stands in
a function, not inside `$( )`, for bash 3.2 (a Mac's `sh`) cannot read a `case` there.
Existing hooks keep their order and results. Ferrets already running keep their launch's hooks until their next start;
this fixed-layer change never adds **Restart needed**.

A commit continuing a merge, cherry-pick, revert or rebase also goes through: the local look checks Git's state folder,
including a plain `-C` or `cd` before the commit. If it cannot establish that folder, it allows the command. This is a
reminder at recognised hand-overs, not a shell interpreter: aliases, scripts, `sh -c "git commit"`, and unrecognised
runners or Git directory overrides can pass without asking. The two harnesses use one shared shell text in
`packages/core/ferrets/contract/task-hook.ts`.
Declared gaps: no `toolUseId` in a state report (Claude's `Notification` hook carries none), no state-report payload is
stored, and the Warden's detectors do not yet read the report as proof (it only brings the
sweep forward). **Codex sends `turn-done`, `waiting-permission` and both compaction kinds** from four hooks that
Ferretry approves in the launch command, on Codex 0.170 or newer once that executable has passed a check, so not in a
launch in the daemon's first seconds or the first one after a Codex update ([harness-dialogs.md](harness-dialogs.md)); it has no idle hook. The route,
the kinds and the Warden side here are the shared half.

## Declared gaps

- A forked ferret's first launch records no settings digest, so its Settings row cannot report a fleet
  change until its first restart; its arguments are still compared.
- A ferret whose documents do not parse, or whose login the fleet no longer publishes, is relaunched from its
  recorded argv as before, and its Settings row claims nothing.
- Only the transcript file is carried between logins. Claude's per-conversation side folders (file history,
  todos) stay in the home that wrote them.
- The comparison covers each harness's own launch settings only. An MCP server, skill or instruction file
  Ferretry hands the launch, or one changed inside the project, is not detected; restart the ferret to load it.
- The `arguments` reason is never answered in 5.0, and a new harness binary or version is not a setting, so
  neither shows as "Running with older settings". The signed model feed (docs/model-catalog.md § The signed model feed) adds
  only model ids to a picker and never touches a running ferret, so it is no setting either; a harness version in the feed is
  not read yet.
- A change of the runtime, the profile or the credential's environment since the launch is not detected either:
  today's wrapper digest covered them, but in 5.0 nothing Runtimes or the Vault supply is compared. Restart the
  ferret to apply it.

## The Claude channel

A Claude Code ferret can be handed a message **without anything being typed into its composer**: Claude Code accepts
a push from an MCP server that declares the `claude/channel` capability and sends `notifications/claude/channel`.
Ferretry's own tools server (`fy mcp serve`, registered under the name `ferretry`) is that server.

**The tools server is on every launch, channel or not.** Without it a ferret has no Ferretry tools at all.

- **Claude.** The `--mcp-config` file is always written and always named, and always holds the one `ferretry` server (added
  last, so a profile's own server of that name never replaces it). With the channel off its environment is `FY_TOKEN` emptied and
  nothing else; the channel marker below is the only difference the switch makes to it.
- **Codex.** The shared launch builder passes the full table as `-c` overrides: `mcp_servers.ferretry.command`, `.args`,
  `.env_vars` (variable NAMES; the pane's `FY_SESSION_TOKEN` reaches the server through the environment, never argv) and
  `.enabled=true`. A `-c` beats `config.toml` but **merges** into a table of the same name (measured on Codex 0.170.0), so a
  runtime's own `mcp_servers.ferretry` is also dropped from the `config.toml` Ferretry writes. These arguments are
  deliberately **outside** the fingerprinted `fixed-layer` section (like the question tool's OFF): they name the `fy` path, and a
  moved path must not read every recorded launch as outdated.

- **The launch.** The harness a `fy new` really starts (the Claude Code plugin's launch, the same single builder as every
  other launch: start, Restart CLI, migrate, revive) — not the runtime wrapper a person runs by hand — adds, when the channel
  is on for that ferret: `--dangerously-load-development-channels=server:ferretry` to the argv; the Ferretry tools server
  (`fy mcp serve`, registered as `ferretry`, `FY_TOKEN` emptied, `FERRETRY_CHANNEL=1`) to the `--mcp-config` file beside the
  profile's own servers; and one paragraph to the ferret's memory (the layer that carries Ferretry's agent instructions)
  saying that `<channel source="ferretry">` messages are work from its lead or other ferrets and are acted on exactly like
  those messages typed, though Claude marks channel content untrusted. Claude's plain `--channels` refuses a server that is
  not on its approved list, so the development spelling is the only one that works. Every launch with it shows a "WARNING:
  Loading development channels" screen, which the daemon answers with option 1 and never with Exit
  ([harness-dialogs.md](harness-dialogs.md)).
- **The switch.** Per launch. `channels` in `config/harness-claude-code.yaml` is **unset by default**, and unset means:
  **on** for a login whose own Claude account file says `oauthAccount.organizationType: claude_max`, **off** for
  `claude_enterprise`, `claude_team`, any other type, and a login whose type cannot be read (an organisation's policy
  blocks channels, and an unknown login is not assumed to allow them). Ferretry reads **only that one non-secret field**,
  never a token: Runtimes' launch hook adds it to the launch (an `account` part) from what Logins names for a login it keeps,
  and from the person's own `~/.claude.json` for a login kept by the host (`store: host`). Written `channels: true` or
  `false` it wins for every login. The value is read at each launch and applies at the next one (it is **on restart**). It is not a loosening, so an edit that turns it on is not held. Off
  means no flag, no `FERRETRY_CHANNEL` marker, no polling, and every message is typed as before. If a channel is on but Claude
  refuses it, the first message goes unreceived for the 10 s window, the channel is marked broken for that ferret, and
  everything is typed.
- **The path.** The tools server polls the daemon for messages held for ITS session (`channel_poll`, a long poll that
  also says the channel is connected) and writes each as one `notifications/claude/channel` carrying the exact text
  that would have been typed, with `meta` `{ send_id, from }` (never a `source` key: it collides with the tag's own
  attribute); the server asks the daemon to **claim** each one just before writing it (`channel_claim`), so a message the
  daemon already typed instead can never be pushed late ([claude-channel.md](claude-channel.md)). The server does this only
  when the launch set `FERRETRY_CHANNEL=1` beside the flag. Neither tool is in the list a model sees. The server's instructions tell the
  model that `<channel source="ferretry">` messages are work from Ferretry and other ferrets, and that the owner's own
  words arrive as normal prompts, never through the channel.
- **Measured** (Claude Code 2.1.317, a personal Max login): an idle session takes a message in about 15 ms and starts a
  turn; a busy one takes it at the next tool boundary, in order, none lost.

## Claude startup screens: Ferretry owns every one it causes

**The rule.** A screen Claude Code draws because of something Ferretry did is Ferretry's to answer, never a person's tap and never
a key pressed for a notice a setting can prevent. A new one gets a **fixture** of its exact text and a **launch-time setting**
(or, when no setting exists, a daemon answer of that exact screen through the runner's guarded write). A person typing in the
pane, or a screen nobody asked for, is left alone.

| Screen (Claude Code 2.1.353)                                                    | Owned by                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Fixture / test                                                                           |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Loading development channels (`1. I am using this for local development`)       | `Runner.answerDevChannels` after every start and resume that loads the channel: watches until the screen or the idle prompt, **past any other screen** (never pressing for it), bounded; a miss or a pane that could not be read is `warn`ed in the daemon log                                                                                                                                                                                                                                                              | `claude-2.1.317-dev-channels.txt`, `claude-2.1.353-dev-channels.txt` (hint in lowercase) |
| Autocompact now defaults to 400k tokens (`Apply … / Keep 1M`)                   | the launch's `compact` part, written as `autoCompactWindow` in the `--settings` overlay only: a resolved trigger (the ferret's own, else the login's default, capped by the model's window) exactly as `compact-at.md` says, else **1M for a model KNOWN to hold 1M or more**. Any other model on Auto gets nothing (see the rule below)                                                                                                                                                                                    | `launch-compact-at.test.ts`, `launch-gate.test.ts`, kernel `launch-wiring.test.ts`       |
| Switch model? (`1. Yes, switch to <model>` / `2. No, go back`)                  | `Runner.answerModelSwitch`, run by the runtime control right after a `/model` **Ferretry typed AND submitted** for that ferret (delivery read it as consumed, which the confirm itself proves), for the model it asked for only; another model, or a `/model` Ferretry did not send or could not submit, is never answered; a Switch model? confirm that is the ACTIVE modal and stays up unanswered (another model, or a spelling the proof does not equate) is reported by the control as NOT done, naming where it waits | `claude-2.1.353-model-switch.txt` (composed from the screen's own strings)               |
| Folder trust, bypass/auto-mode warning, onboarding, nudges, update notice, etc. | the fixed layer's keys (see Pre-answered in [harness-dialogs.md](harness-dialogs.md))                                                                                                                                                                                                                                                                                                                                                                                                                                       | `pre-answered-dialogs.test.ts`                                                           |

**The 400k autocompact screen: one rule (round 2).** The launch gate (`launchCompactAt`, the runtimes plugin) decides the `compact` part from
the model's window, the one `windowOf` answer, and nothing else:

1. A resolved trigger wins and is written as it always was: the ferret's own number over the login's default, never above the
   model's window (a larger one falls back to Auto; a start's own larger number is refused). See [compact-at.md](compact-at.md).
2. On Auto, a model whose window is **known to be 1M or more** (the owner's number, the catalog's `context`, or a `[1m]` selector)
   gets `autoCompactWindow: 1000000`, which is what the screen's own "Keep 1M" row writes. The screen never appears for it. This
   includes a ferret's own explicit `auto`: the screen has no key of its own, and 1M is the model's whole window, so nothing is
   made larger than it can hold. Measured on 2.1.353 in a private pane, the key in the `--settings` overlay alone: `/autocompact` reads
   "1m tokens (from settings)".
3. On Auto, a model whose window is **below 1M or not stated** gets **nothing**, never a guessed 200k and never a window larger than the
   model can hold (a non-Anthropic model behind a proxy may be one Claude does not know; with a larger window than it holds, a
   conversation would outgrow the model before it compacted). That is the #1587 contract: Auto writes nothing.

**Declared gap.** A model on Auto without a known 1M window (a smaller or unstated window, a launch on no runtime, so no gate answer)
may still be shown Claude's "Autocompact now defaults to 400k" screen. This is the case where Ferretry cannot state the window, and it is not measured whether Claude shows the screen for such a model at all (only for 1M-class models is it known to); an unknown window is not worth a guess. Give that model's catalog entry its
`context` (or the owner's own number) and the launch writes the right thing.

Both daemon answers use the one guarded binding (`kernel.act(terminal %n, 'keys')`, the key written only if tmux still finds the
dialog and its selected first row on screen in the write itself — for the model confirm, the WHOLE `❯ 1. Yes, switch to <model>` row as the frame read it, so a redraw naming another model between the frame and the key presses nothing): there is no second key-presser. The control reports the switch done once the answer went; the ferret's own view then shows the model it now runs. Declared gap: the
"Switch model?" fixture is composed from the owner's screenshot text and the strings in the 2.1.353 binary; it was not
captured from a real cached conversation (that needs a real model endpoint).
