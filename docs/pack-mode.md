# Pack mode

A ferret can hand self-contained parts of its work to **sub-ferrets** — other ferrets, each running on the
model that suits its part: the strongest model for a plan or a review, a fast cheap one for a mechanical
sweep, another family for a second opinion. **Pack mode** is the switch that tells a ferret it may, how to
pick the model, and the limits it is held to.

This page is the contract. The wire shapes are `packages/protocol/src/lib/pack.ts`; the daemon's logic is
`packages/daemon/src/lib/pack/`; the instruction text is `PACK_INSTRUCTION` in
`packages/fleet/src/lib/account/fixed-layer.ts`.

## The switches

| Switch          | Where                                                               | Default |
| --------------- | ------------------------------------------------------------------- | ------- |
| The machine's   | `packs.yaml` `enabled`; Settings › Pack mode                        | on      |
| One ferret's    | `config.pack` on its session document (absent = on); `PATCH …/pack` | on      |
| What it is told | `FY_PACK=1` or `0` in its launch environment, written at its start  | —       |

A ferret whose environment holds no `FY_PACK` — one started before Pack mode existed, or whose start could
not write it — is given what its record says at every launch (the same rule, from `config.pack`, the
machine's switch and its depth) rather than nothing; a stored value still wins.

- A new ferret gets `FY_PACK=1` when the machine's switch is on **and** it sits shallow enough to start a
  sub-ferret of its own. A ferret at the deepest level is never told about a door it cannot open. A
  learning miner or a warden is never told; an adopted conversation (`fy new --continue`, Import) is a
  top-level ferret and is.
- `GET /v1/ferrets/:ferretId/pack/switch` (`operator`) says how one ferret's own switch stands: `{enabled}`, on where nobody
  switched it.
- `PATCH /v1/ferrets/:ferretId/pack {enabled}` (`operator`) switches one ferret. Like Hypermedia, a running
  ferret is not re-instructed — the change is in its system prompt from its next launch, and the answer's
  `note` says so — but switching it **off** makes `fy new` refuse it `pack_off` at once.
- `GET /v1/ferrets/:ferretId/pack` rows carry `spend` and `context`. **Spend is Usage's, never Pack's own**: one
  `UsageApi.sessionSpend` call for the whole pack answers from the folds the Context view uses (so both show one number; Pack
  reads no transcript and sums no turn). `inputTokens` is the gross billed input, cache reads included, for Claude and Codex
  alike. A session Usage has not read yet, cannot read or read only in part SAYS SO: `pending` and `unreadable` give no
  `spend` and a `spendWhy` sentence; `partial` gives the counts so far with `partial` (a floor); a read session with calls no
  rate covers gives `costUsd` as a floor with `unpricedCalls` and `costWhy`; with Usage off every row says so. The Pack view
  marks a cost `~` while its ferret is still at work (the cost so far) and `≥` for a floor, and a total is a floor when any
  member's cost is missing or incomplete, and there is NO total at all while no member has a reading ("No total yet" with the reason; a
  `≥` is only ever beside a real reading, and a pack that really spent nothing is a plain $0.00). **A caller reads a member's spend only
  where Usage's own per-ferret rule lets it** (`ferretReach`, the rule the Context view uses: a person reads every ferret's, a ferret its
  own lineage's): a member it may not read is never sent to Usage, carries no number, says "Not shown to this device." with
  `spendHidden: true`, and the total says it leaves those out; a table read in flight is shared only between callers of the same
  identity. `context` is how full the window is: `now` for a live ferret, `last` for an ended
  one, not a peak; only the first 64 members are read for it, the rest say so in `contextWhy`.
- The table's `self` is the asked ferret itself (depth 0), read like a row but outside `rows` (and inside the 64-row bound),
  so the Pack view can draw the tree's root and total the pack. It is bound like the rest: its report and its bytes
  count against the same 64 rows and 8 MiB.
- The table's `ancestors` are the ferrets ABOVE the asked one, oldest first: its parent (`above: 1`), that one's parent (`2`), up to
  the first ferret nobody started (owner, 22 Dec: "auto ferrets should be able to see their parents too"). Each is a row like the
  rest — name, model, state, task, PR, spend and context — but it is not a member of the pack: it is not in `rows`, and the pack's
  totals leave it out. **What a ferret above said is never sent** (no `last`): names, ids, states and figures only. A caller sees an
  ancestor only under the very test that let it ask for the pack (it may touch the ancestor, or the ancestor may touch it); the
  line is cut at the first ferret it may not see, so it is always one unbroken chain down to the asked ferret. Its spend (cost, turns, tokens) follows
  Usage's own per-ferret rule like every member's, so a ferret reading its parent sees the parent's name and state and
  "Not shown to this device." for those; its context fullness is read like every member's context and is shown (a ferret may already
  read its lead's own pack, context and last report included). The walk stops at a parent no longer held and at a loop. Absent when there are none.
- **The Pack view** (`ferret.side` panel `pack`, `packages/plugins/packs/app/views/pack-panel.tsx`) is an instance tab: it opens
  from "+" and the ferret menu's "Open Pack", never from a fixed tab. It makes the two reads above for the whole pack, never one per
  ferret. It is ONE page whose Graph is a tree drawn DOWNWARDS (owner, 22 Dec: "opening downwards, instead of sidewards, on desktop"):
  the ferrets above the asked one stand one under the other as small chips with a line down; "You are here" is centred over the grid of the
  ferrets it started, in rows of as many 256 px columns as the canvas width allows (the width only, never what is open; a column is
  always 256 px wide); more than fit wrap into the next row, a trunk runs down the left margin and each row has its own rail. A branch
  opens BELOW its box, in its own column, indented 24 px with its rail at the left, to any depth, so opening makes that row higher and
  pushes the rows under it down, and nothing beside or above it moves; a child ends at the same right edge as its parent, so a narrow box
  says its last line in short words (`9 turns · 3.8M · 81%`, the full words for a screen reader). One column (a phone) is the same tree
  as folders. A box is four lines (the name, a real link to its chat, and how it is doing; what it last said; the model and the cost;
  `turns · tokens · context`), a second real control, "Details of <name>", that covers the rest of the box, and — when it started ferrets
  of its own — a "+N" button under its lower edge (a ring when one of them, at any depth, needs you) that opens them. A ferret with more
  than 8 children draws the ones that need you or work and folds its waiting ones into one last chip, "+6 waiting", that opens and folds them
  in place; an open or folded chip never hides someone who needs you. **Order, everywhere: needs you, working, waiting, ended**; it
  stays as first seen while a branch is open or a box is selected and is sorted again on "Back to You are here". Pressing a box (not its
  name) shows its details: on a wide page a section at the top of the right column, on a phone a sheet from below (the phone's back
  gesture closes it); they hold the last words in full, the figures and why one is missing, Reply for a ferret that needs you, and
  Open chat. Which branches are open belongs to the panel, so an open branch stays open when the pack is read again; "Open all" /
  "Fold all" opens or folds every branch and every waiting chip. The canvas is as tall as its tree on a mouse screen (up to 2400 px)
  so the page's own wheel shows it all; it is dragged, and zoomed with Ctrl or ⌘ and the wheel or a pinch, never by a plain wheel; on a
  phone one finger moves the tree and two zoom. At most 150 boxes are drawn and a sentence says how many were left out. The Graph can also
  be the same boxes as a **List** (no lines, the ferrets a box started indented beneath it, one real nested list with `aria-expanded` on
  the fold). It reads the same two tables as before and, below the page, draws the ledger, "Last reported" and "State changes". A pack
  of more than 12 members opens with its ended ferrets hidden and says how many. The column is 400 px by default and at most 720; the
  shell's **Expand** button in every side tab's row (wide screens, "Back to chat" / Esc to return, never remembered) gives the column the
  whole row, and with it the 900 px desktop layout. Hiding and showing the panel never puts a second request out beside one still in
  flight. Nothing in it is estimated: a figure the daemon did not measure is left off the box and said, with its reason, in the details
  ("not measured", or "not shown" when this device may not read it), never a zero. An old saved layout or link that names the Helpers
  tab (`helpers`) lands on the Pack page: one alias (`currentPanelId` in `packages/app/src/layout/layout.ts`), no migration.
  **Parent and child are drawn, not implied** (owner, 22 Dec): every line runs from the ferret that started a ferret to the one it
  started. In a ferret's own header a helper says "started by <name>" as a link (and "Auto ferret" first when nobody typed to it), and in the
  ferret list a helper says "helper of <name>" (or "auto helper of <name>"): beside the rail that joins it to its starter, and as well where it
  stands at the top because its starter is pinned, waits on you, ended or works in another folder. The list of one line (density minimal) has an arrow before
  the name there, with the same words as its title.
- `GET /v1/ferrets/:ferretId/pack/events?limit=` (`operator`, default 50, at most 200) is the Pack view's state-changes
  log, newest first, with `total` so the app can say how many a limit left out. It holds names, state words and PR
  numbers, never a ferret's own words. Every event is dated by ITS OWN source: a ferret's birth, end and prompt by the
  Ferrets record's times, a PR's opening and merge by the times GitHub gave the board's PR cache (`openedAt`, `mergedAt` on
  the row's `pr`). What has no time of its own — a failing check, a question waiting on you, a PR whose opening time was never
  cached — is `status` ("Right now"): a present-tense line with no time, never an event dated by another clock.
- **Who wrote to whom** (`GET /v1/ferrets/:ferretId/pack/messages?limit=&ferretry=`, `operator`, default 200, at most 500) is the
  Pack view's message sequence diagram: newest first, each message two names, a time and what became of it (`delivered`,
  `waiting` to be typed, `unsure` — typed but not proven, so it may have landed — or `not-delivered`), with `total` so the app
  can say how many a limit left out. **It never carries a message's words**, not even a masked excerpt. Sibling messages are in it:
  a helper may write to another helper with `fy send <name>` (it cannot stop or read one), and the message is recorded at the
  receiver like any other. It reads each member's **delivery queue** (every message, one row per sender) and then the **send
  ledger** for rows the queue lacks (a direct send to an interactive ferret); the ledger alone would keep only the first sender
  of a combined delivery. The pack is its whole **lineage**: ended helpers count however long ago they stopped (a helper that finished three hours ago
  is still drawn, and what it wrote is shown under its name). A member's two stores are read once for the pack (four members at a
  time, at most 64 members — the live ones first, the longest-ended left out and counted in `notRead` — shared by concurrent
  viewers and kept for 30 s, as rows of id, time, sender and outcome only: no message text is ever kept), so a pack of dozens
  costs a whole store per member, not per refresh. The senders are a
  ferret of the pack, **You** (a person writing in a ferret's chat) and **Ferretry** (the daemon's own notices: the Warden,
  Agenda, Board…), which are left out unless `ferretry=1` and counted in `ferretryTotal`. The answer states what it cannot see:
  `unreadable` (a member whose store would not open), `notRead` (members past the 64) and `fromOutsideTotal` (sent to the pack by
  a ferret the registry does not list as part of it — from outside, or archived — not drawn). It does **not** count messages from a pack member to someone outside the pack — they sit in
  that other ferret's store, which is never opened — and a send refused at the route (a name nobody has, a ferret out of reach)
  was never accepted, so it has no record at all. The page says both in words. The diagram (`MessagesSection` in `packages/plugins/packs/app/features/pack-messages/`, one self-contained element
  the Pack page hosts: it owns its read, its styles (`fy-pm-*`) and its state, **closed until opened and remembered on this device**;
  nothing is read while it is closed) has a lifeline per ferret (the lead first,
  then helpers in tree order, then You and Ferretry), time running down, an arrow per message (dashed when it did not arrive or
  may not have, with the outcome in words beside it), a filter by ferret and "only between these two", zoom and a scrolling
  board, and says "Showing the newest N of M messages". In a narrow column it is a list: "A → B, 10:42" and the outcome. No
  `fy pack messages` verb: `fy pack` is the table only, and the diagram is a page for a person.
- Switching the machine off makes every `fy new` refuse `pack_off` at once; ferrets already running keep
  their instruction until their next launch. The sub-ferret **limits** hold either way.

## What a ferret is told

Pack mode is a section of the **appended system prompt** (Claude `--append-system-prompt`, Codex
`developer_instructions`), never the tools server's MCP instructions: a harness weighs the system prompt
far above a server's text. The runtime wrapper composes it per ferret at exec time
([hypermedia.md](hypermedia.md#delivered-as-system-instructions-per-ferret)). Exactly this, for a binary
called `fy`:

```text
Pack mode: hand self-contained parts to sub-ferrets, never to built-in helpers; do small things alone. No page tool? Use browser_open, browser_read. Pick models by the Routing line.
1. `fy recommend` lists usable models, most quota first, with start commands.
2. `fy new --runtime <runtime> --model <model> [--effort <level>] --name "<short task title>" "<complete brief>"` starts one (`fy new --auto "<brief>"`: Ferretry chooses). `--name`: 2–5 Title Case words. The brief is all it knows: what to do, where, what to report, and to ask you when a fact is missing.
3. If refused (out_of_quota, not_logged_in, cli_missing, probe_failed, …), read why, try the next. limit_reached/depth_exceeded: do it yourself. Queued: carry on.
4. `fy wait <id>` prints its result; check it, then combine. Done ends a helper; to go on: `fy resume <id> "<message>"`. Label sends: `--kind blocker|action|fyi` (fyi rarely).
Check children with `fy status --subtree` instead of asking them. Delegate screenshot review to a sub-ferret and keep only its verdict.
Stop unneeded sub-ferrets: `fy stop children <your id> --yes`.
```

The Pack section then ends with the **whole routing prompt** ([The routing prompt](#the-routing-prompt)) as
one line of its own, `Routing: …` — the same text Jev decides with. The daemon renders it into
`FY_PACK_ROUTING` at **every launch** and never stores it, so a restart hears the prompt saved now. The rendered
line is shared, not re-derived per ferret: it is kept while the configuration load in effect holds (a saved
file replaces it) and for 30 s at most, because every running ferret's "outdated" mark builds the environment a
relaunch would, and deriving the line reads the whole runtime catalogue. Each line is
trimmed and its bullet dropped, lines are joined with a space after a sentence's end and `; ` otherwise, a
double quote becomes a single one, and a backslash or control character is deleted. The wrapper appends it
only when `FY_PACK=1`, and deletes any quote, backslash or control character again first, so a value nobody
checked cannot break either harness's quoting.

Built-in helpers are **off while Pack mode is on** (owner, 2026-12-26: "just disable sub-agents all together when pack mode is enabled"): `FY_PACK=1`, set at every launch, is the one switch, and each harness's launch reads it. **Claude Code**: its `--disallowed-tools` flag is ONE list, `AskUserQuestion` always plus `Task`, `Agent` and `Workflow` (the helper tools: `Task` is the name in 2.1.353, `Agent` the newer one) — measured on 2.1.353, the tool list then has no helper tool and keeps `WebFetch` and `WebSearch`; a person's own `--disallowed-tools` adds to it, never replaced. **Codex**: `-c agents.enabled=false -c features.multi_agent_v2=false`, both (the `agents` table's `enabled` key, read in the source of tag rust-v0.174.0; a person's own `features.multi_agent_v2 = true` makes Codex skip `agents.enabled`, so the second one closes that). MEASURED with `codex debug prompt-input` on codex-cli 0.174.0, the release Ferretry installs on a new computer (`CODEX_VERSION`), and on 0.170.0, the tests' pin: `spawn_agent`, `wait_agent`, `followup_task`, `interrupt_agent`, `list_agents`, `send_message` and `collaboration` are gone and `exec` stays. With a `config.toml` that switches `multi_agent_v2` on (plain key or as a table) `agents.enabled=false` alone leaves the tools and the pair removes them. The features `multi_agent` and `multi_agent_v2` alone do NOT remove them, so they are never used alone. **Oldest Codex that takes it: 0.145.0** (also 0.156.1 and 0.166.0 tried: they start and lose the tools). **0.140.0 and older refuse to read their settings with it** (`invalid type: boolean false, expected struct AgentRoleToml in agents`) while they start without it, so a Pack ferret on such a Codex does not start. **A Codex older than 0.145.0 does not start in Pack mode: update it** (`fy harness <claude-code|codex> update codex`, or the update dot on Settings › Machines). No version gate: a Codex that old is updated. **Other agents**: see the table below. A running ferret hears it at its next launch, never by force. Pack off = exactly as before. **Page reading:** a chat that has no `WebFetch` of its own (Claude Code can hand it to a built-in `web-fetch` helper, which refusing helpers removes) uses Ferretry's browser pages, `browser_open` then `browser_read`; shown working on example.com in such a chat. What the program does with `WebFetch` when the helper tool is refused in such a chat is **not known** (not tried: it needs a paid run). A skill with `context: fork` under the refusal: **not known**. Some chats of Claude Code read pages through a helper (seen in the chats of three ferrets on Opus 5.6: no `WebFetch`, and a built-in helper named `web-fetch` stands in for it; the cause is not known); with the helpers off they use Ferretry's browser pages. A ferret that is already running keeps its helpers until its next restart; Ferretry does not mark it. A ferret that may not start sub-ferrets any more (the limit is reached) does the work itself then.

**Size.** Every Ferretry instruction together is at most about 8 KB (≈ 2,000 tokens) with every section on
and the longest routing prompt:

| Section                                  | Characters | ≈ tokens | When                        |
| ---------------------------------------- | ---------- | -------- | --------------------------- |
| Tools (terminals, browser pages)         | 1,294      | 324      | every agent runtime         |
| Ferretry settings (short "Set up" skill) | 576        | 144      | every agent runtime         |
| Notify (`fy notify`, the Inbox)          | 303        | 76       | every agent runtime         |
| Board (opt-in; `fy task`, tasks)         | 757        | 189      | every agent runtime         |
| Agenda (`fy agenda`, with answer shapes) | 1,289      | 322      | `FY_AGENDA=1`               |
| Hypermedia                               | 1,320      | 330      | `FY_HYPERMEDIA=1`           |
| Pack mode                                | 1,109      | 277      | `FY_PACK=1`                 |
| Its routing line                         | ≤ 1,210    | ≤ 303    | `FY_PACK=1`                 |
| Lessons                                  | 238        | 60       | `FY_LEARNING_PASSIVE=1`     |
| The tools server's MCP instructions      | 112        | 28       | always — one line, no rules |

The full "Set up Ferretry" skill (4.2 KB) is no longer in any prompt; the settings section points at
`fy config guide`, which prints it. A test keeps the whole prompt, with the longest routing prompt, under
8 KB (the Tools section grew by 351 to teach the login rule and `terminal_request_input`: do the login or website step yourself, ask the owner only for the one secret value, then by 6 more, its wording tightened, to teach `browser_request_input` and to never create a passkey; the old always-on Agenda section became the short Notify rule, and its words moved into the Agenda section, which only a ferret in agenda mode carries — [notifications.md](notifications.md#agenda-mode); Hypermedia grew by 335 to teach `chart`) and the Pack section itself under 1,050 characters. The always-on Board
section (749, with the task-writing rule, How to test and the lane-by-category rule) was paid for, not added on top: the tools are named by prefix (`terminal_*`, `browser_*`), map, media
and chart's full spec moved behind `fy render guide <type>`, and the lessons rule was compressed. The measured total
is 7,246 without the Tools growth above (the Board rule teaches How to test and which lane by the kind of work, in tightened words, the lane rule paid for by tightening Hypermedia; the Agenda section carries the required `--premise` and `--context`, the self-contained, full-Markdown, hypermedia rule, the reply-rests-the-item rule — `agenda answer` brings it back, `done` closes it once nothing is left (it replaced the older `edit --back`, in one character less) — and the rule that an owner's question about an item is answered ON it (`agenda answer`, options kept) and an unanswered question is closed only with `done --reason`, paid for in its own words and by raising the cap from 7.9 to 8 KB; its one kind → answer-shape line, `AGENDA_SHAPE_LINE` from `@ferretry/protocol`, replaced the old per-kind flag hints and was paid for by tightening the section's own wording, leaving 6 characters under the cap; the `form=` clause for agenda forms, added after, was paid for by trimming the Lessons rule, so the measured total is 7,841), and the test keeps at least 150 characters of headroom under the 8 KB cap. The routing line grew from a 150-character
summary to the whole prompt when the use-case guide became one routing prompt, so the agent decides with
exactly what Jev is told. The agenda-first model (2026-11-03) rewrote the Agenda section to teach what an agenda
is — one channel of the owner's attention, the three-part test, search-check-open, the states, the type stages,
splitting and chat discussion — and the Board section to say a task shows progress only, its asks ride its agenda,
and there are no umbrella tasks. It was paid for by the Board section's gate words and its full `fy task new`
example, and by tightening the Agenda section's own wording: agenda 1,237 → 1,285, board 802 → 638, the measured total
7,841 → 7,725. That leaves 125 characters under the cap for the agenda verbs that ship next (`answer`, `rest`, `log`,
`split`, `merge`), which join the section when they exist. Review round 1 restored the owner's two standing rules —
"Bug batch: ONE agenda, line each + where tracked." and "Owner Q: answer ON it, options stay; no item: ONE `-k info`." —
paid for by tightening the Agenda section's other lines: agenda 1,285 → 1,276, the measured total 7,725 → 7,716
(7,730 counting the 14 section-separator characters), leaving 134 characters under the 7,850 cap (120 counting the
separators). The agenda body rule (keep the body a one-screen summary; link the full report) then took the agenda
section 1,276 → 1,319 (cap 1,290 → 1,330). With the send-label rule that took Pack to 1,026, the measured total is 7,814
(7,828 counting the separators), leaving 36 characters under the 7,850 cap (22 counting the separators). The
pack-status rule (`fy status --subtree`, screenshot review by a sub-ferret) then took Pack to 1,166 and the total to 7,954, over both
caps; the Pack wording was tightened (1,166 → 1,046, no rule dropped), so the measured total is 7,834 (7,848 counting the
separators), leaving 16 characters under the 7,850 cap (2 counting the separators). The merge of that with the agenda model tightened
the Agenda section's own wording (the repeated "unsure: closest", `done <id>` → `done`, `"<the ask>"` → `"<ask>"`, the form's
"text in the reply", which the help already says, "on it" in the chat line, "say so" and "your"): agenda 1,319 → 1,230, the measured
total 7,745 (7,759 counting the separators), leaving 105 characters under the 7,850 cap (91 counting the separators).
Final review then restored "on it" in the chat line (the owner's words go ON the agenda item): agenda 1,230 → 1,236, the measured total
7,751 (7,765 counting the separators), 99 characters under the 7,850 cap (85 counting the separators).
PR 3's conversation verbs then joined it — `log <id> --reply|--rest` in the chat line, and `split` and `merge`
in the splitting sentence — partly paid for by `answer <id> "<text>"` → `answer <id> "…"`: agenda 1,236 → 1,266 (cap
1,270), the total then 7,781.
The Hypermedia line then learned `task` and `board` (live board tasks) on main, 1,288 → 1,320. Together with PR 3's agenda the measured total is
7,813 (7,827 counting the separators), 37 characters under the 7,850 cap (23 counting the separators). The task-asks PR then
reworded the Board section ("Before it's ready to try:", "lane by work", "add to one") and kept "show progress only": board 638 → 631, the
measured total 7,806 (7,820 counting the separators), 44 characters under the 7,850 cap (30 counting the separators).
PR 10 (teach round 2) re-read the Agenda and Board text against the spec and found every rule and verb (`answer`, `rest`, `log`, `split`, `merge`, the stages) already taught except the `done` verb and "say so" when unsure. Review round 1 added both, paid for by "logs their words verbatim" in place of "puts their words on it verbatim"; round 2 put the chat reply's teaching "link it" back and paid for it with "unsure→closest" in place of "unsure: closest": agenda 1,266 → 1,269 (cap 1,270), the measured total 7,806 → 7,809 (7,823 counting the separators), 41 characters under the 7,850 cap (27 counting the separators). `teaching-spec.test.ts` now holds each verb and the stage chain to the spec.
The body as the live document (F909, the owner on !A332: "the chat is the stream of log, the body is the DB") then replaced the body rule above: `--where`=short status on the open line, and "Body=live doc (report/plan/status): rewrite it whole (`edit --body-file`); chat points at it." on the state line, paid for in part by the old "(rest: `--body`, one-screen summary; full report: `--link`)", ", `--where`=now" and "Keep current (`edit`)": agenda 1,269 → 1,289 (cap 1,270 → 1,300), the measured total 7,809 → 7,829 (7,843 counting the separators), 21 characters under the 7,850 cap (7 counting the separators). The whole-prompt cap is unchanged.
The owner's asks are public tasks (the owner, 2026-11-04: "when user ask for ticket or tickets, make sure they are not internal. the board should answer 'What's the current status of all the things I asked you to do'") added one Board sentence, 631 → 757 (cap 700 → 760). It was paid for in part by Pack (1,046 → 1,038: "agents, ") and Tools (1,299 → 1,294); the Agenda, Pack and Hypermedia wording that is left is pinned by tests, so the **whole-prompt cap was raised 7,850 → 7,950** (`8_000 - 50`), the measured total 7,942 (7,956 counting the separators, as every earlier figure here is counted: the cap is on the section text, and 44 characters remain under 8,000).

The tabs (&F923) then made the main tab, "Where we are now", the first and default tab, as long and rich as it needs to be, and let a ferret add tabs of its own: the open line dropped ", `--where`=short status", and the state line became "Live doc=tabs, rewrite each whole: `edit --where-file` (main), `--body-file`, `--tab-file Name=f`; chat points at it.": agenda 1,289 → 1,289, the measured total unchanged.

The owner then asked for the body to be split by content type (&F946: _"split by content type, unless there's no serial dependency … a long continuous report should STILL be 1 tab"_): the state line became "Live doc=tabs by content kind (serial stays one), rewrite each whole: …", paid for in part by the open line's placeholders (`--premise "<now>" --context "<facts>"`) and an unquoted `--term X=meaning`: agenda 1,289 → 1,311 (cap 1,300 → 1,320). The rest of the wording is pinned by tests, so the **whole-prompt cap was raised 7,950 → 7,970** (`8_000 - 30`), the measured total 7,964 — still under 8 KB.

The owner's board-and-agenda teaching (&C48, 2026-11-04) then added five rules and paid for them inside the 8 KB:

- **Board** (757 → 814, cap 760 → 820): the board runs itself (_"TASK no longer have user interactivity anymore! agenda
  tracks all those"_: a task never asks; answers, tests and Done ride its agenda, which moves it), public = the owner's
  asks and private = the ferret's sub-tasks, planning is a phase, the title and summary read as a sitrep, and the task's
  status (`--status-{now,done,next}`), and **read → edit** (the owner: _"we need to read to know what needs to be
  updated, else there might be many segments that might be outdated!"_: `fy task show` whole, then edit every stale
  part). Paid for by "(`fy board lanes show`)", which the move's
  help and refusals already print, and by tighter words for the umbrella, related-task and agenda sentences.
- **Agenda** (1,311 → 1,380, cap 1,320 → 1,390): every update reads the item whole (`show`) and edits every stale part
  — premise, context, the ask, its options and kind (how to reply), still-open and each tab (!A358); the tabs
  hold any kind of content (to-dos, steps, explainers, results) and steps and explainers stay there. Paid for by the
  stage chain and `--stage` (the owner: _"now agenda doesn't have a "main" type any more"_; the stage stays in the
  daemon and in `--stage`'s help) by `--where-file|--body-file|--tab-file` written as one flag list. Review kept the open line's value
  placeholders, so a copied command runs.
- **Agenda, 5.0 verbs** (1,386 → 1,340, cap 1,390): the prompt teaches only the verbs 5.0 has (`add`, `answer`, `show`, `ls`,
  `done`, `dismiss`): `split`, `merge`, `rest` and `log` are gone. D3 then taught `show --yaml` → `patch` back (1,340 → 1,386: the
  rewrite-the-whole-item rule, the merge recipe — `done <from> --reason "merged into ^A<to>"` then `patch` the target — and the
  owner's words verbatim in a `Conversation` tab), paid for by "chat points there", "answered", ", with answer", "the topic's" and "re-show"; review put "serial stays one" back.
- **Hypermedia** (1,320 → 1,209): the owner's explainer rule — ADHD-friendly, said in those words, an example for each
  point, and interactive visuals the reader changes, never steppers (_"interactive should not be steppers -- there's no
  need for steppers"_) — paid for by tightening the section's first lines and its
  mermaid, svg and html lines. Every page draws the same parts
  ([hypermedia.md](hypermedia.md)), so it names no place where one does not draw.

The cap now **counts the blank line between sections** (14 characters), as the composed prompt has it — every earlier
figure above left them out. The measured total is 7,993 with them, so the **whole-prompt cap is now `8_000`**: the 8 KB
itself, 7 characters of headroom. The next rule must be paid for in words. The sub-ferret section grew 759 → 840 (cap 760 → 880) for its task line (read it, then edit its status and How
to test; the old "Your final report says how the owner tests it" went, since the holder now writes it); it is not in
the lead's total, and the sub-ferret prompt (2,631) stays smaller than the lead's (2,910).

The owner's rule "agents should always rebase before pushing" (C58 O17, 2026-11-16) added one sentence to Tools. Since 2026-12-23 it reads: "Before every push, bring your branch up to the latest base: rebase if it was never pushed, otherwise merge the base in. Never force-push a branch somebody has read." (the first version also ordered `--force-with-lease`, which breaks a branch a reader has read: the sha only moves forward). The rest of the wording is pinned by tests, so the **whole-prompt cap went `8_000` → `8_250`** and the Tools cap 1,300 → 1,530: 8,232 measured. The `pre-push` gate that backs it is in [Linting](standards/linting/index.md#pushing-a-branch-that-is-behind-its-base).

The owner's own routing text has its **own room**, apart from all of the above: the size test holds the Pack section's FIXED text (everything but the `Routing:` line) under 7,041 characters, exactly the room it had when the routing limit was 1,200 (8,250 minus the 1,209 that limit took), and the fixed text must not grow into the owner's room. The routing text rides WHOLE in a started ferret's instructions, Claude and Codex, up to its limit of 4,000: a test starts both with a 4,000-character line and finds it unchanged at the end of the instructions.

## The routing prompt

ONE setting says which model runs which kind of sub-task: `routing` › `prompt` in `config/packs.yaml`, plain text of
at most **4,000 characters** (one constant, `MAX_ROUTING_PROMPT_CHARS`, which the ban reader reads to as well; it was 1,200 until 2026-12-25). Both deciders read the same text, in either mode:

- **The asking ferret** reads it whole in the Pack section of its system prompt, and again in `fy recommend`.
- **Jev** is given it as its guidance once Jev is connected (it is not today).
- **`fy new --auto`** starts on the first ready model it **names**, in the order it names them, and on no other: a model the prompt never names, or says "never" about (the prompt is read by clause — a clause ends at a semicolon, a full stop or a line that does not lead into a list — and every model or family after a negation such as never, not, no, cannot, any "n't", avoid, without or except is ruled out until a word that gives permission again, so "never Astra models" rules them out; a name with a negation after it ("X: never", "X is too expensive, don't use it") is ruled out too, while "never at max" and "if X is not ready" rule out nothing. In doubt a name is ruled out. The reading is a help, not a proof: look at the line `fy recommend` and `fy new --auto` show first, which names what auto will use, what it never uses and what it did not understand. Known limits, deliberately left: "X is too expensive" and "Y rather than X" do not rule X out. A condition Auto cannot meet by itself — "only with my yes", "needs my approval", "with my approval", "ask me first", "only if I say so", "only when I ask", "only on my request" — ties the model (or family) to the owner's yes. It ties the list of names (models and family words, joined by a comma, "and" or "or") right BEFORE the words, or, when the words lead straight to a name ("ask me first before X", "only with my yes X"), the list right after them; standing alone in a sentence of its own ("Use X. Only with my yes.") it ties to the last names of the sentence before; in the turned order ("Before you use X, ask me") it ties the names between the two; words that only lead to the name ("you use", "before taking", "if you want to") do not end the list, but a bare "use Y" right after the words, with a name already before them, is a new permission; tied to nothing it is told as not understood and Auto starts nothing ("Not understood: \"ask me first\" (it ties to no model), so Auto starts nothing."). With it: Auto never takes it and the line says why (`GPT-6 Astra: the prompt asks for your yes first, so Auto does not take it.`); a person who names the model starts it as before. A dashed word that names no model here ("nova-9-old") bans only the models that carry ALL its parts, and is told as not understood when none does. The prompt is read whole or not at all: one longer than the limit (an old or hand-made text; a saved one cannot be) makes `--auto` start nothing and say so — "The prompt is longer than 4,000 characters, so Auto cannot read all of it. Shorten it, or name a model." — while a start that NAMES a model is not touched), is never started by it, only listed by `fy recommend` with its command. The daemon asks Packs (the `start.choose` hook); `--model`, `--harness` and `--effort` only narrow that choice and are never changed, `--login` is refused with it, and nothing ready is a refusal that says why: it never falls back to the default runtime. When the runtime it chose is refused for its own sake (no quota, a login that needs signing in, a model not offered), the NEXT model the prompt names is tried, each once, only before anything is written or launched, and the answer lists every one it skipped and why. A refusal about the caller, the project or the run (a limited helper, a budget, a money stop, a grant) ends the start at once with its own sentence, as does a check that failed or timed out. A model is tried on the one runtime with the most quota left; the same model on another login is not tried before the next named model (use `--runtime` to pick that one by hand). The default prompt a machine gets lists everyday coding first, so `--auto` takes the balanced model unless the owner writes a prompt of their own.

```yaml
# yaml-language-server: $schema=schemas/packs.json
routing:
  prompt: |
    Planning, review and security-sensitive code: claude-opus-5-6 at max; gpt-6-astra for a second opinion.
    Everyday coding: claude-sonnet-5-5. Chores and bulk edits: claude-haiku-5-5 at low.
    When claude-work is low on quota, prefer glm-5.3.
```

- **A model is named** by its id or its catalog label, ignoring case — `claude-opus-5-6`, `Claude Opus 5.6` —
  exactly as the editor highlights it (`packages/protocol/src/lib/pack-mentions.ts` is the one recogniser both
  use), so the highlighter and the router never disagree about which word named which model. An **effort**
  written right after a name — `claude-opus-5-6 at max`, `@max`, `(max)` — is that model's effort for
  `--auto`, when it is one of the model's own.
- **No `prompt`: the default.** A machine that never wrote one gets one rendered from the catalogs in effect:
  the strongest tier at its highest effort for planning, review and the hardest code (with another family's
  strongest for a second opinion), the balanced tier for everyday coding, the fast tier at its lowest effort
  for chores — a model a runtime here runs before one nothing here runs, providers in the order Anthropic,
  OpenAI, Z.ai, DeepSeek, Kimi, MiniMax, Qwen, Ollama, then the rest. It moves with the catalogs without a
  release.
- **A model the prompt names that nothing here runs is kept**, never removed: a prompt is portable between
  machines. `--auto` skips it; the editor shows it muted, and an unknown model-like word red.
- **Where it came from.** `suggested: {by, via, at, acceptedAt, mode?}` records the model that rewrote an accepted
  clean-up, or wrote one (`mode: generate`); `fy recommend` and the settings page say so. Saving the prompt by hand drops it — the text is the
  owner's own words again.
- **Tolerant read, strict write.** A prompt longer than 4,000 characters does not check, and the last good
  version stays in effect. An OLDER build (limit 1,200) that reads a text over 1,200 characters does not check the WHOLE `packs.yaml`, and its last good copy is the same long text: nothing of the file is in effect there, so every Pack setting falls back to its default (Pack mode on, 20 / 4 / depth 2) until the text is shortened to 1,200 characters or the build is updated, and the app cannot save a Pack setting there meanwhile. The file itself stays whole. Shorten a long routing prompt before going back a version. A routing prompt never loosens anything (it widens nothing a ferret may do or
  spend), so an edit is never held.

### Older files

5.0 reads only `packs.yaml`. A `models-guide.yaml` or `pack.yaml` from before is not read and not converted: say the routing prompt again under `routing` › `prompt`.

## `fy recommend ["<task>"]`

`POST /v1/pack/recommend {task?}` — `operator`, `fleet.use`. It prints the **routing prompt** in effect (and
where it came from) and a **live list of the models usable now** — one row per model a runtime here offers:
the runtime with the most headroom that could start it, whether it can (and why not), its quota, where the
prompt names it and the effort it names, and the command that starts it. Nothing is matched against the task:
the asking ferret decides with the prompt and the list. `next` is the command `--auto` would try first.
`--json` prints the payload. `fy guide show [--json]` prints the prompt alone.

Each runtime is checked **now**, in the order a person would fix it:

| Check                               | Refusal code        |
| ----------------------------------- | ------------------- |
| An agent runtime                    | `not_agent`         |
| Its CLI is installed                | `cli_missing`       |
| Its login is within its budget      | `over_budget`       |
| A start can run its launcher        | `cli_missing`       |
| Every secret its login names is set | `not_logged_in`     |
| Its login is signed in              | `not_logged_in`     |
| Its quota is not used up            | `out_of_quota`      |
| It can launch at all                | `not_logged_in`     |
| It offers the model                 | `model_unavailable` |

What a runtime offers is its login's catalog's models, else its profile's model set's available ones; a
runtime on the harness default offers no named model and is not listed. The same model resold by another
catalog (Claude Opus 5.5 through Bedrock) is **one row**, served by whichever runtime has the most headroom.

### Quota

Quota changes hour by hour, so it is applied **at routing time**, from the fleet's own last reading of each
login (the windows the app shows as "5h 2% · wk 46%", `packages/daemon/src/lib/pack/quota.ts`), with no LLM
call and no extra request:

- Each row carries its login's **headroom**, banded by the tightest window measured: _plenty_ (half or
  more left), _some_ (a fifth to a half), _low_ (less than a fifth), _exhausted_ (refused `out_of_quota`).
  A login nothing measured is _unknown_ and is not held against a model.
- The list is **sorted**: ready first, then by band (plenty or unknown, some, low), then by the share left;
  the prompt's order, then the tier, then the label break a tie.
- Of the runtimes that could serve one model, the one with the most headroom is chosen.
- A window whose **reset time has passed** since it was measured counts as fresh, so a login that ran out is
  offered again once its window resets, without anybody reading its usage again. (Version 4's `fy fleet recommend` — a team recommender over a routing
  catalog an operator writes — is unchanged and separate.)

## `fy new`

`POST /v1/ferrets` — `operator` (`fy new` is Ferrets' verb, and the old `POST /v1/pack/new` route is gone: it answers `404`). `fy new` without `--continue` (with it, it still continues an existing
conversation). Inside a ferret's pane the asking ferret becomes the parent. On its own credential (what its
`fy` presents) the **daemon** reads the parent from the credential — a `--parent` naming another session is
`403 parent_mismatch` — so nothing the agent's shell does can change it. With an older `fy` on the admin token,
`FY_SESSION_ID` names it (the `x-ferretry-session-id` header), and the daemon applies the same rule to that session, and when the shell dropped that (a subshell, a sandbox) the CLI reads the pane's tmux
session's own copy (`tmux show-environment FY_SESSION_ID`), so the parent is recorded either way.

**Where it runs.** A sub-ferret runs in its **parent's folder** — the parent session's recorded working
folder, so it lands in the parent's project group — never where the agent's shell happens to be (often its
harness's scratch folder, `/tmp/claude-…`). Only `--cwd` moves it (made absolute against where `fy` ran; only a
caller at this machine may name one). A **named** temporary folder — an explicit `--cwd`, or a top-level start
from a person's shell — under `/tmp`, `/private/tmp`, `/var/tmp`, `/var/folders` or the daemon's `TMPDIR` is
refused `scratch_cwd` unless `--allow-scratch` says it is meant. A parent's own folder is never refused.

```text
fy new --runtime claude-auto-work --model claude-opus-5-6 --effort high --name "Fix Login Redirect" "<complete brief>"
fy new --auto --name "Fix Login Redirect" "<complete brief>"   # the decision mode picks
```

1. **Admission**: Pack mode on for the machine and the parent; the parent's limits (below).
2. **Order**: the named runtime — checked as `recommend` checks it — or, with `--auto`, the ready models the
   routing prompt **names, in the order it names them** (each at the effort written after it, unless
   `--effort` says otherwise), and none that it forbids or leaves unnamed — or, once Jev is connected, **Jev's**
   order when Jev decides.
3. **Planned, not built yet (PENDING.md) — Probe, always, in both modes.** Each candidate in turn is asked to "Reply with exactly: OK" — a real round
   trip to the model, not a check that a CLI exists — through its
   own wrapper — resolved exactly as the start resolves it, the published absolute launcher in
   `$FY_HOME/fleet/bin` and never a name looked up on `PATH`, with the same login environment — in its CLI's one-shot mode (`claude -p` with the start's own `--model` and `--effort`, `codex exec` at `low`
   effort), bounded by
   `probe.timeoutSeconds` (45 s). A probe spends a token or two, and only when a ferret asked for a start —
   never on a timer. A **pass** is kept per runtime, model and effort for `probe.cacheSeconds` (180 s) and probes
   already running are shared, so twenty sub-ferrets started at once probe once; a failure is not kept, so the
   next start asks again. A failed probe will refuse that candidate and the next will be tried; nothing is launched for
   it. The CLI's own words say which failure it was — `out_of_quota`, `not_logged_in` or `model_unavailable` —
   and anything else is `probe_failed`; the words themselves are never repeated. The start line shows the
   check: `started claude-work (probe OK 640 ms)`, `(probe OK, cached)`, `refused … (probe failed 3436 ms)`.
4. **Start**: the same session start every surface uses (callsign, launch, audit), with `parent` recorded and
   the brief as written; its standing instructions tell the sub-ferret to end with `fy signal done "<result>"`. The
   sub-ferret gets a **board task** with the session when the lead's board is on, or when the lead holds a task
   to put it under (the brief names it, or the lead's focus) or hands one over (`--task`): owned by the lead,
   assigned to the child, and the footer names it (`Your task is &F413 on the Ferretry board`). On a board that
   is off ([board.md](board.md#a-projects-board-is-on-unless-you-turn-it-off)) and with no task in hand, the child starts with none and
   `fy new` says so. The start no longer forces board access
   `none`: authority on the board is ownership and lineage. A board failure never fails the start; `fy new`
   prints what it could not do. A
   harness that exits before it is ready fails the start with its exit status **and its last output lines**
   (`the interactive harness exited (2): its last output was "…"`), so the task says why — the wrapper's
   refusal naming a missing secret, or the harness rejecting an argument the one-shot probe does not pass.

The answer is never an HTTP error for a refusal: it is `{outcome: 'refused', refusal: {code, message,
remedy}, attempts}`, every attempt listed, so a ferret falls back on the code. `fy new` exits **2** on a
refusal (a failure of the command itself is 1).

| Code                                  | Means                                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `pack_off`                            | the machine's or this ferret's switch is off                                                            |
| `limit_reached` / `depth_exceeded`    | see Limits; do the work yourself                                                                        |
| `unknown_runtime` / `not_agent`       | no such runtime / one that cannot run sessions                                                          |
| `cli_missing` / `not_logged_in`       | the CLI or its launcher is missing / the login needs signing in                                         |
| `out_of_quota` / `model_unavailable`  | quota used up / the runtime does not offer the model                                                    |
| `disabled`                            | the runtime or its login is switched off; pick another or `enable` it                                   |
| `over_budget`                         | its login spent its budget trigger here ([budgets.md](budgets.md))                                      |
| `probe_failed`                        | the "reply OK" check did not answer OK in time                                                          |
| `no_candidate`                        | no model a runtime here offers can run now                                                              |
| `scratch_cwd`                         | the named folder is temporary; leave `--cwd` out or `--allow-scratch`                                   |
| `start_failed`                        | the start was accepted but its session came back `failed`; its reason is the message (`fy status <id>`) |
| `jev_unavailable` / `jev_cap_reached` | reserved; today both fall back to the prompt's order, with a note                                       |

## Who decides

`packs.yaml` `decision`:

- **`agent`** (default) — the asking ferret picks, reading the routing prompt in its system prompt and the live
  list from `fy recommend`, and names `--runtime/--model/--effort`. `--auto` takes the routing prompt's order.
- **`jev`** — once Jev is connected, `fy new --auto` will ask Jev (TypeSafe AI's System One model, the Warden's guard) to rank the ready
  models for the task, **guided by the same routing prompt**: one cheap question per start, only when a ferret asks, within `jev.usdPerDay`
  (default $0.25 per UTC day, counted at the Warden's `guard.usdPerMillionInputTokens` (default $0.042 per million), separate from the
  Warden's own cap). Jev sees the task text (bounded), the routing prompt, and up to twelve ready models — the prompt's
  order first, then the most headroom — each with its runtime, label, tier, where the prompt names it and its
  login quota; nothing else. With one ready model Jev is not asked. When Jev cannot answer (no key, a refusal, a
  timeout, an unreadable answer) or the cap is reached, the routing prompt's order is used and the answer's `note`
  says why: a broken Jev never stops a sub-ferret starting. Switching to `jev` is a loosening, held for the
  owner's confirmation ([config-files.md](config-files.md)).

## Limits

Enforced by the daemon on **every** start that names a parent — `fy new` and a plain `fy start` inside a pane
alike — before anything is claimed or written. A warden's own spawns are the Warden's to bound.

**The lineage is the credential's.** A start on a ferret's own credential is ALWAYS that ferret's child —
`fy start` (interactive too) and `fy new` alike: a parent left out is filled in, and one naming another session
is `403 parent_mismatch`. So the limits are always charged to the ferret that asked, and a ferret cannot step
out of them by starting a top-level session, nor by giving its start the Warden's label (`403`; the limits are
skipped only for a session that descends from a real warden). The starts that could only make one — a fork,
adopting a conversation, a Warden investigation or a run with `spawn`, a learning scan, `fy learning run
--spawn` — are a person's, and a ferret may hand over only its own session
([agent-tools.md](agent-tools.md#who-a-ferret-may-be-every-route-says)). A sub-ferret never inherits its
parent's credential: it is minted its own.

The one way to a start with no lead is the owner's yes to exactly that start ([below](#a-start-with-the-owners-yes)).

| Limit                                           | `packs.yaml`                 | Default |
| ----------------------------------------------- | ---------------------------- | ------- |
| Running sub-ferrets of an interactive ferret    | `limits.interactiveChildren` | 20      |
| Running sub-ferrets of an unattended ferret     | `limits.autoChildren`        | 4       |
| Depth (a top-level ferret is 0; a sub-ferret 1) | `limits.maxDepth`            | 2       |

With depth 2 a sub-ferret may start its own and those may not. A child counts until it is completed,
failed, stalled or stopped. A plain `fy start` refused here answers `409 limit_reached` or
`409 depth_exceeded`. Raising a limit is a loosening, held for the owner.

## A start typed in a terminal

What a ferret starts is its helper, and a terminal or a job is no way round that. **Every terminal and every job Ferretry opens has a name of its
own** (`FY_TERMINAL`: the id of this Ferretry, the ferret it stands under and its own id, never a credential). `fy start` and `fy new` send it with the
start, and the daemon looks up **whose hand the terminal is in at that moment**:

- **A ferret's**, because it opened the terminal or a person handed it over: `fy` says in one line whose helper the new ferret becomes and starts it as
  that ferret's. `--top-level` starts nothing there and asks nobody: only the ferret's own credential can ask for the owner's yes, and no terminal
  holds one, so the ferret asks from its own shell. It is the same for a person who types there.
- **A person's**, because they opened it, or took it over and did not give it back: their own start, as from any shell.
- **A job** is in the hand of whoever started it ([jobs.md](jobs.md)), for as long as it is kept: nobody can take one over.
- **A command Ferretry runs for a ferret** (`fy secret use`, `fy tool run`, the command of a secure copy, a server it has checked with
  `fy mcp check`, and for the lead a round's `Built check` and a watch's check you said yes to) has such a name too, and is that ferret's.
  A round's `Built check` runs in a fresh checkout of its commit, made without the repository's hooks: what a hook would prepare there
  (an install, links), the check's command does itself.
  Typed in a terminal, `fy tool run`, `fy secret use` and `fy mcp check` hand the command that terminal's name: a start in it is of whoever holds
  the terminal. A job (`fy job run`) or a terminal (`fy terminal open`) opened from a ferret's terminal is that ferret's, as if it had opened it itself.
  Every file of the daemon that starts a program stands in `config/program-starts.tsv`, and a test is red for one that does not.
- **A terminal that is gone** is in its last known hand: the last 200 are remembered until the program starts again, and what a ferret opened is
  written down. Where nobody knows it any more, nothing starts and the answer says where to start it. That also meets a `tmux` of a person's
  own that was begun in such a terminal and outlived it.
- **Could not look** (the terminals did not answer): nothing starts, and the answer says to try again.
- **No name** (a shell outside Ferretry, a terminal on a worker computer, one opened before the update that brought this, or one of
  **another Ferretry**, when `fy` is told to steer this one from there): a person's start, as before.

The name counts for starts, for the calls about terminals and jobs ([agent-tools.md](agent-tools.md)) and for what is written to the agenda and to topics
([agenda.md](agenda.md)), which are then the ferret's own. Every other command typed there is as it was. It keeps a start from losing its lead by accident and is no wall:
the honest limit of the shared admin token stays.

## A start with the owner's yes

`fy new --top-level --why "<one sentence>" …` (`topLevel: true` on `POST /v1/ferrets`) asks for a new **interactive** ferret
with **no lead**. What a ferret starts is its helper, and nothing it is taught names this start: the help of `fy new` alone says what
`--top-level` and `--why` do. From the owner it is an ordinary start. Only an interactive ferret may ask; one that works by itself is told
to ask its lead (`403 ask_lead`). From a ferret nothing runs: the daemon answers `403 top_level_asks_owner`, holds the
start, and the command raises **one Request** for it, by the same way every refused call takes ([bypass.md](bypass.md)).

- **The Request** says who asks (and whose helper it is), the project, the folder, the login, the model and the **rights** the new
  ferret runs with: whether it asks before a risky step or does everything by itself. Under that stands the whole first message it will get.
  Who asks, the project, login, model, rights and fast mode stand first, where a phone shows them beside the buttons.
  **Start** or **Not now**, each time; there is no "always". Only a paired device says Start, never the machine's own token.
- **What starts is what stood there.** Another brief is another Request, and a ferret has one open at a time: the newest takes the place of the
  older one. When the login or the model of its runtime, or what a ferret may do by itself, was set to something else meanwhile, nothing starts
  and the ferret asks again.
- **The login.** One the ferret named (`--runtime`) stays. With `--auto` the Request names the one chosen and says "or another one with room": the
  model is held, and a press starts it on another login that serves it when the first one is full by then.
- **Nothing of it is hidden.** Every option of a start has a line on the Request, stands in its fold with the call (label, purpose, where it compacts),
  or is refused before the owner is asked: a task (the yes is the owner's, so it would change hands as their own act), a role, files, flags of the
  agent program, remote control, a temporary folder, another machine and times of its own.
- **Fast mode** costs more, so it has a line of its own when the ferret asked for it (`--fast`). Where it did not, the new ferret starts without it,
  also on a login that has it saved as on.
- **It runs as the person who pressed**, behind the same rights, passkey and folder rules as their own start; the security log names them, and the
  ferret that asked. Two presses start it once.
- **The new ferret's first message ends with who wrote it**: the words of a ferret never stand there as the owner's.
- **You read which ferret it is.** In the window "Started: <name>" stands where the button was; when the start takes too long to wait for, it says
  what was sent. The item's own page closes, and the chat says "Answered …: Start". In the chat the question folds to "Allowed". In both the
  ferret's name stands in the line below.
- **The ferret that asked** hears the callsign, or the no with the owner's words. It gets no rights over the new ferret: it can write to it with
  `fy send`, as to any other. Its lead, when it has one, gets one line when it asks.
- The Request goes when the ferret that asked has ended. **After a restart** of Ferretry it goes too, and the ferret is told to run the same command
  again at once, so the owner has nothing to remember.
- Refused before anybody is asked: a folder in the state home, the Warden's label, a pack or a parent, a past conversation to continue, files, flags of
  the agent program, `--mode auto`, no brief, one over 60,000 characters, one that holds something like a secret or signs nobody sees. A ferret held to secure
  browsing asks for a secure one.

It is always a new ferret: a helper that runs already is never made top level.

## Parent and child

- A sub-ferret records `parent` (the session document's existing field) and inherits its parent's folder.
- `fy wait <id>` blocks until it settles and **prints its result**. A ferret that finished with `signal done` answers
  `<id> is stopped`, an empty line, then the words it signalled, on stdout. `--json` prints the ferret summary with the words added
  as `result`. A ferret that ended without done, a wait that timed out, a ferret that needs a person and a lost daemon print the
  state as before and no result. A done with no message prints the state and says so in one line on stderr
  (`the ferret said done without a message, so it reported no result`).
- The words come from `GET /v1/ferrets/:ferretId/result`, read **once, at the end** of the wait, never on a poll. A daemon
  without the route, or a read that fails, costs one line on stderr (`the ferret’s result could not be read; ask it, or read its chat`); the state and
  the exit code are what they would have been, and nothing of a half-read result is printed. The route belongs to Ferrets:
  a person needs `fleet.use`, a ferret may read only its own result and its helpers’ (the `mayTouch` rule), and one that is
  not its to read answers exactly as one that is not there. The text is masked **whole** inside one redaction read before it
  is cut (a masking that fails is a 503 and no text), cut to **65,536 characters** with a last line that says how many more there were and to ask the ferret,
  never cached, and a read changes nothing: it brings no archived ferret back. A ferret revived after it said done, or
  stopped by its owner, has no result, whatever `summary.md` still holds. Pack mode's own `PacksApi.result` stays for Clean up.
- A wait keeps going through a ferret that is merely idle between turns. It ends early, **exit 3**, when an
  interactive ferret asks for a person (`fy signal help`: the question is printed on stderr and journaled as `interaction.help`;
  an autonomous ferret, and so every helper, is STOPPED by `signal help`, and the wait ends with 1);
  a question journaled before the wait began is not re-raised. The other exits: 0 finished, 1 ended without done,
  **4 its turn is over and it never said done**, 69 daemon lost, 124 `--timeout`.
- **A helper whose turn ended without done.** An idle helper is between turns, not finished, so a wait goes on. But a helper
  that forgot `fy signal done` would hold its lead until the deadline, so the wait itself tells the daemon that somebody
  waits (`POST /v1/ferrets/:ferretId/waited` with `{"forSeconds": 20}` on every poll: a lease that lives in memory and just
  runs out when the terminal is gone). The route answers chat text, so it carries the `secrets` guard like the message reads; a
  ferret may call it for itself or for a helper of its own, and a ferret that waits for one that is not its helper is refused on
  each poll and waits as it always did. Only while that lease holds, and only for a helper (it has a parent, mode `auto`, on this
  machine), does the daemon ask ONE question for each piece of new work, through `ferrets.wake` (Mailbox delivers it): "Your turn
  is over and nothing of yours is running. Finished: `fy signal done "<result>"`. Need an answer or a decision from your lead: write it
  here as your last words and end your turn without a signal, your lead gets them. Waiting for something that comes by itself:
  `fy signal waiting --on "<what>" --until <how long, like 45m>`. Otherwise go on." So a helper that needs its lead ends the lead's wait with **exit 4** and its question, stays
  alive, and goes on at the lead's `fy send`.
  **A wait that names nothing ends it too.** A helper that said `fy signal waiting` with no `--until`, no `--on` and no `--peer` (or
  with its own lead as the peer) waits for nothing that could come, while its lead waits for it. With every fact below as for a
  question, the lead's wait ends at once with **exit 4** and the helper's last words, and the helper is asked nothing. A job of its
  own, or one nobody can rule out, is what it waits for: then the wait goes on. `fy resume` of a living ferret with words refuses
  and names `fy send`: the words were lost before. It asks only when every fact reads, fresh and positively, as "nothing of its own goes on": its registry
  state has been `idle` for 5 s without a break, no declared wait or long work, no question, permission, dialog, usage limit or
  unsent draft on its screen, no message queued or being typed (Mailbox's answer), no live helper of its own at any depth (one
  that cannot be read counts as live), and nothing running in the background. **A fact that cannot be read means no question
  and the wait goes on as before.** The expensive reads (the pane, the helpers, the harness) are made last, and only when the
  cheap ones already allow a question or a word; "something runs" and "cannot tell" are kept for 30 s unless a turn ended or
  began meanwhile.
  **Is the present turn over?** Only when a turn end was REPORTED (`turn-done` of this launch) and it is later than the newest
  message typed into the ferret (the judge's own question aside; Mailbox says when it was TYPED, never when it was later
  proved), than the newest sign that a turn began (a begin the harness reported itself, exact; or the registry's `working`
  stamp, which lags the real begin by up to 2 s and counts as a later turn only when it is stamped more than 3 s after the end),
  and the registry says idle. A turn a person interrupted sends no report and is not over by itself, and neither is a helper
  after a daemon restart or in a launch without hooks.
  **One question for each piece of new work.** The stored record (`over-asked.json`) has two parts, one for each asker, and each
  writes only its own, so the Warden's claim never wipes the judge's question and the same work is never asked twice. The
  judge's own part is spent when a message that is work (not the Warden's question; a monitor's wake IS work, it comes after
  a `fy signal waiting`, which is a right answer, and the turn that follows is asked once more if it ends without done; a
  passive notice was never typed and counts for nothing) was typed after it; when Mailbox refused it and the
  ferret's present idle began after the refusal (one try for each idle, never a storm); or when the answer's end said
  something ran in the background and a later end came. Nothing else spends it: no count of turn ends, so a Stop hook that
  blocks once changes nothing, and the answer to a question never leads to a second one. A stopped ferret is never asked and
  never started by it. The Warden's claim and this one are never both for the same idle: each claims first
  (`FerretsApi.claimTurnQuestion`, written down before it is answered), the one that comes second stays quiet (the Warden's own earlier
  claim is always its to take again, so a question that did not go out is tried at the next tick, and a done check told "not
  yours this idle" writes nothing and looks again). The Warden may claim as soon as the ferret's present idle BEGAN (the registry's
  `stateAt`, which survives a restart) after the judge's question was delivered, else refused, else claimed (a question whose
  delivery nobody saw never blocks it for the whole launch); its part holds a new judge question back until an idle began after it.
  What is kept in memory of a ferret (its turn ends, its background word) is dropped at the next turn end once it is stopped or gone.
  **The stored record can fail.** One that cannot be READ asks nothing and says nothing is over (the Warden's claim answers
  `unknown`), with one log line for each ferret, not for each poll. One that is read and is no JSON or not the schema (damaged)
  is written anew as if the judge's question had just been refused: nothing is asked in this idle, one question may be in the
  next (the Warden too), so it gets well by itself and never storms; a write that fails is unreadable. **A question typed and
  not proved yet** (`unconfirmed`) is not a refusal: while it sits in the box the wake is `queued`, otherwise it is `delivered`
  at the instant it was typed, and a send that timed out in the queue was never typed and counts for nothing. Mailbox is read
  only when an end was reported and no later turn began since. The Warden may claim again once an idle began after the judge's
  question was handed over, or a turn end was reported after it (a very short answer turn moves no registry time).
  **A Claude helper started before this change** still has the old `Stop` command in its launch settings: it sends no background
  word, so nothing is ever asked of it (an unknown is never asked) until it is started again (Restart CLI). Every running Claude
  ferret then differs from a new launch in the `fixed-layer` digest of its record, and the app shows **nothing** for that:
  the fixed layer is Ferretry's own and never marks a ferret (`outdatedReasons` in `launch-basis.ts`), so there is
  no "Restart needed" mark for it.
  **Over.** The turn that answers it ending without `signal done` is **over**: the LAST turn end after the question began to
  be typed (Mailbox's receipt names that instant, not the later one at which its queue called it delivered: a quick answer can end
  between the two; an end before it is the old turn's late report and counts for nothing), with every fact above true again. The wait then ends with **exit 4**: `<name>’s turn ended without done. Its last words: …` and the two
  commands to go on (`fy send`, `fy stop`). The helper is **not stopped**. The last words are the newest text the AGENT said,
  read from its transcript through its harness (never from the screen, whose last lines are an input box and a grey
  suggestion), masked like every other read and cut to 2,000 UTF-16 units **from the start**, saying so, never inside a
  character; words that cannot be read, masked or fitted are left out and the wait names `fy transcript <id> --tail`. `fy signal
waiting` makes the wait go on; a message typed after that end takes the word away at once, and its turn's end allows one new
  question. A question Mailbox **refuses** was never put: it is not "over". If the wait's route is refused ten times in a row
  (a 4xx or 5xx) `fy wait` says so once on stderr and goes on without it.
  **Who can cause it.** Anyone who may read that ferret can, by polling `waited`, make this one question happen (the poll renews
  the lease): a person with `fleet.use`, the ferret itself and its lead. The question is the same fixed words every time, once
  for each piece of new work, only when every fact above reads clean, and nothing in the poll body but the seconds is used. The
  judge is `daemon/lib/over/judge.ts`; the rounds read the same word through `FerretsApi.waited`.
  **What it cannot see (declared limits).** No `turn-done` report means no "over": a launch without the hooks (a Codex launch in
  the daemon's first seconds, a person's own hook settings) and a daemon that restarted after the turn ended wait as before
  until the next end of a turn; if the answer's end falls into a restart, the wait goes on as it did. A turn that began by itself
  within 3 s of an end and was interrupted by a person can be asked once. What Claude reports about work inside itself
  (`background_tasks`, `session_crons`) belongs to ONE end of a turn and is kept in memory only: a report without the two lists,
  or an older one than the last sign of a new turn, is unknown and nobody is asked. What runs in the background is a fact of the
  harness (`Harness.backgroundWork`, one optional method; absent = unknown): a harness that cannot say is unknown, and for such
  a helper **the wait goes on until it is done**. Somebody merely watching the screen is no reason not to ask (Mailbox has its
  own gates before it types).
- A **daemon restart** does not end a wait that has already read its ferret: it keeps looking for up to 3 minutes from the
  first failed look (never past `--timeout`) and goes on, with its journal cursor kept, so a `fy signal help` raised around
  the restart still ends it with exit 3. Away longer than that, or back on another build, it exits **69**: the last state
  line is on stdout, and stderr says that the machine was restarted, that the wait does not know `<id>` to be finished, and
  to run `fy wait <id>` again. If the single read of the words meets the restart, the state and exit code stay and stderr says
  that `fy wait <id>` prints the result once the machine is back. A wait whose first read fails ends as before
  ([updating](updating.md#calls-made-while-the-daemon-is-down)).
- A sub-ferret that signals done is stopped by that signal. A wait settled by `--until-marker` on a ferret that is
  still running stops nothing in 5.0, and `--keep` is accepted but nothing reads it: a lead stops such a helper
  itself (`fy stop <id>`).

## Checking on your sub-ferrets

A lead does not need its children to message it progress. A sub-ferret keeps its task's **Status** current (read it with `fy task show
<id>`, then `fy task edit <id> --status-now|--status-done|--status-next`; [board.md](board.md#the-tasks-status)), puts
routine progress on its task (`fy task note`) and messages its lead only for a result, a blocker or a decision the lead must make; the lead
**looks when it wants to**:

```text
$ fy status --subtree
rhett (mvzxdjv2-58f11bc0): 3 descendants
SESSION  MODEL        STATE      TASK             PR               LAST
ada      sonnet-5-5   running    &F767 Implement  #321 CI pending  [2m] route and table done, writing tests
  bo     glm-5.3      needs-you  &F770 Review     -                [14m] which lane should review move to?
cy       gpt-6.1-sol  ended 25m  &F768 Done       #320 merged      [25m] merged; nothing left
```

- **One call.** `fy status --subtree [<id>]` asks `GET /v1/ferrets/:ferretId/subtree` once (default: the calling
  session; the owner outside a pane names an id). The daemon builds every row from what it already holds — the
  sessions registry, one read of the board's tasks, the PR cache the board keeps, and the end of each
  descendant's outbox. It never calls GitHub per row, so fifty descendants cost one request.
- **Rows.** One per live descendant, plus any that ended in the last two hours (`ended 25m`), in tree order: a
  ferret, then its own sub-ferrets indented beneath it, then the next sibling (by callsign). Lineage is the
  registry's `parent` links (the shared `subtreeDepths` walk `fy stop` also uses), never the request.
- **State.** `running`; `waiting` (parked or rate limited); `needs-you` (an open question, an agenda item or a
  flagged need — painted amber); `ended`.
- **Task and PR.** The task a session works on (`&F767`) and its lane; the task's open PR (else its newest) with CI
  as the board's PR cache last read it (`CI passing|failing|pending`, or `merged`/`closed`). `-` where there is none.
- **Last line.** The newer of the task's last note and the ferret's last message to the asking ferret, cut to one line
  of at most 100 characters (`…`; an emoji counts as one). A tie goes to the note. "The asking ferret" is the caller the
  daemon derives from its credential, not the id in the path: when lead A asks for `--subtree B`, a grandchild's result
  sent to A shows, not only what was sent to B. The owner outside a pane has no such caller, so it sees messages sent to the
  named root. (In 5.0 the message is read from that one ferret's delivery queue, once per table, newest first and at most 2,000
  messages; the note is the member's own on a task it holds. A "N messages are waiting" line is the daemon's, not the ferret's, and
  never shows here.) The outbox is read backwards in 64 KiB chunks, whole records at a time, up to 1 MiB: a long report never
  hides the message under it, and only a message older than the last megabyte falls back to the task's note.
- **Secrets never reach the line.** The whole note or message is run through the same fail-closed redactor the
  operator transcript reads use (the vault, logins and just-typed values) **before** it is cut to a line, in one batch
  per table, so a secret that straddles the 100-character cut is masked whole. If the redactor cannot run, every
  excerpt reads `[excerpt withheld]` — the raw text is never shown.
- **Bounded work.** A large tree cannot make the daemon scan without limit: at most 4 outbox files are open at once,
  at most 64 rows get an excerpt (the asked ferret's own first, and counted like any other; live rows first; at most 8 of them
  recently ended), and at most 8 MiB of outbox is
  read for the table (1 MiB per row), live rows spending it before ended ones. A read that fails keeps its whole
  share of that budget, since it may already have read it. A row past a budget is still listed — state, task and PR intact — with no
  last line, so `-` in that column on a very large table means "not read", not "silent". A failed outbox read does
  the same for its row.
- **`--json`** prints the same view (`root`, `at`, `endedWindowMs`, `rows` with `depth`, `state`, `status`, `task`, `pr`,
  `last`, `endedAt`).

The route is `fleet.use` ([grants.md](grants.md)). The lead's instruction line is: check your children with
`fy status --subtree` instead of asking them; delegate screenshot review to a sub-ferret and keep only its verdict.

## Sub-ferret limits

The owner's decision (2026-10-30): **only lead ferrets raise agenda items and move tasks; sub-ferrets report to
their lead.** A _sub-ferret_ is a session another session started (`config.parent`); a _lead_ has none. Many sub-ferrets
are weaker models, writing to the board and agenda becomes a coordination problem, and what they need is mostly
to report back. Enforced by the daemon from the caller's session identity, not by the prompt:

- **Refused** (`forbidden`, saying what to do instead): every agenda write (`add`, `edit`, `surface`, `done`, `dismiss`),
  `fy notify`, every task verb except the three below, and editing a project's lanes. The message reads
  `You are a sub-ferret, so you can't <this>. You may <what it may>. For anything else ask your lead: fy send <lead-callsign> "…"`.
  For a `move`, `focus` or commit/doc `link` on a task its lead holds the last sentence is "Your lead holds this task: claim it first: fy task claim <id>": `fy task claim` takes the task (only from an ancestor, never a sibling's or cousin's), and the holder may then do exactly those, not `drop` or re-plan it ([board.md](board.md#claiming-a-task-your-lead-holds)). A sub-ferret that leads a subtree may still `drop` and `assign` tasks in it ([board.md](board.md#authority)).
- **A refused item or notice reaches the lead for certain** (owner, 2026-12-26: background ferrets open nothing on the agenda). The daemon
  itself hands the whole words on, once, as the sub-ferret's own message (never as the owner's), and the refusal says so; the lead decides,
  or asks in its own name. It never starts a stopped lead: with one that has ended, the refusal tells the sub-ferret to say it in its own
  result. The same words tried again are the same message.
- **A ferret with no lead that works in the background** (`mode: auto`, and its recorded `birth` is `agent` or `daemon`) may put nothing
  before the owner either (`409 background`): its question stands in its own chat and result, and its first texts say that in place of
  every text about the agenda. A ferret a **person** started is never refused, also in `auto` (the New ferret page starts there), nor is a
  record that does not say who started it. What blocks a ferret (a Request, a value to type, an approval), what the program raises itself, and items
  that are open already stay as they are. The rule is one file: `packages/core/asks/daemon/lib/background-raise.ts`.
- **Allowed:** `fy send` to the lead and to a sibling (and peers it names); `fy task note`, and `fy task link --pr` / `--branch`, on a task;
  `fy task edit <id>` naming only the status (`--status-now|--status-done|--status-next|--status-file`) and How to test
  (`--how-to-test`), on the task it holds;
  reading the board and the agenda. `fy new` still makes the sub-ferret's task where it makes one at all.
- **A lead looks after its sub-ferrets' agenda.** The lead — and any ancestor — may `edit`, `surface`, `done` and
  `dismiss` items on a session it started: `fy agenda done ^A1 -s <sub-session>`. The daemon proves it by lineage
  (walking `config.parent` up from the target session, fail-closed on a cycle, a missing session or an unreadable
  registry) and attributes the change to the lead, not the sub-ferret. A sibling, an unrelated lead and a
  descendant acting on its ancestor stay refused; `add`, `progress`, `answer` and the owner's snooze/reply verbs
  are not covered, and the daemon's warden-escalation items are never the lead's to close. A sub-ferret that
  itself started a deeper session holds the same authority over that one.
- **The daemon asks through the lead's agenda.** What the daemon raises about a sub-ferret (a gate item, a Not good
  follow-up, a Warden escalation) goes on its **agenda home**, the owner's own ferret, never on the sub-ferret
  ([agenda.md](agenda.md#the-agenda-home)). Only a hands-on input (a password, code or approval the daemon asks for) stays
  on the sub-ferret.
- **Prompt:** a sub-ferret's fixed layer is the tools and settings rules plus one line (`SUB_FERRET_INSTRUCTION`):
  never raise agenda items or notify the owner, report to your lead with `fy send` and label every send (`--kind blocker|action|fyi`, [message-delivery.md](message-delivery.md#labels-and-combined-delivery)); and, while Board is on, Board's own helper line (`plugins/board/instructions/board-helper.md`): at each step it reads its task and rewrites the stale parts of its status and How to test (`fy task edit`), routine progress goes on its task (`fy task note`), and its lead is messaged only for a result, a blocker or a decision; if it has a task, link its PR to it, and the task moves itself (the daemon enters its working lane when the session starts); with none, make none. The Notify, Board and Agenda mode paragraphs are left
  out. Sizes with the default binary name: **lead 2910 characters** (4300 with Agenda mode on), **sub-ferret 2744** (it now also says a sub-ferret may `fy send <name>` a sibling, never stop or read one).
  `FY_SUB_FERRET=1` is derived from the record's `role` (a helper) at each launch; a running ferret is told that a section changed with its
  next message, like any other ([launch-settings.md](launch-settings.md#instructions-that-changed-since-the-launch)).
- **Nudges** about a sub-ferret's task (the turn-check, a reopen, a go-ahead) go to its lead.
  The Warden's liveness checks on the sub-ferret itself are unchanged.

Code: `packages/daemon/src/lib/sub-ferret/index.ts` (one directory for the board, the agenda and the lane route),
guarded in `BoardService`, `AgendaService.apply` and `board-projects.ts`.

## Clean up

The routing prompt is written by its owner — or for them. **Write it for me** has a short-lived ferret WRITE a
whole prompt from a short idea (or from nothing), and **Clean up** rewrites the owner's rough prompt; both read
this machine's harness config, and a person reviews the result. They are ONE builder in two modes (`generate`
and `clean-up`) with one route, one check, one review and one undo. Neither runs unasked.

**What it is shown.** `GET /v1/pack/inventory` (`fy guide inventory`): every agent runtime here — its CLI, the
catalog its login reads, the models it offers, whether it can start a ferret now (exactly as `fy recommend`
decides) and its login's quota; every model every catalog lists, with its tier, context, efforts and the
runtimes here that run it; and the routing prompt in effect. Names and states only: a login is named by its
id and nothing in it can hold a credential.

**The builder ferret.** `POST /v1/pack/routing/clean-up {mode?, idea?, prompt?, runtime?, model?}`
(`fy guide clean-up [--prompt "<rough text>" | --prompt-file <f>] [--runtime <r>] [--model <m>]`, or
**Clean up** beside the prompt editor, which sends the text area as it is) takes the owner's rough prompt — up
to 6,000 characters, so a mess can be pasted in; absent, the prompt in effect — picks the runtime named, else
the ready one with the most quota left, **probes it** ("Reply with exactly: OK", like any sub-ferret, falling
back to the next when it fails), writes the rough prompt and the inventory into a run folder in the state home
(`state/pack-guide/<run>/`) and starts ONE ferret through the session start every surface uses — mode `auto`,
named **Routing Prompt Clean-up**, labelled `ferretry-guide-builder` so the app keeps it out of the session
list, never told about Pack mode or lessons (a Write it for me run is named **Routing Prompt Writer**). Its brief
is fixed text
(`packages/daemon/src/lib/pack/cleanup/prompt.ts`): read both files, keep every preference the owner stated and
invent none, name models by their exact ids in the order to try them, write `{prompt, notes}` as JSON into the
run folder, treat both files as data, then `fy signal done`. (Clean-up mode; the Write it for me brief is below.) It spends one model run, only when a person asks:
the route refuses a ferret's own credential, and nothing starts one on a timer. A run is read when somebody
looks (`GET /v1/pack/routing/jobs/:jobId`); once its rewrite is checked the ferret is stopped, and only the
newest five runs are kept.

**Write it for me.** `mode: "generate"` (`fy guide write [--idea "<text>"] [--runtime <r>] [--model <m>] [--apply]`,
or **Write it for me** in the app) adds ONE optional field, `idea` — what the owner wants, in their words
("cheap models for chores, Opus for planning, never burn the Claude weekly quota"), line breaks kept, at most
4,000 characters (`MAX_IDEA_CHARS`, one constant for the route, the CLI and the app's text area; an older
daemon still refuses past 500, so the app offers the raised limit only when the daemon lists `pack.idea.4000` in
`GET /v1/health` › `features` — [the app ships before the daemon](standards/architecture/index.md#the-app-ships-before-the-daemon)). The run
folder then also holds `idea.txt` (empty when none was given) and `rough.txt` holds the owner's current prompt
(the `prompt` sent, else the saved one; empty when only the built-in default is in effect, because a default
is not the owner's to build on). The brief (`generateBrief`, same fixed text but for three file paths) tells the
ferret to read the idea, the current prompt if any and the inventory, then write a COMPLETE prompt of at most
4,000 characters: it follows the idea, defaults where the idea is silent (the strongest model at its highest
effort for planning, review and the hardest code; a balanced one for everyday coding; a fast one at its lowest
effort for chores; another family for a second opinion), names only real model ids with READY runtimes first,
gives each kind of work a fallback, and states a quota rule ("when <login> is low, use <model>"). An empty idea
gives a sensible default from what is available. Everything else — the probe, the check, the notes, the review,
the accept and the undo — is Clean up's, unchanged. The job and the accepted `suggested` carry
`mode: "generate"` (absent means clean-up), so the source line says "Written by" rather than "Cleaned up by".

**The check.** The rewrite was written by a model, so it is data (`cleanup/draft.ts`): its prompt is trimmed,
a double quote becomes a single one and a backslash is deleted; one over 4,000 characters is cut at a sentence
and a `cut` note says so (the rewrite is a proposal: it is asked to fit, and one that does not is shown with its number, never cut in silence); an empty one fails the run. The ferret's own notes are kept as `suggestion`s (at most
twelve, each cut to length). Then the daemon adds notes of its own from the rewrite's words, with the editor's
recogniser: a model-like word no catalog lists (`unknown_model`) and a listed model no runtime here runs
(`absent_model`).

**Review, never auto-apply.** The rewrite is shown as a **before/after word diff** (just the new prompt, with no diff marks, when there was
no prompt to build on — `before` is then empty) (`diffText` in
`packages/protocol/src/lib/pack-cleanup.ts`, the one diff the CLI and the app both render), then its notes.

- `fy guide clean-up` and `fy guide write` wait for the result and print it (the diff, or the plain new prompt) and
  the notes; `--apply` (`-y`) accepts it; `fy guide accept <run>` accepts it later.
- The app shows it under the editor with **Accept** and **Discard**.

An accept (`POST /v1/pack/routing/accept {prompt, suggested}`) writes the prompt and `suggested` (where it came
from) through the configuration writer every editor uses, keeping comments. The file it replaces is kept
(`state/pack-guide-replaced.json`), so **one undo** (`fy guide undo`, Undo in the editor,
`POST /v1/pack/routing/undo`) puts it back exactly — "no prompt of my own" included. A prompt never loosens
anything, so an accept is never held; it is a `fleet.configure` act, and a ferret's own credential is refused.

## The settings page

Settings › Pack mode (phone first): the switch, who decides, the limits and the probe, then ONE panel —
**Routing prompt — ferrets use this to pick which model runs each sub-task**:

- where the prompt came from (your words, an accepted clean-up or written prompt and by whom, or the default);
- **first run — the nudge.** While no prompt has been saved the panel says "Not written yet" instead of showing an
  empty box: the "Your idea (optional)" field, a big **Write it for me** button and "Or write it by hand", which
  opens the box;
- once a prompt is saved, **Write it for me** sits above the buttons with the same idea field (it builds on the
  saved prompt); disabled with the reason when no runtime can start a ferret;
- a text area in which model names are recognised as you type: a model any catalog in the fleet lists is
  highlighted (muted when no runtime here offers it), an unknown model-like word is red and underlined, and an
  autocomplete offers every model across every runtime and provider; a counter of the characters LEFT of 4,000 (a text that is too long says how many too many, and is refused with that number, never cut);
- **Clean up** (sends the text area as it is; disabled with the reason when no runtime can start a ferret; a
  running clean-up shows its name, runtime and elapsed time with a link to its session, and the page looks at
  the run every few seconds only while it is open), **Save** (writes `prompt` through the configuration-file
  routes and drops `suggested`; an empty text area removes `prompt`, so the default applies; disabled over the
  limit, with the reason) and **Undo** (while an accepted clean-up or written prompt can be undone);
- the review (the diff, or just the new prompt; the notes; Accept, Edit first and Discard), when one has arrived;
- **Available now**, read-only: the live list `fy recommend` prints.

It reads `GET /v1/pack` (`fleet.use`: the settings, the routing prompt in effect, every model the fleet knows
with the runtimes here that run each, the models usable now, the undo and Clean up's state). Clean-up ferrets
are kept out of the session list and the palette, though a link to one still opens it.

## Declared gaps

- **The probe is one-shot, the start is interactive.** The probe carries the start's model and effort, but
  not its `--session-id`, hand-off `Read(...)` rules, fast-mode overlay or remote-control arguments, so a
  harness that refuses only one of those passes the probe and fails the start — with its own words in the panel.
- **A probe leaves a one-line conversation** in the runtime's history, as any one-shot run of the CLI does.
- **A clean-up's session stays on record.** Once its rewrite is read the ferret is stopped and its run folder
  is pruned after five newer runs, but the session itself is kept like any stopped ferret, only hidden from the
  list.
- **`--auto` reads names, not meaning.** It tries the models the prompt names in the order they first appear;
  "never use claude-opus-5-6 for chores" still names Opus first. Write the prompt in the order to try, or let
  Clean up reorder it; Jev and the asking ferret read the meaning.
- **No burn rate.** Headroom is what is left now; how fast a login is spending is not measured, so two logins
  with the same share left rank alike however fast one is draining.
- **Quota is what the fleet last read.** `recommend` and `new` do not ask a provider for fresh quota; an
  environment login whose quota nobody has watched reads as not exhausted, and the probe is what catches it.
