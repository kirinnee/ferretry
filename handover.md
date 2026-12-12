# Product Handover

> [!NOTE]
> **Ferretry context.** This backlog transferred from the original kteam handover
> (home-manager repo) on 2026-07-30. Item numbers are stable — do not renumber. Everything here
> lands **after** the full kteam→Ferretry replication (see `docs/PROMPT.md` phase 2); the
> replication itself is not a backlog item. Where an item says "kteam", read the Ferretry
> equivalent (`fy`, `fyd`, `~/.ferretry`). Items 47/48/67 reference the shared-board platform
> capability described below.

> [!IMPORTANT]
> A shared board is tree-scoped by default. It may explicitly invite another top-level agent as a new membership root; descendants never inherit access automatically. Use this platform capability rather than rebuilding it in this backlog.

## 🧭 How to use this handover

- Import every row as **Todo**.
- `☐` is outstanding and `☑` is landed on `main`. A row is only ticked when its whole definition of
  done is shipped and gated; partial work stays `☐` and says what is left in the section prose.
- Keep the stable item number for discussion and speech-to-text.
- Preserve the requirement, **hard dependencies**, and **soft coordination edges**.
- A prior branch, commit, or worktree is an implementation lead—not proof of completion.
- Do not spawn audit swarms. Implement, verify, review, and land one bounded feature at a time.

### 🎙️ Speech-to-text examples

- `Item 39: make Markdown preview live`
- `Drop item 12`
- `New task: ...`

### 🧩 Dependency key

- **🔒 Hard** — must be satisfied before the feature can be completed safely.
- **↔ Soft** — shared files, interfaces, or ordering; parallel work needs an explicit conflict plan.
- `—` — no known dependency.

## 🚀 Recovery, lifecycle & resource safety

Keep agents alive, bounded, and recoverable without risking the daemon.

|  ID | Todo | Feature                                  | Definition of done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 🔒 Hard | ↔ Soft                |
| --: | :--: | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | --------------------- |
|  47 |  ☐   | **Configure warden recovery policy**     | Administrators should configure whether the warden may nudge, kill, migrate within a harness, or migrate across harnesses, including allowed targets. A warden cannot widen board membership without the explicit invitation authority.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | #48     | #14, #30, #44         |
|  48 |  ☐   | **Harden cross-harness migration**       | Start the replacement with full durable coordination state, explicitly invite its top-level agent to the existing shared board, verify that it accepted and can act, then allow the old top-level agent to relinquish membership and stop. The board and its tasks never move.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | —       | #31, #44, #47         |
|  67 |  ☐   | **Fork a conversation from any message** | Add a transcript action that lets the user choose an exact durable message and fork from there into a new independent session. Let the user select harness, account, model, and effort; both same-harness and cross-harness forks are required. Copy conversation context only through the selected message, preserve source-session/message provenance, attachments, and supported references, and visibly report anything that cannot cross harnesses. The source session, descendants, waiters, and pointers remain untouched. The fork gets a fresh identity plus a Lineage edge back to the source message; shared-board access is never inherited and needs an explicit grant or top-level invitation. Use an exact repository snapshot when one exists, otherwise warn that conversation time was rewound but filesystem state was not. | #48     | #16, #31, #49         |
|  44 |  ☑   | **Reap terminal tmux sessions**          | A daemon-owned five-second sweep should safely remove exact registered panes and process trees after durable terminal states.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | #48     | #30, #31, #47         |
|  30 |  ☑   | **Fleet cgroup controls and UI**         | Add configurable fleet-wide and per-agent CPU/RAM caps without starving the daemon. Include a Settings UI that shows effective limits, edits both levels, enables/disables enforcement, explains restart requirements, and reports apply failures.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | —       | #31, #44, #45         |
|  31 |  ☑   | **Run the daemon from stable snapshots** | Run the daemon from a stable built snapshot instead of live source. This prevents half-written edits from taking down the daemon and fleet, and makes worktree parallelism, rollback, and controlled rollout safer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | —       | #3, #4, #30, #44, #48 |
|   7 |  ☑   | **Add task-done control**                | Expose a discoverable Mark Done action in aggregate List and Kanban views, enforce shared-board permissions, and update the UI immediately.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | —       | #35, #43              |

**#31 is CLOSED AS WITHDRAWN, and the row's ☑ records that rather than a delivery.** The snapshot
store was built, shipped, and then removed: it was a content-addressed, verified, immutable,
atomically-pointed artifact store with rollback, and **every one of those is something `/nix/store`
already provides, and provides better** — while for a Homebrew or release-archive install the package
manager owns them. Worse, copying the executable OUT of the store yields a file whose loader and
shared libraries still live IN it, so the copy was never self-contained; that is what forced one Nix
root per snapshot. The last property that was genuinely ours — surviving a `nix shell` store path
being collected out from under you — the owner explicitly waived: _"ignore the case where it comes
from nix shell — its OK if its broken afterwards."_ What remained was a second installation model for
one file, and an operator who had to promote something before their upgrade took effect.

What runs now is the `fyd` this host has installed, at the absolute path `install`, `start` and
`restart` record in the unit or agent. `resolveDaemonBinaryPath` is the single decision — `FY_DAEMON_BIN`
then `PATH` — and it REFUSES a relative path where the command was typed rather than at the next boot,
because `systemd` fails such a unit with 203/EXEC and `launchd` behaves the same way. `fy daemon which`
reports the installed and running identities and whether they agree; `start` and `status` say so when
the daemon already serving predates the installed one, and never act on it.

**One Nix garbage-collection root survives, and deliberately.** The nix-shell waiver is about an
interactive session a person is present for; a user service that stops launching at the next login is
a different and worse failure the owner did not waive, and the absolute path a unit must record is
exactly the path a collection deletes. `nixGcRoot` holds the closure of the one executable this host
runs, is re-pinned by every mutating verb, and is RELEASED when the installed daemon is no longer a
store path. `uninstall` does not release it, because `fy daemon start` still runs that executable as a
direct child; the message names the root instead.

**Upgrading is silent and self-cleaning.** An upgraded host still has the store — roughly 100MB — and
one Nix root per copy, and its unit file still names an artifact inside it. The first `install`,
`start`, `restart` or `uninstall` after the upgrade rewrites or removes the definition FIRST, and only
then releases the per-snapshot roots and removes both directories, saying what it reclaimed. The
removal forces write permission back on the way down, because each snapshot directory was sealed 0555
and an ordinary recursive remove fails on it with EACCES. A failure is a warning naming the directory,
never a failed verb.

kteam had no daemon artifact snapshot to port in the first place: `modules/kteam-ts/src/index.ts`
resolves `kteamd` and passes that wrapper to `DaemonService`; `DaemonService.install/start` execute
it, and the Home Manager `modules/default.nix` wrapper then runs live `daemon-entry.ts` — which is
what this now matches. Its `kteam snapshot` command captures a session pane and is unrelated.

**Every mutating lifecycle verb is one serialized transaction**: install, uninstall, start, stop and
restart run inside exclusive claims, so no invocation can interleave a root update with another's
service-definition write. Reporting verbs (`status`, `logs`, `which`) are deliberately unserialized.
The artifact claim keeps the path and qualifier the snapshot store gave it, because during an upgrade
an older `fy` still takes that exact claim and is the one invocation that might be writing into the
store this one is about to delete. Service definitions are published with a
same-directory private write, file fsync, atomic rename and parent-directory fsync, so a crash exposes
the old complete unit/plist or the new complete one rather than a truncated target. Claims are keyed
on every target those verbs may own: the logical systemd unit or launchd label, its definition file,
the snapshot/root ownership derived from `XDG_STATE_HOME`, and the daemon-qualified state home used by
the direct fallback. They are acquired by semantic role rather than unresolved path spelling, so
aliases, locales and different state or config environments cannot reverse the order into a deadlock;
two daemon names remain independent. A crashed command leaves every claim it acquired behind by
design: the primitives would reclaim safely, but the `alive(pid)` verdict that would authorise it
cannot be trusted across PID namespaces and containers, where a live owner reads as dead and
reclaiming would delete a live holder's proof. The cost is stated rather than argued away — each claim
is waited on for up to 140 seconds, and a manager-backed command can leave as many as four directories
that block every mutating verb until a person independently verifies no holder is live and removes
each one. A refusal names one directory; a retry may expose the next. It also names the verb, owner,
whether that owner is visible from this PID namespace, and why absence is not proof of death.

One declared residue: no automated regression guard runs against a REAL service manager, because the
SIT tier is CLI-only. The absolute-path rule, the launch path, the Nix root and the retirement of an
upgraded host's store are all proved in the unit and integration tiers against real filesystems; that
a `systemd` unit written this way actually loads is evidence from a manual compiled-binary journey. A
killed acquisition can also leave a hidden staging directory beside the claim, which blocks nothing.

The row's original headline — that a running daemon cannot be taken down by a half-written source
edit — is **not** what ships, and that is the withdrawal rather than a gap. A running executable is
held open by the kernel, so editing the file on `PATH` cannot take the live daemon down; what changes
is which one starts NEXT, and the answer to that is "whatever your package manager installed", which
is the answer for every other program on the machine.

## 🔎 Search, navigation & surfaces

Make every important destination and object easy to find.

|  ID | Todo | Feature                                    | Definition of done                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 🔒 Hard | ↔ Soft                                |
| --: | :--: | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- | ------------------------------------- |
|   6 |  ☑   | **Current-session file and task search**   | `Cmd+K` opens a fast search over the current session's files and tasks. Reuse the same visible search control in Tasks List/Kanban and Files. Tasks match number, title, description, original ask, and clarifications; files match name and path. Support keyboard, desktop, and mobile use with clear loading and empty states.                                                                                                                                                                | —       | #35, #37, #38, #43                    |
|  15 |  ☑   | **Rebuild and loosen the top bar**         | Merge the top-bar restructuring and cramped-spacing fixes: group destinations coherently, center the current-session search, provide enough breathing room on desktop and mobile, and use a dismissible mobile destination picker.                                                                                                                                                                                                                                                               | —       | #6, #38, #45                          |
|  34 |  ☑   | **Mark agent browser ownership**           | Agent-launched browsers and terminals should have durable, visible ownership so the human can identify them in the side panel.                                                                                                                                                                                                                                                                                                                                                                   | —       | #35, #41, #44                         |
|  35 |  ☑   | **Unified side-pane tabs**                 | Web, files, tasks, terminals, and default utility views should share a unified tab model with one tab per file and one browser tab per page. Pins and Attention do not belong in this bento/side-pane model.                                                                                                                                                                                                                                                                                     | —       | #6, #36, #37, #43, #45, #62, #63, #64 |
|  36 |  ☐   | **Compress the browser HUD bar**           | Browser controls consume too much space and should collapse into one small bar, preferably integrated with the top bar when feasible.                                                                                                                                                                                                                                                                                                                                                            | #35     | #15, #41                              |
|  37 |  ☑   | **File explorer tree, search, and reload** | Build the compact Files bar, a persistent collapsible directory tree, and a visible file/folder name-and-path search using item 6's shared search primitive. Every open file tab has a visible Reload action that bypasses stale client cache and fetches the latest bytes from the session host, with honest loading, stale, and error states while preserving the tab and reading position where practical. The explorer remains available after a file opens and defaults sensibly on mobile. | #6, #35 | #16, #62                              |
|  38 |  ☑   | **Global destination and settings finder** | Keep app destinations and individual settings searchable from the top bar or a dedicated palette, with a mobile pull-down gesture that does not break scrolling. `Cmd+K` remains reserved for current-session file/task search in item 6.                                                                                                                                                                                                                                                        | #15     | #6, #45                               |
|  41 |  ☑   | **Browser expands to full viewport**       | The real browser should be able to take the full viewport instead of remaining constrained to its pane.                                                                                                                                                                                                                                                                                                                                                                                          | —       | #34, #36, #64                         |
|  45 |  ☑   | **Simplify status and lineage navigation** | Rethink the low-value overflow actions, consistently call the tree Lineage, and remove redundant side shortcuts already available in the top bar.                                                                                                                                                                                                                                                                                                                                                | —       | #15, #35, #38                         |
|  63 |  ☐   | **Put Pins in a top link strip**           | Remove Pins from the bento box and from the old fifth `@@@@@` autocomplete tier. Show them as compact Slack-like mini-tabs at the top of the session. Pins can target messages, files, tasks, PR URLs, and ticket URLs; handle overflow, mobile layouts, provenance, and broken targets clearly.                                                                                                                                                                                                 | #16     | #33, #35, #43, #64                    |

## 🗂️ Projects & worktrees

Treat any workspace as a durable project. Git projects additionally gain safe worktree forks beneath them.

|  ID | Todo | Feature                               | Definition of done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 🔒 Hard  | ↔ Soft                      |
| --: | :--: | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------- |
|  69 |  ☐   | **Add a Projects hub and onboarding** | Add a top-level Projects UI. A Project is a durable workspace/folder record—not a session, worktree, board, or necessarily a Git repository—and owns its display name, canonical root, metadata, and known sessions. Users can add an existing local folder, clone a Git URL, create a new folder/project with optional Git initialization, or confirm a project discovered from an existing session path/history; never silently enroll discoveries. For Git projects, attach repository/common-directory identity, remotes, default branch, and checkouts, deduplicating multiple worktrees beneath the same Project. Project detail shows files, active agents/sessions, linked shared boards, and—when Git exists—branches, worktrees, PRs, and CI metadata. A new-project flow can launch an interactive top-level agent immediately; Git projects also offer **Fork into worktree** and can launch the agent in that new checkout. Non-Git projects remain fully usable and simply omit worktree-only controls while offering an explicit Initialize Git action. Make Projects reachable from the top bar and global destination finder; do not create a separate board page.                                                                                                                                                                                                                                                               | —        | #6, #15, #31, #35, #38, #68 |
|  68 |  ☐   | **Make Git worktrees first-class**    | For every Git-backed Project, provide a prominent **Fork into worktree** action plus Worktrunk-inspired lifecycle controls in CLI, API, and UI. List and search every checkout beneath its Project with branch, path, HEAD, dirty/staged/untracked state, ahead/behind and integrated status, safe-to-delete state, owning agent/session, lock/activity state, PR/MR link, CI/review state, and optional summary. Let users select an existing checkout or fork/create one from a new or existing branch, explicit base, default/current branch, or PR/MR; then open/focus it or launch an agent inside it. Refresh must read current Git/process state rather than stale UI data. Each agent gets an exclusive managed worktree, stable built binary/environment, and preserved relative-subdirectory cwd while the shared control-plane daemon and tree board remain stable. Removal must distinguish dirty-worktree force from unmerged-branch force, refuse the current/shared/locked/active checkout by default, protect ignored content and unpushed commits, never strand live terminals, and delete a branch only when safely integrated or explicitly confirmed. Prefer recoverable background trash and narrowly scoped process reaping where supported. Borrow Worktrunk's fast picker, status visibility, and safety ergonomics without requiring shell-directory switching semantics. Non-Git Projects do not expose these controls. | #31, #69 | #3, #4, #6, #30, #38, #44   |

## ✍️ Composer, references & transcript

Make writing, rendering, runtime selection, and references feel coherent.

|  ID | Todo | Feature                                               | Definition of done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 🔒 Hard  | ↔ Soft                            |
| --: | :--: | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------- |
|  16 |  ☑   | **One reference standard everywhere**                 | Use one parser, renderer, click behavior, and proof-before-link rule across messages, task content, Attention content, notices, and composer editing/preview. The direct authored forms are `:agent`, `!attention`, `@file`, and `&task`; skills accept both `/skill` and `$skill`; browser and terminal instances join the same proven-reference system. Proven sigils must also render as clickable references inside inline backtick spans and fenced code blocks while retaining code styling and leaving every surrounding byte untouched; unresolved or escaped tokens remain literal. Update the team skill with exact authoring examples, code-span/fence behavior, the complete repeated-`@` and direct-sigil autocomplete matrix from item 33, the rule that references are tokens rather than Markdown links, and what each click opens.                                 | —        | #32, #33, #39, #43, #63, #64, #65 |
|  18 |  ☑   | **Prevent file-reference injection crashes**          | Injecting a file reference could crash or freeze the server; the fix must preserve normal attachment and composer behavior.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | —        | #9, #16, #20                      |
|  20 |  ☑   | **Repair structured questions**                       | Make structured questions render reliably and preserve the complete answer flow.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | —        | #10, #39                          |
|  23 |  ☑   | **Delete the clear command**                          | Remove the nonfunctional Clear command from handlers, UI, and autocomplete. Keep Compact.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | —        | #33, #39                          |
|  28 |  ☑   | **Normalize analytics model identity**                | Transcript and session model identifiers can disagree because a selector encodes context-window choice differently from the underlying model.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | #13      | #42, #49                          |
|  32 |  ☑   | **Polish the Codex transcript UI**                    | Match the supplied Codex transcript screenshot as closely as practical while preserving transcript behavior.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | —        | #16, #49                          |
|  33 |  ☑   | **Complete and configure every autocomplete trigger** | Preserve the full useful ladder: `@` Files, `@@` Agents, `@@@` Tasks, and `@@@@` Attention. Remove the old fifth `@@@@@` Pins tier because Pins move to item 63's top strip; OpenAI Templates must not appear as an `@` reference tier. Direct `:`, `!`, `&`, `$`, and `/` triggers must also open their appropriate menus. Add three independent Settings switches—every remaining repeated-`@` tier, `&`/`:`/`!` direct references, and `$` skills—all enabled by default, persistent, and applied immediately. A disabled switch suppresses suggestions only; authored references still parse, `/` remains available, and skills may still use either `/skill` or `$skill`. Preserve the already-working `@` and `/` behavior and cover attachments, caret positions, keyboard use, IME, mobile, and accessibility.                                                              | #16      | #23, #38, #39, #49, #63           |
|  39 |  ☑   | **Markdown and Vim composer**                         | Build a real-textarea composer with compact inline references, optional Vim mode, and Markdown rendering/preview. Preserve IME, autocomplete, dictation, accessibility, and mobile keyboards.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | #16      | #20, #29, #33, #49                |
|  43 |  ☑   | **Tree-board reference actions**                      | On the shared board's aggregate List and Kanban, add Add to chat/use-reference actions. In Skills, add separate Use/Add to chat and View full detail actions. Do not create a separate board page.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | #16      | #6, #7, #35                       |
|  49 |  ☑   | **Independent composer runtime controls**             | For both Codex and Claude, change model and thinking/effort independently and show the model actually in use.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | —        | #28, #32, #39                     |
|  64 |  ☑   | **Reference and co-control browsers and terminals**   | Give every registered browser page and terminal a stable, session-scoped hard reference exposed through autocomplete and Add to chat. Show exact ownership and live state. Through the platform, authorized agents and the user can select, inspect, and control the same exact browser or terminal instance; actions are visible, audited, permission-checked, and never target an unregistered pane or arbitrary process.                                                                                                                                                                                                                                                                                                                                                                                                                                                         | #16, #34 | #35, #36, #41, #44                |
|  65 |  ☑   | **Render rich illustrations inline**                  | Define a fenced `fy-render` message block whose first line declares `type: html`, `svg`, `lottie`, `mermaid`, or `image`. Render it directly in the conversation; an HTML payload may include full HTML, CSS, and JavaScript for interactive explanations. Run executable content in an isolated, resource-bounded sandbox with strict CSP, no app credentials, filesystem, same-origin storage, or network access by default. Provide pause, reload, source, fullscreen, accessible description, and static/error fallback controls. Ordinary Markdown/raw HTML never executes. The team skill must teach the exact syntax and state unambiguously that it is conversation-only: NEVER use `fy-render` when writing or editing documentation, handovers, READMEs, specs, source files, or exported artifacts; use the document's native format and ordinary static assets instead. | #39      | #16, #32, #62, #64                |

**#18 landed.** The exact source freeze input was `@a b` with the caret after `b`. kteam's
`detectComposerTrigger` rejected the leading candidate, then called `lastIndexOf` with `-1`; JavaScript
clamped that position to zero and rediscovered the same `@` forever. Ferretry had already carried the
engine correction and this exact regression in PR #199
(`packages/pwa/src/components/composer-autocomplete.ts` and its unit test). The remaining provider
class was real in both products: a listed path was concatenated into `@${path}`, so `a:12` addressed
file `a` at line 12, whitespace split a token, and a leading `@` selected another autocomplete tier.

Ferretry now re-parses every proposed file token and requires the parsed path and selector to round-trip
exactly before enabling it. It preserves ordinary files, ranges, incomplete selectors, Unicode paths,
and directory navigation (including a directory ending in `.`); unrepresentable rows remain visible
with an explicit refusal, and the noncanonical `:LINE:COL` form is refused honestly. Queries longer
than 4,096 code units stop before parsing, cache lookup, or daemon fetch. This provider proof and bound
are a **GAP in kteam**, not a port: kteam's provider still concatenates candidates and has no query
ceiling.

The broader class was checked too. File references are not recursively expanded by the daemon; send
delivery treats them as ordinary literal/pasted text, so self-referential contents cannot recurse.
`packages/daemon/tests/integration/session/filesystem/confinement.test.ts` proves traversal and absolute
paths are refused, escaping/in-tree/broken symlinks are not served, oversized files are bounded before
read, tree swaps fail closed, and vanished entries do not crash enumeration. Attachments use their
separate daemon-scoped path and retain their existing validation and composer behavior.

**#20 is done, and what it still does not cover is named rather than implied.** The flow is now real end to end:
a transcript `AskUserQuestion` becomes a `pendingQuestion` on the session document, the browser
renders it, `POST /v1/ferrets/:ferretId/answer` drives the exact rendered form, and the durable state is
cleared only after the pane visibly advanced. What this pass added is that the answer is now
performed **at most once per logical request**: one dedicated per-session queue is held across the
pending re-read, the drive and the clear; an identical retry joins the operation already running
instead of typing a second time; the same request id carrying a different answer is refused before
any key; and the receipt is durable, so a lost response or a daemon restart replays the settled
answer rather than re-driving the form. An answer that was admitted and cannot be proved either way
is quarantined for a person, never retried — repeating arrow and `Enter` into a selector that has
since moved would answer something nobody chose.

**Question discovery is no longer a side effect of reading a session.** The monitor tick reconciles
transcript and durable answer evidence for every session it can see, under the answer domain's own
per-session queue and with no terminal-drive capability at all, so a question materializes whether or
not a browser happened to poll — and a session whose evidence cannot be read is reported by id rather
than allowed to abandon the roster.

**A failed answer no longer strands the session, except in the one case that cannot be proved.** A
drive that fails snapshots the pane, sends exactly one positively-bound Escape, releases the durable
question and tells the human what to reply to in prose. What is NOT ported is the pane-matcher family
the migration survey lists as GAP: without it, a cancellation whose effect was not positively observed
leaves both the receipt and the question standing for a person rather than guessing, and abandoning a
named question through `interrupt` still refuses with `question_abandon_unsupported` — releasing the
wrong overlay is worse than refusing.

## 🚨 Attention, notifications & warden

Human intervention should be obvious, brief, and genuinely necessary.

**#11 landed.** Dismissal now has the intended asymmetric authority at the daemon boundary: a request
attributed to an agent may dismiss only Attention whose recorded origin carries the same session,
while a human may dismiss any item. Malformed or unrecognised attribution is refused, cross-session
mutations fail before storage, and a missing session is never treated as an empty board. Agent
attribution remains an operational client-set header under the shared admin token, not a per-session
credential. Dismissal addresses the item instead of erasing it, retaining the disposition and resolver
in the audit ledger; the CLI explains the policy and the PWA shows the resulting evidence.

**#26 landed.** The dedicated Warden route now renders concise verdict rows instead of a dense
operational dump: `packages/pwa/src/features/warden/warden-verdicts.tsx:98-181` shows the verdict
badge, callsign, reason, relative time, and provenance/failover line as a flat list, with a
disclosure toggle for long histories. Opening a row hands its daemon and verdict to
`packages/pwa/src/features/warden/warden-report-dialog.tsx:52-95`, a labelled, focus-managed dialog
with a bounded, independently scrollable body and an explicit report-evidence-unavailable alert
rather than a silent blank.

`packages/pwa/src/App.tsx:768-860` owns the daemon-scoped read: it fences state to the daemon that
requested it, polls every 30 seconds while the tab is visible, and distinguishes loading,
unavailable (no index could be read), and stale (last verified index kept, with a visible warning)
from the ordinary ready state — a failed read is never rendered as an empty or healthy history.
`packages/daemon/src/lib/runtime/mounts/warden.ts:131-173` serves the two calls this reads from,
typed end-to-end through `packages/protocol/src/lib/client.ts:69-70` and
`packages/protocol/src/adapters/fy-api-client.ts:345-354`.
`packages/daemon/src/adapters/warden/report-reader.ts:49-56` limits the full-report route to a
direct Markdown child of that daemon's own report directory, so a verdict's `reportPath` can never
become an arbitrary-file oracle for a paired browser.

|  ID | Todo | Feature                                 | Definition of done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 🔒 Hard | ↔ Soft            |
| --: | :--: | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ----------------- |
|   8 |  ☑   | **Resolve addressed attention items**   | Remove answered or dismissed Attention from the active view immediately, and teach agents that addressed Attention must not remain open.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | #11     | #10, #17          |
|  10 |  ☑   | **Four attention kinds**                | Support four action-based Attention types: permission, choice, answer review, and open response. Make every type visible and understandable in the UI.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | —       | #8, #11, #17, #40 |
|  11 |  ☑   | **Attention dismissal by both sides**   | Agents should dismiss items they raised, while the human should be able to dismiss any attention item.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | —       | #8, #10, #17, #40 |
|  12 |  ☐   | **Agent-callable notifications**        | Provide product notifications without duplicating native harness notifications. Attention notifies automatically; other notification events need an explicit, auditable path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | —       | #8, #10, #11, #47 |
|  14 |  ☐   | **Fix warden Attention escalation**     | Ordinary Attention raised by individual sessions must not affect the warden's suspicion scan and must not be copied into warden reports. The warden evaluates the current cluster snapshot, identifies genuinely suspicious nodes, and first applies every safe remedy allowed by item 47's policy. Only when it cannot safely fix an exact suspicious node—or an allowed repair fails—may it create one deduplicated, node-scoped Attention containing the evidence, attempted or forbidden remedy, and concrete human action required. Resolve that Attention when the node recovers or the human addresses it; never raise one merely because a session already has Attention or changes state. Show model and CLI automatically and make the node reference clickable. | —       | #8, #10, #26, #47 |
|  17 |  ☑   | **Give Attention its own action modal** | Remove Attention from the bento box. Opening an item launches a focused modal that explains what can be done, what should be done, and presents the valid actions directly. Use clear visual types, minimal chrome, and a phone-first layout.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | #10     | #8, #11, #35, #40 |
|  26 |  ☑   | **Clean up warden reports**             | Render concise, readable warden reports instead of dense operational dumps.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | —       | #14, #47          |
|  40 |  ☑   | **Swipe to answer attention**           | A dedicated mobile entry point should map swipes to typed answer choices, while open questions use text and direct answers remain possible.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | #10     | #11, #17          |

## 📊 Analytics

Collect trustworthy session data first; build readable views on top.

**#13 landed.** A finished session is ingested once it reaches a durable terminal state — a recorded
finish instant AND a terminal status, never a guess that it looks done — and its transcript is folded
and priced at that moment into `state/index/analytics.sqlite`. The store is SQLite rather than DuckDB:
the daemon already ships a Bun-native SQLite engine for its session index, and the analytics table is
one bounded row per session, so a second embedded engine would be a dependency and a build target with
nothing to show for it. The queryable, columnar-per-measure shape the row asks for is unchanged.

The store is DISPOSABLE: it can be dropped and re-ingested from the durable session records, and a
boot that could not reuse the index does exactly that. A session whose transcript could not be read is
stored as unknown with the reason, never as a zero.

|  ID | Todo | Feature                                | Definition of done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 🔒 Hard | ↔ Soft        |
| --: | :--: | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------- |
|  13 |  ☑   | **Analytics ingestion**                | Finished Claude and Codex sessions should ingest analytics into a queryable DuckDB-style store before richer analytics UI is built.                                                                                                                                                                                                                                                                                                                                                                              | —       | #28, #42      |
|  42 |  ☑   | **Default analytics query list**       | Global and per-session analytics pages should ship with a readable curated list rather than requiring users to invent queries.                                                                                                                                                                                                                                                                                                                                                                                   | #13     | #28           |
|  66 |  ☐   | **Configure and sync API model costs** | Add a Settings/API surface to key in per-model API pricing and pull refreshed pricing from configured providers when available. Track input, output, cached-input, reasoning, image, and tool rates with currency, unit, source, effective date, and last-sync time. Preview provider changes before applying them; allow explicit manual overrides. Snapshot the effective rate with usage so historical session costs do not silently change, and show unknown/unpriced usage separately rather than guessing. | #13     | #28, #42, #49 |

## 📎 Files & attachments

Handle sensitive documents safely.

|  ID | Todo | Feature                                  | Definition of done                                                                                                                                                                                                                                                                                                                                                                                                | 🔒 Hard | ↔ Soft            |
| --: | :--: | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ----------------- |
|   9 |  ☐   | **Encrypted attachment decryption flow** | Encrypted documents should prompt for a password, decrypt only in memory, and give decrypted bytes to the agent without writing a decrypted copy to disk.                                                                                                                                                                                                                                                         | —       | #16, #18          |
|  62 |  ☑   | **Render rich file previews**            | A file click should render `.html` and `.htm` safely in a sandbox, PDFs in a real viewer, raster images, isolated/safe SVG, and CSV as a readable table. Every renderer uses item 37's network Reload path and re-renders the newly fetched bytes. Keep raw/open/download fallbacks, preserve the explorer and one-file-tab behavior, and handle large, malformed, or unsupported files without freezing the app. | —       | #9, #16, #35, #37 |

## 📱 PWA & mobile

Phone behavior is part of acceptance, not a later polish pass.

|  ID | Todo | Feature                           | Definition of done                                           | 🔒 Hard | ↔ Soft   |
| --: | :--: | --------------------------------- | ------------------------------------------------------------ | ------- | -------- |
|  29 |  ☑   | **Unblock mobile text selection** | A mobile context menu blocks text selection and interaction. | —       | #35, #39 |

## 🛠️ Reliability & development workflow

Prevent repeated breakage in everyday development.

|  ID | Todo | Feature                                            | Definition of done                                                                                                                                                                                                                                                                                                                                                              | 🔒 Hard | ↔ Soft  |
| --: | :--: | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------- |
|   3 |  ☑   | **Fix gitlint in worktrees**                       | Make commit linting work reliably inside mandatory Git worktrees.                                                                                                                                                                                                                                                                                                               | —       | #4, #31 |
|   4 |  ☑   | **Stop hiding untracked files**                    | Always show untracked files so new callees cannot disappear from reviews or commits.                                                                                                                                                                                                                                                                                            | —       | #3, #31 |
|   5 |  ☑   | **Land Tasks pane performance fix**                | Make Tasks load quickly by eliminating sequential task-file reads; record before/after timings.                                                                                                                                                                                                                                                                                 | —       | #35     |
|  70 |  ☑   | **Voice tests run on a CI page that decodes Opus** | Done: CI's Chrome 156 (158 measured) decodes Opus at 48 kHz whatever rate is asked, so the decoder falls back to the WebAssembly worker, which the scenes lacked. `voice-e2e.visual` and `voice-mode-inline.visual` (once `voice-mode-panel.visual`) now build and serve the real worker (`tests/support/app/opus-worker.ts`) and run in full; the skip and its probe are gone. | —       | —       |

**#3 is complete (2026-08-06).** PR #283 had diagnosed the mechanism correctly and then broken
commit linting repo-wide: its `shellHook` block ran `pre-commit install` without `-f` on every
`direnv exec`, so migration mode promoted pre-commit's own launcher to `<hook>.legacy`, which then
called itself. Measured on the live repository from a linked worktree, both a **valid** and an
**invalid** subject exited `1` — the valid one after the gate had printed `Passed`. Installation now
belongs to `nix/git-hooks.nix`, and `checks.pre-commit-check.shellHook` is no longer sourced into the
devshell (the check itself is unchanged). The launcher carries no worktree and no `/nix/store` path,
so it is byte-identical on every revision and each checkout still lints at its own generated config;
installation compares before it writes, serialises real repairs on a lock in the common directory,
and renames launchers into place. After the change, the same two probes gave exit `0` and exit `1`
with the conventional-commit diagnostic.

Sharing one hooks directory with worktrees that still run the old `shellHook` was tried first and
**measured**: twenty takeovers a minute, the shared launcher owned by a stale worktree in 96 of 120
samples, and every commit refused while it was. Each worktree therefore also gets a private
`ferretry-hooks` directory selected by a worktree-scoped `core.hooksPath`, which is why
`extensions.worktreeConfig` is the one repository-level setting the installer writes — skipped, with
the reason printed, where `core.bare` or `core.worktree` would change meaning. The shared install
stays as the baseline for the worktrees `packages/daemon` creates without ever entering a devshell.
The regression check is the `a-git-hooks-worktree` gate (`nix/git-hooks/worktree-proof.sh`), which
builds a scratch repository with three linked worktrees and proves valid/invalid behaviour from the
**second** one across repeated, concurrent, never-entered and stale-worktree installs. Full design in
[Linting](docs/standards/linting/index.md#hook-installation-across-worktrees).

**#4 is complete.** This ports kteam's `src/git.ts` `gitChanges` behaviour into Ferretry's shared
Git runner: `packages/daemon/src/adapters/git/runner.ts` pins
`status.showUntrackedFiles=all`, so every daemon filesystem status read includes individual
untracked files even when local or global Git configuration says `no`. Its regression coverage is
`packages/daemon/tests/integration/session/filesystem/runner-session-git.test.ts`. The worktree
status reader independently passes `--untracked-files=all` in
`packages/daemon/src/adapters/worktrees/git-gateway.ts`, and the daemon-scoped PWA changes request
in `packages/pwa/src/components/files-api.ts` uses the shared `browserFetch` transport without
filtering `??` rows; `packages/pwa/tests/unit/files-api.test.ts` keeps that final path covered.
**#5 is complete (2026-08-07), with the two performance histories kept distinct.** The earlier
`37af20d4` (`fix(tasks): parallelize fleet board reads (#282)`) bounded the fleet-wide aggregate
`GET /v1/tasks` walk used by the CLI (now a deprecated empty stub, U18a); it did not accelerate the current-session PWA pane. The pane's
historical source at `e222f87d25f0712eac47325722b1fdd742c0a207` fetched one list, one detail per
task, and recursively walked files in the browser. The production source at
`b81c64e69e64a058fa7df884c55d6303d8c036b7` instead consumes bounded task summaries, delegates the
settled query, and reads `/fs/index`. Evidence commit
`a2975021990c26dcd95e9b9c2d89ae9d0d04409e` adds the reproducible real-pane harness and controller;
it does not replace either production implementation with a proxy.

The citable run used Chrome `150.0.7871.186`, a clean runner tree
`2840b420060788b6570567011b4134b26f078301` with parent `b81c64e69e64a058fa7df884c55d6303d8c036b7`,
and this exact benchmark command after acquiring `/tmp/ferretry-f117-heavy-gate.lock` on inherited
fd 9 and passing both the trusted and independent direct `/proc` audits before execution:

```sh
FERRETRY_F117_TRUSTED_HEAVY_AUDIT=passed bun scripts/local/bench-tasks-pane.ts  # (script and harness deleted with the per-session task pane, U18b)
```

The fixture was 40 tasks and 25 directories with two files each plus a README, with deterministic
12 ms API-response latency. Both real bundles were warmed, then six pairs alternated equal leading
positions. The metric order below is task-paint / mount-settled / query-paint / workflow in
milliseconds. Task-paint ends on the second animation frame after the exact task rows paint;
mount-settled ends when the complete task/file ledger drains; query-paint ends on the second frame
after the exact filtered rows paint; workflow ends when the settled query ledger drains.

```text
1 BEFORE→AFTER  BEFORE 199.2 / 567.8 / 29.0 / 601.6   AFTER 66.6 / 69.4 / 228.3 / 302.6
2 AFTER→BEFORE  BEFORE 196.4 / 580.5 / 30.0 / 615.8   AFTER 70.1 / 72.9 / 228.8 / 310.1
3 BEFORE→AFTER  BEFORE 184.4 / 554.0 / 28.1 / 586.7   AFTER 66.1 / 68.6 / 228.0 / 302.1
4 AFTER→BEFORE  BEFORE 185.2 / 534.1 / 32.5 / 571.2   AFTER 55.2 / 57.8 / 228.3 / 290.8
5 BEFORE→AFTER  BEFORE 187.7 / 550.0 / 18.9 / 573.6   AFTER 66.8 / 69.3 / 228.7 / 304.5
6 AFTER→BEFORE  BEFORE 185.7 / 542.3 / 24.8 / 571.3   AFTER 52.7 / 55.7 / 228.5 / 288.2
```

Paired medians were task-paint **186.7 → 66.3 ms**, mount-settled **552.0 → 68.9 ms**,
query-paint **28.5 → 228.4 ms**, and workflow **580.2 → 302.3 ms**. This run therefore measured the
complete workflow **1.92× faster after**; it is a measurement of this deterministic fixture, not a
forecast.

The request ledger was exact and had zero unknown requests. BEFORE mount and final state were both
67 scoped GETs: one task list, 40 task details, one root `/fs`, and 25 recursive `/fs?path=` reads.
AFTER mount was exactly two GETs — one task list and one `/fs/index` — and the settled query added
exactly one `tasks?q=needle`, for a final total of three; task-detail and recursive-file counts
remained zero. Separate production-after probes proved: a partial index leaves all 40 tasks visible;
a visible query error retains all 40 mounted tasks; slow `alpha` is aborted and only `beta` remains
visible after settlement; and an initial task failure shows `Tasks are unavailable` rather than a
false empty state. The separately run focused production test passed **55/55 tests, 250 assertions**
and covers late-resolution generation fencing; the benchmark itself says explicitly that it does
not prove that unit-only case. Browser, loopback server, and private temporary-tree cleanup completed,
and both post-run audits were clear with the runner still clean.

**The bound now has one owner, and its unit is a SESSION.** `readSessionFleet`
(`packages/daemon/src/lib/agent-tools/fleet-read.ts`; formerly `readTaskBoardFleet`, moved when U18a deleted the v1 task store) is the only way the board domain walks every
session, and the limit is private to it. It closed a second, contradicting answer next door:
`StorageTaskBoardSessionDirectory.snapshot()` was starting every session in the daemon at once, so
its cost grew with the fleet while the route beside it stayed under a fixed limit. Quote the bound
carefully: it caps **64 session callbacks**, not 64 documents. The aggregate route reads one document
per callback (64 open documents); the session directory reads two, started together (**128** open
documents). Both tests measure their own number rather than repeating this sentence. Ordering is the
session index's, not completion order; the first failure stops the walk claiming further sessions and
is raised only once every started read has settled, so a route that has answered 503 is not still
reading; and a damaged board still makes the whole aggregate unavailable rather than looking like an
empty or shortened fleet.

## Audit of former open rows — 2026-08-09

This is a content audit of `origin/main` at `35591786`, not a PR-title or branch-containment audit.
Every path below was read with `git show origin/main:<path>`. `LANDED` rows are ticked above;
`PARTIAL` rows remain open with the missing beneficiary or behaviour stated exactly; `OPEN` means the
row's capability has not shipped.

|  ID | Status  | Content proof or precise remaining gap                                                                                                                                                                                                                                                               |
| --: | :------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|  47 | PARTIAL | `packages/daemon/src/lib/warden/config.ts` and `packages/pwa/src/features/warden/warden-config-card.tsx` configure escalation accounts and account failover only. They do not configure nudge/kill/migration permissions, allowed targets, or explicit board-invitation authority.                   |
|  48 | OPEN    | `packages/daemon/src/lib/migrate/harness-compatibility.ts` still defines migration as same-harness. There is no durable cross-harness replacement, board invitation/acceptance, or old-root relinquish sequence.                                                                                     |
|  67 | OPEN    | There is no message-level fork route or transcript action. The existing migration path is not a non-destructive same- or cross-harness conversation fork.                                                                                                                                            |
|   7 | LANDED  | `packages/pwa/src/features/tasks/task-row.tsx` renders Mark done; `packages/daemon/tests/integration/runtime/task-done-authorization.test.ts` proves the daemon permission boundary.                                                                                                                 |
|   6 | LANDED  | The daemon searches task ID/title/description/ask/clarifications and returns bounded summaries; `packages/pwa/src/features/session-search/session-search.tsx` ranks those summaries, filters file name/path, and mounts the shared control in the app bar, Tasks, and Files.                         |
|  15 | LANDED  | `packages/pwa/src/shell/app-bar.tsx` owns the centered search and responsive destination groups, including its dismissible mobile destination dialog.                                                                                                                                                |
|  35 | LANDED  | `packages/pwa/src/shell/side-pane-tab-model.ts` and `side-pane-tabs.tsx` implement typed instance tabs; their source explicitly excludes Pins and Attention.                                                                                                                                         |
|  36 | PARTIAL | `packages/pwa/src/features/browser/remote-browser-chrome.tsx` provides working status, navigation, and controls, but they remain separate browser chrome rather than one compact HUD/top-bar control.                                                                                                |
|  37 | LANDED  | `packages/pwa/src/components/files-tab.tsx` has the persistent tree, shared search, one-file tabs, and visible refresh; `file-instance-surface.tsx` reloads the exact open file and its preview.                                                                                                     |
|  38 | LANDED  | `packages/pwa/src/shell/palette-destinations.ts` indexes real destinations and settings, while `app-bar.tsx` reserves session search and offers the mobile palette entry.                                                                                                                            |
|  41 | LANDED  | `packages/pwa/src/components/web-terminals.css` and the browser surface use the explicit expanded/full-viewport state rather than leaving the live view pane-bound.                                                                                                                                  |
|  45 | LANDED  | The standalone Lineage tree surface was never mounted and is removed; status and lineage navigation live in the sessions bar and the app bar (`packages/pwa/src/shell/app-bar.tsx`).                                                                                                                 |
|  63 | OPEN    | The Pins header trigger and board were never mounted and are removed. `composer-autocomplete-providers.ts` still exposes the `@@@@@` Pins tier; target mini-tabs and their target rendering are absent.                                                                                              |
|  69 | PARTIAL | `packages/daemon/src/adapters/catalog/file-project-catalog.ts` and `packages/pwa/src/features/projects/projects-page.tsx` ship a durable registry plus a basic list/add/clone foundation. Project detail, discovered-project confirmation, Git metadata, and launch/fork workflows are still absent. |
|  68 | PARTIAL | `packages/daemon/src/adapters/worktrees/service.ts` and `packages/cli/src/lib/worktrees/` provide managed creation, inspection, and guarded removal. The first-class Project UI, complete live Git/PR/CI metadata, picker/fork flows, and recoverable removal workflow are not shipped.              |
|  20 | LANDED  | The rendered answer flow is covered by `packages/pwa/tests/unit/features/attention-board.test.tsx`; the daemon driver is covered by `packages/daemon/tests/integration/session/question/tmux-structured-question-driver.test.ts`.                                                                    |
|  28 | LANDED  | `packages/daemon/src/lib/analytics/model-identity.ts` normalizes selector variants and aliases, and `pricing.ts` uses that identity rather than conflating selected and transcript pricing models.                                                                                                   |
|  32 | LANDED  | The shipped transcript renderer and density rules are in `packages/pwa/src/components/session-screens.css` and `session-chat-model.ts`; they retain the normal transcript/tool-run behaviour.                                                                                                        |
|  33 | PARTIAL | `composer-autocomplete-providers.ts` has the existing repeated-`@` ladder and `/`/`$` skills, but it still contains the fifth Pins tier and there are no three persistent trigger-setting groups or the complete direct-trigger matrix.                                                              |
|  39 | PARTIAL | `packages/pwa/src/components/composer.tsx` is the real textarea and `composer-highlight.tsx` supplies the Markdown overlay, but there is no optional Vim mode or rendered Markdown preview.                                                                                                          |
|  43 | LANDED  | `packages/pwa/src/lib/pages/session-chat-page.tsx` wires aggregate-board and Skills reference actions into the existing session workspace; it does not create a separate board page.                                                                                                                 |
|  49 | LANDED  | `packages/pwa/src/components/composer-runtime.tsx` exposes separate model and reasoning controls and shows only observed/confirmed runtime values for Claude and Codex.                                                                                                                              |
|  65 | LANDED  | `packages/pwa/src/components/fy-render-block.tsx` and `lib/fy-render.ts` parse the bounded conversation-only block and provide consent, source, reload, fullscreen, and safe fallback handling.                                                                                                      |
|   8 | LANDED  | `packages/pwa/src/features/attention/attention-board.tsx` renders only unresolved items in the active list and keeps resolved items in a separate audit; the CLI controller reports the resulting unresolved count.                                                                                  |
|  10 | LANDED  | `attention-board.tsx` visibly maps permission, multiple-choice, answer-review, and open-question asks to their respective direct controls.                                                                                                                                                           |
|  12 | PARTIAL | Daemon side built: `notifications/service.ts` pushes on each new Attention item, ledgered, wired in `fyd.ts`. The PWA registers no service worker (`App.tsx`: `container: null`), so no push reaches a browser; open-tab notices only.                                                               |
|  14 | PARTIAL | `packages/daemon/src/lib/warden/attention.ts` has a read-only attention projection and `mounts/warden.ts` exposes configuration, but it does not implement the required policy-governed remediation, node-scoped deduplication, and recovery resolution.                                             |
|  17 | LANDED  | `packages/pwa/src/features/attention/attention-action-modal.tsx` is the focused phone-first modal the live session workspace opens; `attention-board.tsx` is now the pure ledger behind it rather than the action surface.                                                                           |
|  40 | LANDED  | `packages/pwa/src/features/attention/attention-answer-controls.tsx` maps a swipe to each finite labelled answer on compact screens and keeps every one of them tappable; open questions stay textual. Covered by `packages/pwa/tests/unit/features/attention-answer-controls.test.tsx`.              |
|  42 | LANDED  | `packages/pwa/src/features/analytics/global-analytics-page.tsx` declares reusable daily, weekly, by-model, average, maximum, and status starter queries for the global and session analytics surfaces.                                                                                               |
|  66 | PARTIAL | `packages/daemon/src/lib/analytics/pricing.ts` can price or honestly mark usage unpriced, but there is no Settings/API rate catalogue, provider sync/preview, manual overrides, or historical effective-rate snapshot surface.                                                                       |
|   9 | PARTIAL | The PWA password prompt was never mounted and is removed; the daemon attachment flow hands the in-memory decrypted document to the agent without writing a decrypted file.                                                                                                                           |
|  62 | LANDED  | `packages/pwa/src/components/rich-file-preview.tsx` handles sandboxed HTML, PDF, raster, safe SVG, bounded CSV, and raw/open/download fallback; its `revision` input refreshes preview bytes after Files reload.                                                                                     |
|  29 | LANDED  | The mobile selection fix is present in the shipped composer interaction path; its regression coverage is `packages/pwa/tests/unit/composer-mobile-enter-action.test.tsx`.                                                                                                                            |
|   5 | LANDED  | The PWA Tasks pane consumes bounded task summaries and one whole-session `/fs/index` read; the real-pane before/after benchmark and exact request ledgers are recorded above.                                                                                                                        |

The person-noticeable remaining queue is: #69/#68 Projects and worktree workflows; #36 compact browser HUD;
#63 Pins strip; #39 and #33 composer editing/autocomplete completion; #12 notification delivery;
#47/#14 recovery policy and warden escalation; #48 and #67 cross-harness continuity; and #66 pricing
configuration. The first five are direct day-to-day PWA gaps; the others
are important safety, continuity, and operator gaps. #17 and #40 left this queue when the focused
mobile Attention modal and its swipe controls landed.
