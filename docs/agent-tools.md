# Agent tools: terminals and browsers by name

Agents (and people, and scripts) drive a session's terminals and browser pages by **name**:
`%terminal:dev`, `%browser:app`. A person writes the reference in a message; the agent passes the same
name to its tools. This document is the contract for that surface and for what it does and does not
protect. Implement against it.

## Names

A name is a lowercase letter, then up to 31 lowercase letters, digits or dashes
(`SurfaceNameSchema`), unique within its session, and never twelve hex characters (that is what a
terminal id looks like, and `%terminal:<key>` accepts either). Terminal names live on the tmux pane
(`@fy_terminal_name`), so they survive a daemon restart. Page names live with the browser that holds
the page and end with it. The reference grammar is unchanged — see
[reference-standard.md](reference-standard.md) §2.

## Tools

`terminal.list` · `terminal.open(name, folder?, command?, askOwner?)` · `terminal.send(name, text?, keys?)` ·
`terminal.read(name, lines?)` · `terminal.wait(name, text | exit, timeoutMs?)` · `terminal.close(name)` · `terminal.ask_owner(name, message?)` ·
`terminal.request_input(name, prompt, sensitivity, submit?, expiresInSeconds?, blocking?, chain?)` or `(name, push: true, secretHint?, factor?, waitSeconds?)` · `input.wait(id | pa_id, timeoutMs?)` ·
`browser.list` · `browser.open(name, url?, incognito?, askOwner?)` · `browser.navigate(name, url | history)` ·
`browser.click(name, target, button?, double?, modifiers?)` · `browser.type(name, target, text, submit?, slowly?)` ·
`browser.read(name, mode: text | a11y | snapshot, target?, find?, depth?, boxes?)` ·
`browser.screenshot(name, target?, fullPage?, format?)` · `browser.dialog(name, action, promptText?)` ·
`browser.tabs(action: list | adopt, id?, as?)` · `browser.wait_for(name, condition, timeoutMs?)` ·
`browser.console(name, level?, since?, limit?)` · `browser.network(name, action: list | get, id?, filter?, types?)` ·
`browser.emulate(name, viewport?, media?, geolocation?, locale?, timezone?, cpuThrottle?, network?, permissions?, reset?)` ·
`browser.upload(name, target, files, mode?)` · `browser.download(name, id?, saveAs?, overwrite?)` ·
`browser.pdf(name, saveAs?, overwrite?)` ·
`browser.hover` · `browser.drag` · `browser.mouse` · `browser.press` · `browser.scroll` · `browser.select` · `browser.check` ·
`browser.fill_form` · `browser.highlight` (see [Pointer and keys](#pointer-and-keys)) ·
`browser.eval(name, function, target?, timeoutMs?)` (owner-gated: [Page scripts](#page-scripts-owner-gated)) ·
`browser.close(name)` · `browser.ask_owner(name, message?)`.

> **Not available on 5.0 yet — these come AFTER MERGE (M2, tracked in
> [`rebuild/after-merge.json`](rebuild/after-merge.json)).** The Accounts plugin declares only `account_hint`. These
> six are NOT declared, so the CLI builds no MCP tool for them and an agent cannot call them until each is built and
> declared again: `account_propose`, `signin_plan`, `secure_copy`, `secure_list`, `secure_discard` and
> `secure_paste`. Every section below that describes one of them is the design it will be built to, not a thing a
> ferret can use today.

A **target** is exactly one of a `ref`, a `selector`, or — for a click only — a point `x`, `y`; see
[Refs and targets](#refs-and-targets). `history` is `back`, `forward` or `reload`.

The wire body is `AgentToolCallSchema` (`packages/protocol/src/lib/agent-tools.ts`); the answer is
`AgentToolResultSchema`. The same actions are `fy terminal …` and `fy browser page …`
(`fy browser page open <name> [url] --incognito`; `fy terminal open <name> --ask [message]`;
`fy terminal ask <name> [message]`).

A single value at a prompt (a password, passphrase, one-time or 2FA code) is `terminal.request_input`, not `terminal.ask_owner`: the owner types it on an input (or `fy input answer`), and the agent never receives it ([input-requests.md](input-requests.md)). A one-time code is sensitivity `code`: the owner types it for you and Ferretry holds it out of everything you read (the input says so only where Ferretry proved the reader), and you may instead read it from an inbox you have and type it yourself, only on the page of the sign-in it is for ([one-time codes](input-requests.md#one-time-codes-code)). `fy input ls|answer|cancel` is the owner's command and refuses to run inside a ferret.

**After merge (M2), not callable on 5.0 yet:** a value the agent must move but not see (a token it just minted, a key a command prints) is `secure.copy`: the daemon captures it as `sealed:<name>`, masks it everywhere it scrubs text, and the agent learns only its source, length and expiry. `secure.list` shows the session's copies and `secure.discard` lets go of one. Pasting a copy is an owner-approved input request ([secure-copy.md](secure-copy.md)).

The MCP names swap the dot for an underscore: `terminal_open`, `terminal_ask_owner`, `browser_ask_owner`, …

A terminal opens the owner's own login shell (zsh, bash, fish …), not `/bin/sh`; a `command` is typed into it
like keystrokes. See [terminals.md](terminals.md).

## Refs and targets

`browser.read` with `mode: "snapshot"` answers the page's accessibility tree with a **ref** beside every
element — `- button "Sign in" [ref=e4]`, or `f1e3` for an element inside a frame. Every act that names an
element takes `ref: "e4"` in place of a selector, so an agent reads once and acts on what it read
(the target rules live in `packages/protocol/src/lib/browser-target.ts`).

- **A ref is good only against the page's latest snapshot.** It is Playwright's own `ai`-mode snapshot and
  `aria-ref` selector (playwright-mcp's mechanism, in the `playwright-core` we already pin). A ref the page
  no longer knows — it navigated, or was never snapshotted — is refused with the fix ("read the page again
  with mode `snapshot`"), never resolved to a guess.
- **`find`** keeps only the snapshot lines that contain a text (case-insensitive, at most 200), each still
  carrying its ref. `depth` limits the tree; `boxes` adds each element's viewport box, for a click by point.
  Asking for any of the three without a `mode` reads a snapshot.
- **A point** (`x`, `y`, viewport CSS pixels, 0–10,000) is for a canvas, a map or anything a snapshot cannot
  name, and only a click takes one. A point's modifier keys are pressed around the click and always released.
- **Reads keep the top.** A snapshot or tree longer than one answer keeps its first lines (cut on a line), and
  the summary says how to read less; visible text keeps its tail, as it always has.
- A screenshot is the viewport, the `fullPage`, or one element; PNG unless `format: "jpeg"`. The MCP server
  sends it with the matching MIME type.
- The CLI reads the same shapes from one word: `fy browser page click app e12`, `… click app 120,340`,
  `… read app --snapshot --find "Sign in"`, `… navigate app back`.
- An MCP client that sends `false` for an on-only flag (`double`, `submit`, `slowly`, `boxes`, `fullPage`,
  `incognito`, `overwrite`, and `reset`, `print` and `offline` in `browser.emulate`) is read as having left it out.

## Page lifecycle

Six tools for what happens around a page rather than on it. Each is `fy browser page <verb>` and
`browser_<verb>` over MCP (`browser_wait_for` for `wait`).

- **`browser.dialog`** answers an `alert`, `confirm`, `prompt` or `beforeunload` the page is blocked on:
  `action: "accept" | "dismiss"`, and `promptText` with an accept. An unanswered dialog is held **up to 30 s per
  page**, then dismissed. While one is pending, **every act result on that page reports its type and its
  scrubbed message**, so the agent knows why the page is not answering. The audit records the type, whether it
  was accepted and the length of `promptText` — never the text.
- **`browser.tabs`** is `list` or `adopt`. A popup whose opener chain ends at a page this agent opened or was
  handed is the agent's; `list` shows it with its `openerId` and whether it is `available` to the agent, and
  `adopt` (`id`, `as`) gives it a name so the other tools can reach it. It never selects a tab and never
  brings one to the front — there is no active tab ([above](#the-browser-one-shared-agent-profile-per-machine)).
- **`browser.wait_for`** waits for **exactly one** condition: an element (`ref` or `selector`, `state` =
  `visible` (the default), `hidden`, `attached` or `detached`), `text`, `textGone`, a `url` fragment, a
  `load` state, or a `time`. `timeoutMs` is **at most 25 s per call** on the wire. The page is checked in
  **slices of at most 1 s**, and the takeover check runs between slices, so a person taking the page back stops
  the wait. The MCP server and the CLI repeat the call, as `terminal.wait` does, until it matches or
  **120 s** are spent (`timeoutMs` default 25 s, `fy browser page wait --timeout`); a `time` wait is not
  repeated. A miss answers `matched: false`, never an error. The audit records the condition's **kind and the
  timeout only**, never the text or the url.
- **`browser.console`** reads the page's console: a ring of **500 entries per page**, each numbered.
  `level` means that level **and worse** (`error` > `warning` > `info` > `log` > `debug`); `since` is an
  entry number and returns only later ones; `limit` is 100 by default and 500 at most. Messages are scrubbed
  and clipped.
- **`browser.network`** is `list` or `get`. A ring of **300 requests per page**; `list` gives each an id
  (`r12`), method, address, status, kind and timing, narrowed by `filter` (address contains) and `types`.
  `get` takes an `id` and adds the response headers and, for text, the body — **at most 64 KiB**. `Cookie`,
  `Set-Cookie`, `Authorization`, `Proxy-Authorization` and **any header whose name contains `token`,
  `api-key` or `secret`** are always stripped. This version shows **no request bodies and no full headers**.
  Everything is scrubbed like any other page text.
- **`browser.emulate`** changes how one page presents itself, **per page, over CDP**: `viewport` (the same
  bounds and the same resize as the page-size control), `media` (`colorScheme`, `reducedMotion`,
  `forcedColors`, `contrast`, `print`), `geolocation`, `locale`, `timezone`, `cpuThrottle`, `network`
  (`offline`, `latency`, `throughput` in kbit/s) and `permissions`. **Never the user agent or client hints, and
  never clipboard-read.** `permissions` is a closed list, and `reset: true` puts everything back.

On the command line: `fy browser page dialog app accept --text hi`, `… tabs`, `… tabs adopt p7 popup`,
`… wait app --text "Welcome" --timeout 60000`, `… console app --level warning --since 40`, `… network app`,
`… network app r12`, `… emulate app --viewport 390x844 --color-scheme dark`, `… emulate app --reset`.

## Pointer and keys

Nine more tools drive the pointer and the keyboard. They are the same agent-tool path as a click — the
browser switch, the session's own pages, the takeover guard (a taken-over page is a `409 taken_over`), the
driving marker and exactly one audit record — and their grammar is one file,
`packages/protocol/src/lib/browser-pointer.ts`, shared by the wire tool and the browser's own action (the
worker parses the action again with the same schema).

| Tool                                                             | Does                                                                                                                                                                                    | Bounds                                           |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `browser.hover(name, target)`                                    | Moves the pointer over an element, or to a point                                                                                                                                        |                                                  |
| `browser.drag(name, from…, to…, steps?)`                         | Element to element with Playwright's `dragTo` (HTML5 drag and drop), or point to point (`fromX/fromY` → `toX/toY`) with the mouse down, `steps` moves, up — for a slider, canvas or map | `steps` 1–100 (10); never an element and a point |
| `browser.mouse(name, action, x?, y?, button?, deltaX?, deltaY?)` | `move` (needs a point), `down`, `up` (optional `button`), `wheel` (needs a delta)                                                                                                       | delta ±20,000                                    |
| `browser.press(name, keys, target?)`                             | Presses each chord in order, focusing the element first when one is named                                                                                                               | ≤ 32 keys of ≤ 40 characters                     |
| `browser.scroll(name, target \| text \| deltaX/deltaY \| pages)` | Into view, to a text, by pixels or by screens — exactly one                                                                                                                             | pixels ±20,000; pages ±20; text 256              |
| `browser.select(name, target, values)`                           | Picks options by value or by label                                                                                                                                                      | ≤ 64 values of ≤ 256                             |
| `browser.check(name, target, checked)`                           | Ticks or unticks; `checked: false` is meaningful and is never read as "left out"                                                                                                        |                                                  |
| `browser.fill_form(name, fields)`                                | Per field, a target and exactly one of `text`, `checked`, `option`, `value`                                                                                                             | ≤ 32 fields; ≤ 64 KiB of text in all             |
| `browser.highlight(name, target \| clear)`                       | An outline the person watching sees; `clear: true` removes it                                                                                                                           |                                                  |

- **A key is a closed grammar**: zero or more distinct modifiers (`Alt`, `Control`, `ControlOrMeta`, `Meta`,
  `Shift`), then a named key (`Enter`, `Tab`, `Escape`, `ArrowDown`, `F1`–`F12`, …) or one printable character:
  `Enter`, `a`, `Control+Shift+K`, `Control++`. Anything else is refused before the first key is pressed.
- **Scrolling does not need a viewport**: a distance or a number of screens scrolls the page itself; a text
  scrolls to its first place and says so when it is not on the page.
- **A password field is flagged, not blocked.** When `browser.type` or `browser.fill_form` writes into an
  `input type=password`, the worker notices, the answer says it was a password field and that **a real
  secret must never go in a tool call** — it would sit in the agent's transcript — and to hand the page to the
  owner with `browser_ask_owner` so they type it. The audit record carries `passwordField: true`.
- **Audit facts are counts, lengths, refs and flags**: `keys: 2`, `values: 1`, `fields: 3` with the total
  `textLength`, a drag as `from`/`to` (a ref, a clipped selector or `point`), `checked`. Never a key name,
  an option, a value or typed text.
- The CLI has a verb for each but `fill_form`: `fy browser page hover app e3`, `… drag app e1 '#bin'`,
  `… drag app 1,2 300,2 --steps 25`, `… press app Control+a Delete --on e4`, `… scroll app --to e9` /
  `--text Terms` / `--by 0,-600` / `--pages 1`, `… select app e5 uk`, `… check app e6 --off`,
  `… highlight app e2` / `--clear`. `fill_form` is on the wire and in MCP only.
- An MCP client that sends `clear: false` is read as having left it out; `checked: false` is kept.

## Page scripts (owner-gated)

`browser.eval` runs an agent's **own JavaScript function** in a page it drives: `() => …`, or `(element) => …`
with a ref or selector, at most 4 KiB, stopped after `timeoutMs` (5 s by default, 10 s at most). The answer is
the value as JSON, or its string when it is not serialisable, clipped to 64 KiB and scrubbed by the vault
redactor like every other page text. `fy browser page eval <name> <function> [--of <target>]`; `browser_eval` over MCP.

- **Off until the owner turns it on.** It needs "What agents may control › **Page scripts**"
  (`machine.agentControl.pageScripts`, default `false`) as well as Browsers. Turning it on is a loosening, so
  it is **held until the owner confirms it** ([config-files.md](config-files.md)): an agent that edits
  `machine.yaml` itself only ever makes a held edit. The owner turns it on in the app (Settings › a machine ›
  What agents may control › Page scripts), with `fy machine set agent-control scripts on`, or in
  `machine.yaml`; off applies at once. While it is off the tool is still listed, and a call is refused with
  exactly those ways to turn it on. The switch holds for a **person's** call too, so a paired device with the
  browser grant cannot reach the shared profile's sign-ins through a script.
- **A world of its own.** The function runs in an isolated world Ferretry creates on the page's main frame
  (DevTools `Page.createIsolatedWorld`, then `Runtime.evaluate`): it shares the page's **DOM** but none of
  its JavaScript, so the page's own variables, patched built-ins and framework state are not visible to it,
  and nothing the page defines can change what it reports. Being DevTools' own evaluation, it is not refused
  by the page's Content Security Policy. An element crosses into that world by a one-time
  `data-ferretry-script` attribute, removed afterwards whatever happened — the page can see it for the length
  of the call.
- **The usual rules.** Own pages only; the takeover guard runs inside the page's queue (409 `taken_over`); a
  dialog the script opens is reported like any act's; the driving marker goes up. The audit records the
  function's **length**, the target (ref, clipped selector), the timeout and the **length** of the answer —
  never the function or what it returned.
- **Honest limit.** Even isolated, a script reads what the page holds: its DOM, its non-HttpOnly cookies and
  its `localStorage`. On the shared agent profile that can include sign-ins to every site the owner signed
  that profile in to. That is why it is off by default and why turning it on waits for the owner.
- **Still refused.** Raw DevTools access (it reaches every session's pages and the profile's HttpOnly
  cookies); running in the page's own world (a hostile page could tamper with what the agent reads); a
  navigation `initScript` and network route mocking (the same power, persisting across navigations).

## Routes

| Route                                                   | Who                       | Session from                                                              |
| ------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------- |
| `POST /v1/agent/tools`                                  | an agent, on this machine | its session credential ONLY                                               |
| `POST /v1/ferrets/:ferretId/surfaces/terminals/tools`   | a person (CLI, app)       | the path; `terminal` grant                                                |
| `POST /v1/ferrets/:ferretId/surfaces/browser/tools`     | a person                  | the path; `browser` grant, plus `filesystem` for the [file tools](#files) |
| `POST /v1/ferrets/:ferretId/surfaces/terminals/control` | a person: control         | the path; `terminal` grant                                                |
| `POST /v1/ferrets/:ferretId/surfaces/browser/control`   | a person: control         | the path; `browser` grant                                                 |
| `GET /v1/ferrets/:ferretId/surfaces/terminals/control`  | a person: who drives what | the path; `terminal` grant                                                |
| `GET /v1/ferrets/:ferretId/surfaces/browser/control`    | a person: who drives what | the path; `browser` grant                                                 |

A control request is `{ action: 'takeover' | 'handback' | 'handover', key }` and answers
`SurfaceControlView { sessionId, driving[], takeovers[], handed[], opened[], asked[] }` for that kind.
`opened` and `asked` default to `[]`, so a newer app reads an older daemon.

Control changes are published on the session's journal, so `/v1/events` streams them:
`surface.driving` (`SurfaceDrivingSchema`, carrying `until` — show the marker while `now < until`, and
`incognito` for an incognito page), `surface.takeover`, `surface.handback` (with `closed: true` when the page itself closed, which ends every mark on it), `surface.handed`,
`surface.opened` (`SurfaceOpenedSchema`) and `surface.asked` (`SurfaceAskedSchema`). The daemon replays its
journal on start, so a takeover, a hand-over, an open or an ask outlives a restart.

## Files

`browser.upload`, `browser.download` and `browser.pdf` move files between a page and the **session's own working
folder** — the one `terminal.open` resolves `folder` against. They never reach anywhere else on the host.
`fy browser page upload <name> <target> <files…> [--drop]`, `… download <name> [saveAs] [--id dl-3] [--overwrite]`
and `… pdf <name> [saveAs] [--overwrite]` are the same calls; MCP has `browser_upload`, `browser_download`, `browser_pdf`.

**Which paths are accepted** (`packages/daemon/src/lib/agent-files/`, the pure policy; the disk is a port,
`NodeAgentFilesystem` in `src/adapters/agent-files/`). A path is resolved twice: lexically, then by `realpath`
(a destination that does not exist yet is resolved through its nearest existing ancestor), and must land inside
the folder's own real path both times. Refused, in a sentence that names the rule: `..`; an absolute path
outside the folder; a symlink — file or directory — that leads out; anything inside `.git/` at any depth; and
the daemon's own scratch entries at the top of the folder (`DAEMON_OWNED_SCRATCH_ENTRIES`: `chat.jsonl`,
`events.jsonl`, `config.json`, `attachments/` …). An upload may instead name `{ "attachment": "att_<64 hex>" }` — a file
the owner put in THIS session's chat.

**Never the state home.** No file tool reads or writes inside the daemon's own state home (`FY_HOME`, by
default `~/.ferretry`: `api-token`, `api-warden-token`, `tmux.sock`, the vault and `secrets.key`, `state/`,
`config/`, every agent's credential home), even when the session's folder contains it — a session started
in the person's home folder contains it. **A warden session gets no file tools at all, by design**: its
folder (`~/.ferretry/warden`) is inside the home, so every upload, download and PDF there is refused. The
daemon passes its own resolved paths (`paths.home`, `paths.state`, `paths.config`). A path is judged three
ways, and refused if any says "inside": by its name as given (a direct path, `..`), by its real path after
`realpath` (a symlink or a chain of them, a symlinked home), and by **identity** — every folder from the
real path up to `/` is compared by device and inode with each home AND with the home's key files and
folders (`api-token`, `api-warden-token`, `tmux.sock`, `state/secrets.key` and the sealed documents,
`state/passkeys.json`, `state/daemon-identity.json`, `fleet/`, `fleet/homes/`, `state/sessions/`), which
catches a bind mount of a home, of `state/` or `config/`, or of one of those files alone, and a home spelt
in another case or Unicode form. A home that cannot be
resolved refuses everything (fail closed). The refusal says why, and the audit record carries
`rule: "state-home"` (or `hard-link`, `changed`) and never the path. A token in a page would hand that
page this machine.

**One guard, shared.** The checks live in `@ferretry/fleet` (`state-home-guard.ts`, with the real disk in
`NodeGuardDisk`) so every surface that reads or writes a file for an agent uses the same ones:
`openOutsideStateHomes` to read, `createOutsideStateHomes` to write, `copyTreeIntoFolder` (into a folder
opened with `openFolderOutsideStateHomes`) for a folder (a read-only one stays writable only while it is filled), `judgeOutsideStateHomes` to judge a file or a
folder without opening it (before linking to it), and `stateHomeByName` for a surface that reaches its bytes
another safe way. Each answers
`{ ok: true, value }` or `{ ok: false, rule }`, and only an `ok` answer carries a handle that can read or
write.

**How an upload reads a file.** The path is resolved with `realpath` and checked; its entry must be a
regular file BEFORE anything is opened (a device is never opened); it is then **opened** (never following
a link at its last step, never blocking on a pipe), and the open file must still be the one at the checked
place — same real path, same device and inode — or it is refused (`rule: "changed"`). A path whose real
path cannot be found is refused. A file with more than one name (a **hard link**) is refused
(`rule: "hard-link"`), because its other name may be inside the state home and nothing on the file says
where: copy it and upload the copy. The daemon then copies the OPEN file into its own private directory
(mode 0700, the copy 0600) and the browser is handed **that copy**, never the agent's path, so a path
swapped after the check reaches nothing. An attachment is copied there too. The copies are kept 15
minutes, because a page may read a file it was given only when its form is sent; the daemon removes older
ones at boot, every 15 minutes and before each upload, and a call that fails removes its own at once.

**How a save writes a file.** The nearest folder that exists is **opened** and checked like a file (real
path, device and inode, not in a home, still under the session's folder and outside `.git`). Each missing
folder below it is made THROUGH that open folder, then opened and checked in turn, and the file is reached
through the last one (on Linux, `/proc/self/fd/<n>/<name>`), so a folder swapped for a link into the home
after its check is never written into, nor has a folder made in it. A new file is created `O_EXCL|O_NOFOLLOW`; with
`overwrite` an existing file is opened without being emptied, and it must be a single-named regular file
before it is emptied and written through that descriptor. **Nothing is ever removed by path**: a mismatch is
refused, a file the call made is removed only through the checked folder, and only while it is still that
file, and a file that was already there is left as it is.

**Hard links a caller may tolerate.** Only one root proven closed to this process may hold a file with more
than one name: `resolveImmutableRoots` requires its real path and every folder above it to be owned by root,
never writable by other, and writable by their group only when this process is not in that group (a
multi-user `/nix/store` is `root:nixbld 1775`). A single-user Nix store, owned by its user, does not
qualify, and a raw path is not accepted. The file tools tolerate none.

**Caps.** An upload is at most 20 files, 50 MiB each and 200 MiB per call. A download or PDF saved is at most 500 MiB.

**`browser.upload`.** `target` is a ref or a selector, as for a click. `mode: "input"` (the default) fills an
`<input type=file>`, or clicks the target and answers the file chooser it opens; `mode: "drop"` drops the files on
the target's centre, for a dropzone with no input. The summary tells the agent when the page now shows a human
check, and lists any download the upload started.

**`browser.download`.** The browser worker stages every file a page downloads in a daemon-owned directory for
15 minutes. The act that started one reports it ("A download started: name, size — save it with browser_download (id dl-3)"),
and `browser.download` copies the chosen one (the page's latest when `id` is absent) into the folder: at `saveAs`, else
`downloads/<sanitized name>`. It never replaces a file that is already there unless `overwrite: true`, never writes
through a symlink (it is opened `O_EXCL|O_NOFOLLOW`), and never sets an executable bit (mode 0644). The name a page
suggests is sanitised to a leaf name and scrubbed like any page text.

**`browser.pdf`.** Prints the page with CDP `Page.printToPDF`, then saves it by the same rule (`downloads/<title>.pdf`).
Chrome prints only when headless; in **Real window** mode it is refused with one sentence.

**Wire shape.** The file actions are NOT in `BrowserActionSchema`, so the toolbar route cannot carry a host path: the
daemon hands the worker an already-confined absolute path (`BrowserFileAction`, daemon-only), and a download comes back as
a staged path the daemon alone saves.

## Sign-in plan: ask once before the work

> **Not available on 5.0 yet: after merge (M2, [`rebuild/after-merge.json`](rebuild/after-merge.json)).** `signin_plan`
> is not declared by the Accounts plugin, so no ferret has this tool today; this section is the design it will be built
> to. Until then a sign-in or paste simply asks the owner each time.

`signin_plan(lines, expiresInSeconds?)` is how a ferret asks the owner, once, to pre-approve the
sign-ins and pastes its work will need. `task_plan` is the hidden old name of the same tool: it still works, on the
same handler, so an old instruction keeps running. One call raises ONE input on the owner's agenda, up to 10 lines, for
`expiresInSeconds` (300 to 86,400: five minutes to a day; two hours when it is left out):

- `{ kind: "sign-in", signIn | site, fields: [username, password, totp], uses, why }`: a sign-in on a page;
- `{ kind: "terminal-sign-in", signIn | place, uses, why }`: the password typed into `sudo`, `su` or `doas` only;
- `{ kind: "paste", from, to, uses, why }`: a planned secure-copy paste ([secure-copy.md](secure-copy.md)).

A line names only what the owner already saved (a `si_…` id, a host, or `tool@host`), never an origin, URL, program
path or value. The answer is `taskPlan`: each line's state, the account picked and the uses left, and nothing about
which secret fields an account holds. Until the owner answers, each sign-in or paste asks them as it always did.

A ferret keeps raising `browser_request_input` / `terminal_request_input` as usual: once the owner approves a line, a
sign-in or paste it covers is filled for the ferret, and anything no line covers still asks the owner
([secure-copy.md](secure-copy.md), "Sign-in plans").

The old `secure.preapprove { items }` still works for an older pane: it is read as one-use paste lines through the
same call, and answers the old `plan` shape. It is no longer listed in MCP.

**The owner answers at the machine with `fy plan`** (`fy copy plan` is the same command), or on the plan's input:

| Command                                                                                              | Does                                                        |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `fy plan ls [--session <id>] [--json]`                                                               | lists the waiting plans, line by line (1-based), with flags |
| `fy plan approve <id> [lines…] [--pick 3=GITHUB_WORK] [--totp 1 --i-understand-one-factor] [--open]` | allows those lines; none declines the plan                  |
| `fy plan revoke <id> [lines…]`                                                                       | ends those lines, or every line                             |

Every selection, a paste-only one too (owner ruling on !A244), is only **staged**: the command asks the
daemon to show the stage on the plan's input, and waits up to 125 seconds for the owner's passkey in the app. It then
reads the plan back and prints what is really in force: Approved (also when the owner ticked other lines in the app
meanwhile), Denied or Timed out. With `--json` the output is one JSON document and the prose goes to stderr. The CLI
has no commit call: the machine's token cannot make the passkey proof, so no sign-in line is ever approved from the
terminal alone. A daemon that doesn't report `task-plan.1` (an older one) is refused up front for a sign-in line and nothing is staged. The command prints a link to the plan's input (`<app>/#agenda/<id>?session=<sid>`, the app at `FY_APP_URL` or the hosted default; `FY_APP_URL` must be an absolute `https` address (`http` only on this machine), with no user name or password, or it is refused out loud and the hosted default stands), and `--open` hands it to this machine's browser.
`--pick` takes an account handle or a `si_…` id and must be one of the line's candidates, or nothing is staged;
a line with several candidates needs one. `--totp` ticks a code only where the ferret asked for it and the account
can make them, and only with `--i-understand-one-factor` (the same rule and words as `fy rules`); either one without
the other is refused before anything is read. `fy plan ls` prints each sign-in line's flags under it in the
protocol's words (root, the one-factor code, a first fill) and ends with the honest-client line. The command asks you
to confirm on the plan's input in the app's Inbox. A ferret's pane (and any command carrying an agent credential) is
refused, whatever `--as-owner` says: these routes are the owner's.

**An honest-client limit.** Every sign-in plan, `fy plan ls` and `fy plan --help` say it in these words
(`TASK_PLAN_HONEST_LIMIT`): "This stops misuse through a ferret's tools and page text; it can't stop a ferret that
reads Ferretry's own files." Every ferret can read Ferretry's own state-home files. Design and rules:
[secure-copy.md](secure-copy.md#sign-in-plans).

## Sign in: `sign_in`

`sign_in({ site } | { tool }, words?)` signs a ferret in to a site or a tool by NAME ([the design](input-requests.md#the-sign_in-tool)).
You never name a username or a password and never get one back; a field you were not given (a `username`, a `password`, a `code`)
is refused. `words` ("work") only choose among the accounts the owner left on for ferrets, never override the owner's own default for
the place, and are matched on an account's label, never its username. The answer is one of:

- `signed-in`: the account's label and the browser profile it is signed in under;
- `waiting`: a request id. The owner has one request to answer; call `sign_in` again after they answer;
- `stopped`: the login, the step (`call`, `limit`, `account`, `switch`, `chain`, `request`, `run`) and why, in a sentence you can act on.

**Device codes:** `sign_in({ tool: "aws", terminal: "dev" })` (also gcloud, az, gh) after you start the program in terminal `dev`: the owner's
phone approves; you get `waiting` with a request id and **never see the code** ([how](input-requests.md#device-codes-for-any-terminal-program)).
Read the terminal for the program's own result; `signed-in` is not said for a terminal tool.

10 calls an hour per ferret. When the owner has allowed the sign-in, **the machine signs in itself, in a window of its own in the same browser
profile**: it never touches your page and never types into it, and `signed-in` is said only once it has confirmed it. Your own window then sees
the site signed in. Anything it cannot do is `stopped` at `run`; a tool (`sudo`) is always `stopped`: sign in at its own prompt as before.

## Suggesting a standing rule

> **Not available on 5.0 yet: after merge (M2, [`rebuild/after-merge.json`](rebuild/after-merge.json)).**
> `account_propose` is not declared by the Accounts plugin, so a ferret cannot call it today; the owner makes standing
> rules from the app or `fy`. This section is the design it will be built to.

`account_propose` takes `hosts` (exact origins like `https://accounts.google.com`) to bind the recipe to the hosts its steps may
run on; a host the recipe is not bound to is held for the owner even where the sign-in applies recipes at once
([recipe hosts](input-requests.md#login-recipes-how-it-signs-in-and-what-the-daemon-saw)). It also takes `preapprove: true` (and `recipe` is then optional) to ask the owner to consider a
[standing sign-in rule](secrets.md#standing-sign-in-rules) for one sign-in. It is a **suggestion and nothing more**:

- **It holds no rule, stage or proof.** The suggestion is a line in the daemon's memory and an input on the owner's
  agenda. No route turns it into a rule. The input's only action opens the owner's create sheet with **nothing ticked**;
  the rule is then made exactly as if the owner had started it, with a fresh passkey over the bytes the daemon builds.
  A plain agenda answer to the input is refused (`use_input_form`), so it can never read as an approval.
- **The input is the daemon's words.** It names the **host** from the sign-in's own place: never an account label, a
  username or a word of the ferret's. The ferret's `why` is redacted, flattened to one line, clipped to 300 characters
  and shown only in the owner's sheet, faint and quoted.
- **The caps are taken before anything awaits.** At most **one pending suggestion per sign-in per session** and
  **three an hour per session**, reserved in the same synchronous run that checks them, so calls sent together cannot
  all pass. A refused call gives its place back. A suggestion lives in memory only and ends after 24 hours.
- **The input reads the same whatever the owner does.** It sits on the ferret's own agenda, which the ferret can read,
  so it stays open, exactly as raised, until the 24 hours are up; then the **daemon** closes it with the one note "This
  suggestion expired.". The owner says no with **Dismiss** on its input (`DELETE /v1/sign-in-rules/suggestions/:sid`),
  and approving a rule for that sign-in answers it too: either way it is marked **answered** on the owner's side only,
  so it leaves the owner's list (`GET /v1/sign-in-rules/suggestions`) and the app's Inbox, and nothing the ferret reads
  changes. Closing or "Not needed" on the agenda is refused (`use_input_form`), from the owner and the ferret alike.
  Until the expiry the sign-in still counts as waiting, and a retry gets the same "already suggested" answer as while
  the owner is silent: dismissing, approving and silence give the ferret byte-identical agendas.
- **What the ferret is told.** One line: it suggested a rule for the host, the owner decides, it will not hear back, and
  it must not ask again. A refusal is only ever about the sign-in it can already read (a sign-in that goes through
  another account, one that is not a password, a program no rule covers (ssh, npm…, even with terminal rules on), an
  unknown id) or about its own earlier
  suggestion or the hourly cap. **What the ferret is not told:** whether the owner has a rule, tapped this sign-in by
  hand, holds a passkey, or turned the suggestion down. The answer is the same whatever any of those is.
- **Terminal sign-ins** (sudo, su or doas) are suggestible only while the daemon reports `sign-in-rules-terminal.1`
  beside `sign-in-rules.1`.
- **Both in one call.** With a `recipe` too, the recipe is filed first; a refused suggestion is then said in the
  summary instead of failing the recipe.

The owner reads the suggestions with `GET /v1/sign-in-rules/suggestions` (a person route; a ferret's credential is
`owner_only`). An honest-client limit applies as to every rule: a ferret that reads Ferretry's own state files is
outside what this guards.

## Handing a surface to the owner

An agent that needs the person to act — a sudo or password prompt, an OAuth or device-code login,
`gh auth login`, 2FA, "press Enter", a TUI wizard, a web login, a captcha, a payment or consent screen —
is told, in the always-on tools section of every prompt (`AGENT_TOOLS_INSTRUCTION`), to open a terminal or
page, drive it as far as it can, then hand it over and wait. It never puts a secret in chat or in a tool
call.

- **An open is announced.** When an AGENT opens a surface the daemon publishes `surface.opened` once
  for it (never for a person's own open), and the app adds it as a tab beside Chat and Console. The tab is
  added once per surface: closing it does not close the surface and does not bring the tab back, and the
  ＋ menu offers "Reopen" for a surface that is still alive.
- **An ask is a hand-off.** `askOwner` on `terminal.open` / `browser.open` (`true`, or up to 280 characters
  saying exactly what to do), or a later `terminal.ask_owner` / `browser.ask_owner`, publishes
  `surface.asked`. The app switches to that tab and marks it "Your turn here". Asking again is a fresh
  ask. An ask stands until a person takes the surface over or hands it back (both end it, in the live
  state and on replay) or the surface closes. Only an agent can ask; a person's call is refused.
- **The message is not audited.** The audit record keeps only whether a message was sent, like the typed
  text of `terminal.send`.
- **Focus.** An open never moves focus, selection or the active tab of a pane that already has one — it
  adds a tab and a small "new" mark, and a banner that says "Agent opened terminal dev" with a Show
  button. Only an ask moves to the tab, because the agent is now waiting on the person.
- **Closed surfaces vanish from the view.** A close is not journaled, so `GET …/control` reads `opened` and
  `asked` against the surfaces still alive in the session.

## The browser: one shared agent profile per machine

- **One Chrome per machine**, headless on every platform, over Ferretry's own dedicated agent profile —
  never a person's own Chrome profile. **Every agent on the machine shares that profile's cookies and
  sign-ins.** An agent signed in to a site is signed in for every agent; a person who signs the profile
  in (the sign-in window) signs every agent in. That is the trade-off for "agents can just use the
  sites you use": treat anything the profile is signed in to as reachable by every agent here.
- **Incognito pages** (`browser.open(…, incognito: true)`) are the exception: each is its own
  throwaway browser context — its own cookies and storage, nothing shared with the profile or with
  any other page — discarded when the page closes or its session ends. Pages and events carry
  `incognito: true`.
- **Secure mode** (`fy start --secure-browser`) makes that the ferret's only way to browse: see
  [Secure mode](browser-mode.md#secure-mode-a-fresh-profile-every-time). It is the way to give a ferret none of the
  profile's sign-ins.
- **Every page belongs to the session that opened it**, opens in its own window, and is listed to and
  actable by that session alone; a popup belongs to its opener's session. Chrome renders and streams
  a tab only while it is visible in its window, which is why each page gets its own window — and a
  headless window is never shown, so the daemon's per-session ownership, not the window, is what keeps
  agents' tabs apart.
- **One window per page, grouped per agent in the UI.** The window is Chrome's rendering unit, not
  what a person sees: a reader groups pages by their owning session, so every page one agent opened
  shows together as that agent's browser ("Hadi's browser"). Every page summary carries what that
  grouping needs, popups included (a popup is its opener's): `ownerSessionId`, and `ownerName` —
  what a person calls the agent, its first name or else its task title. Every driving event carries
  `agentSessionId` and `agentName`, the same name.
- **There is no active tab.** Every act, every input and every screencast names its page (each page's
  own CDP session). A person's input and live view go to the page their session is viewing; an
  agent's act moves nothing. Acts are serialized per page, not per browser, and input never queues
  behind a page load — a person and an agent work at the same time without blocking each other.
- Caps: 20 pages per session, 60 per machine — refused past them, never hidden. The machine cap
  counts every page that belongs to a session, so the popups an agent's clicks opened count too; the
  pages are read fresh before each open. The browser stops
  after 15 minutes with nobody watching and nobody acting.
- **Passkeys are off.** Every page carries a virtual authenticator that never confirms user presence, so
  sites see no platform passkey and a WebAuthn prompt fails at once and falls back to the password form.
  The user agent is never changed. A login that needs the owner's own passkey or key is handed over with
  `browser_ask_owner`. See [input requests › Pages](input-requests.md#pages).
- **Logins go through the input bridge.** `browser_request_input` asks the owner for a form's values on one
  input (a `plain` e-mail and a `secret` password, say) and the daemon types each into its field; the agent
  never holds a secret. A captcha is never solved: the agent hands the page over.
- **A push to approve on the phone** is `push: true` on either request tool, with no prompt and no element. The
  daemon reads the number only from the provider's own challenge view, never where the agent points, and settles the
  input when it sees the page move on; the agent waits on the `pa_` id and is never told the number. See
  [input requests › Approve on your phone](input-requests.md#approve-on-your-phone).
- The CDP port listens on loopback and accepts no cross-origin WebSocket (`--remote-allow-origins` is
  gone; the worker sends no `Origin`).

## What is enforced, and where

1. **An agent reaches only its own session.** `POST /v1/agent/tools` names no session anywhere: the
   daemon hashes the credential presented as `Authorization: Bearer fys_…` or on `x-fy-session-capability`
   and finds the one LIVE session whose stored hash matches (constant-time). A digest it has seen before
   locates that session without a fleet scan, but the session is re-read and re-proved on every request, and
   a digest more than one session holds, or any request after a session configuration was written, scans
   the fleet — so the answer is always the first live match a full scan would give. The call schema is strict, so
   a body `sessionId` is refused; `x-ferretry-session-id` may only agree with the credential, and one
   naming another session is `401 session_mismatch`, audited. Surfaces are looked up in that session's
   listing only.
   The credential (`FY_SESSION_BOARD_CAPABILITY`) is re-issued for every pane launch — the first one
   and every revive — and the previous one stops working at that moment, so a leaked copy dies with its
   pane; a daemon restart that leaves panes running does not change it.
2. **No host authority.** The agent route is `none` + `privilegedOnly`: it is served only over a
   privileged loopback carrier (never a paired device or the relay), and the session credential is the
   whole of its authority — it neither needs nor reads the admin token. `fy mcp serve` and an agent's
   `fy terminal`/`fy browser page` send no bearer token at all.
3. **An agent acts only on what it opened, or what a person handed to it.** A person's own terminal or
   page in the agent's session is refused ("… is a person's, not yours") until they hand it over
   (`handover`). An agent's `terminal.list` / `browser.list` show only its own surfaces and the ones
   handed to it: a person's page is absent — not its name, its URL or its title — until it is handed
   over.
4. **A person's route refuses an agent that says it is one** (`peer:` / `warden:` actors).
5. **What agents may control.** Every agent call first asks the machine's `AgentControlPolicy` (unit S's
   store, read per call). The same switches also wrap every ordinary terminal, browser and filesystem
   route — HTTP and sockets — for an agent caller, so `files` is enforced on the session filesystem
   routes. A person is never asked. **The three [file tools](#files) need the `files` switch AS WELL AS
   `browser`**; on a person's route `POST /v1/ferrets/:ferretId/surfaces/browser/tools` they additionally need the
   `filesystem` grant on `use` ([grants.md](grants.md)), so a paired phone granted the browser cannot reach the host's
   disk through it. A caller whose grants cannot be read is refused; the owner at the machine is not governed.
6. **Take over / hand back, per tab and per terminal.** While a person holds a surface, every agent tool
   call on THAT surface is refused ("A person has taken over %terminal:dev; wait or ask them."); the
   agent keeps working everywhere else. The check is repeated inside the page's own queue, so a takeover
   landing while an act waits its turn still wins; an agent's `terminal.wait` stops the moment the
   terminal is taken over. An act already running when the takeover lands finishes (a page load is
   bounded at 45 s); several people typing into one terminal at once is fine.
7. **Audit.** Every call writes one `agent.tool` record: tool, surface name, outcome, lengths and
   `incognito` — never typed text, a URL's path or query (host only), or a selector over 120 characters.
   A target is recorded as its ref, its clipped selector or `point: true` (never the coordinates); a
   `find` as its length; options (`double`, `submit`, `fullPage`, `format`, a history step) by what they were.
   The one exception to "no text" is the file tools: `browser.upload` records the count, total bytes and, for up to four files,
   the leaf name (≤120 characters, never a path) and size; `browser.download` and `browser.pdf` record the saved size and
   extension only. A refused credential or a body that is not a call is recorded too (`reason`). Takeovers and
   hand-overs write `surface.control`. Identical successes fold per minute like all activity.
8. **What a page shows is scrubbed.** Every text a browser tool hands back — a read, a snapshot, the address
   in the summary — goes through the vault redactor first, to an agent and a person alike, as the operator's
   screen and transcript reads do: a dashboard that shows an API key the vault holds comes back
   `[redacted:NAME]`. A vault that cannot be opened withholds the text (`unavailable`) rather than serving it
   raw; the act itself has already happened. Screenshots are pixels and are not scrubbed.
9. **Bounds.** Text 16 KiB, 64 keys, 2000 lines read, 64 KiB returned, a 25 s wait per request (a client
   loops up to 120 s), URLs `http`/`https` only and 2 KiB, selectors 1 KiB; terminal creation is
   serialized, so two opens racing for one name leave one terminal.

## The ferret session credential

Every agent pane holds its own credential: 32 random bytes the daemon mints at each pane launch, keeps
only the SHA-256 of (`capabilityHash` in the session's `config.json`), and writes into the pane as
`FY_SESSION_TOKEN` — the documented name — and `FY_SESSION_BOARD_CAPABILITY`, the older name, kept for one
release. It is also a **bearer class** of its own, `session`, beside the admin and warden tokens:

- **Shape.** Every value minted now is `fys_` followed by 43 base64url characters, so the daemon knows a
  session bearer from its shape and looks only those up. A value of any other prefix or length is answered
  as a stranger without a lookup. A pane launched before the prefix holds an unprefixed value; it is still
  accepted on `x-fy-session-capability`, the agent tools' header, until that pane is next launched.
- **It names its session.** The session comes from the credential, never from `x-ferretry-session-id`.
  Absent, the header is not needed; present and naming another session, the request is
  `401 session_mismatch` and a `session.credential-refused` record — on every route, the agent tools'
  included — names the session the credential named, never the credential.
- **Revocation.** The lookup reads only ACTIVE sessions: a session that stops, completes, fails or is
  deleted is no longer consulted, so its credential names nobody from that moment. A **stop** also erases
  the stored hash, after the stop is durable, so nothing that later writes the session's status back can
  revive the value its pane held; a deleted session's documents go with it. Every pane launch — the first
  and every revive — rotates it, and only a launch gives a stopped session a credential again. A daemon
  restart keeps the hashes of sessions still running, because their panes survive it. A person can also
  revoke a **running** ferret's credential at once — [Cutting a ferret off](#cutting-a-ferret-off).
- **A child never inherits it.** Every session, a sub-ferret included, is minted its own credential, and a
  pane is handed only its own (`FY_SESSION_TOKEN` is derived from the session's own stored value at each
  launch). The daemon drops `FY_SESSION_TOKEN`, `FY_SESSION_BOARD_CAPABILITY` and `FY_SESSION_ID` from its
  own environment at boot, and unsets them from its tmux server's global environment (a server outlives the
  daemon that started it), so a daemon started from inside a ferret's pane cannot pass that ferret's
  credential to the tmux server, its panes or its terminals.
- **From this machine only.** A session-shaped bearer is looked up only when the request arrived on the
  privileged loopback carrier; from the tunnel, a LAN bind or any other remote carrier it is a stranger's,
  answered without a lookup. A dead credential gets a stranger's very words (`401 unauthorized`, and the
  same `426` on the deleted pre-key `POST /v1/pair`).
- **Advertised where it can work.** `GET /v1/health` lists `session.credential.1` only to a request that
  arrived on this machine's privileged loopback carrier — the one place a session bearer is ever looked up. A
  client that sees it presents this credential and never falls back to the admin token, whatever the answer;
  one that does not (a wildcard, LAN or tailscale bind) keeps the admin token, so its ferrets keep `fy send`.
- **Every agent route takes it as a bearer.** `POST /v1/agent/tools`, `/v1/agent/config` and
  `/v1/agent/lessons` read `Authorization: Bearer fys_…` or the older `x-fy-session-capability`, and refuse a
  request that carries two different values (`401`).

### Who a ferret may be: every route says

Every route declares `caller: 'person' | 'any'` — required by the type, with no default, and pinned for
every route by a contract test (`tests/unit/modules/<id>/route-contract.ts` (`callers`)), so changing one is a reviewed
diff. One predicate, `callerIsAgent`, says whether a caller is an agent: a **session** credential always is,
a **warden** always is, a paired **device** never is, and the **admin token** is one only when it names a
ferret's session in `x-ferretry-session-id` (the honest-client fallback for a pane that has no credential of
its own).

- **`person` routes refuse an agent with `403 owner_only`** at the authorization boundary — before any
  handler runs and before the body is read. They are: answering or declining an input,
  approving a copy plan, every secure-copy rule (the profile-target setting included),
  writing a secret, a saved login, an account or a sign-in (merge, apart, recipe answers, 2FA keys and
  their staged seeds), the default account for a place (`PUT /v1/accounts/defaults`), the owner's account
  list and its look-alike check, pairing and devices, passkeys,
  the step-up and the unlock, grants, the security settings and the tunnel switch, confirming a held
  config change, updating the daemon or the agent CLIs, the browser proxy test, catalog shares, members,
  installs and publishing, Pack mode's clean-up, applying a lesson, revoking a session's credential, forking a
  conversation, adopting an earlier Claude Code or Codex conversation, asking the Warden to investigate, the
  old-board import, the owner's "Send now" for held agenda answers, and "Clear all from agent ferrets". Also
  everything that changes how ferrets run or are watched: **applying** a fleet change (`POST /v1/fleet/proposals/:id/apply` — a ferret may
  still propose one), harness and MCP sign-ins, a session's MCP login, installing machine tools, the
  warden's settings and "leave it alone", resource limits, the lessons settings, a session's Pack switch and a
  board's switch; answering a harness's own prompts (`permission`, `dialog`, `answer`, console keys, `attach`) and typing the owner's own composer draft into a pane;
  the agent browser's sign-in window, whose status is a credential; and the security log and grant history.
  A person's own agent-tool routes (`/v1/ferrets/:ferretId/surfaces/*`) are person routes too: an agent uses
  `POST /v1/agent/tools`.
- **Every session a ferret starts is its own child.** On its own credential or the admin token naming its session, `POST /v1/ferrets` (`fy start`,
  interactive included, and `fy new`) takes the parent from the credential: a body `parent`
  naming another session is `403 parent_mismatch`, and an absent one is filled in. So a ferret can never start a
  top-level session, and its sub-ferret limits and depth (and, for `fy new`, the Pack switch) always apply to
  what it starts ([pack-mode.md](pack-mode.md#limits)). A ferret may not give its start the Warden's own label
  (`fleet-warden`, `403 owner_only`): that label exempts a tree from the limits, the resource caps and
  supervision, and only the daemon's Warden spawner sets it; even then the limits are skipped only for a session
  that DESCENDS from a warden, never for a label a start gave itself. The routes that can only make a parent-less
  session are a person's for that reason: a fork (its target descends from nothing), adopting a conversation, a
  Warden investigation, a learning scan, `fy learning run --spawn` and a Warden run with `spawn` (a ferret may
  still read the run's manifest and ask for a sweep that only looks). A ferret may hand over only its OWN session
  (a handover starts a new top-level session in the source's place). **Honest limit:** the admin token with a
  session header (an older `fy`, a pane with no credential) still starts with the body's parent, as before.
- **`any` routes take a session credential as that session, always.** Its actor is `peer:<its session>`
  — never the owner, on the board and the agenda too — whatever any header says. That covers everything a
  ferret's `fy` and MCP tools need: `fy send` and `fy notify`, its task and notes, its own agenda
  items, signals, starting a sub-ferret, config reads and (held) writes, input requests through the agent
  tools, `account_hint`, and session and fleet reads. (Secure copy and `account_propose` join this list after merge,
  M2: they are not declared on 5.0 yet.)
- **A handler keeps a second line**, keyed on the same predicate, for the PARTS of an `any` route that are
  the owner's: another session's agenda item, an unheld config loosening, confirming a lane set, widening
  what ferrets may drive through a fleet proposal.
- **Grants never govern a session credential.** It is on this host, so it is ungoverned like `fy` at the
  machine; its policy is the `caller` table, not `decideCapability` ([grants.md](grants.md)).
- **The admin token with no session is recorded as `admin-token`.** Without a credential of its own, a
  call on the admin token cannot be told from the owner at the machine. The board and the lane sets record
  it as `admin-token` — "the admin token (the owner at this machine, or a ferret without its own
  credential)" — and never plainly as the owner; only a paired device's act is the owner's. It keeps the
  owner's authority. On an input the label is the owner actor's own `via` (`{ kind: "owner", via: "admin-token" }`,
  history, clarifications and `createdBy` alike), never a new actor kind; a lane set's confirmation keeps
  `confirmedVia` beside it. **Declared gap:** the agenda still records such a call's
  answers and closes as the owner's ("done by you") — [agenda.md](agenda.md).

### Cutting a ferret off

`fy session revoke-credential <session>` (`POST /v1/ferrets/:ferretId/revoke-credential`, a **person** route)
revokes one session's credential at once. Its stored hash is erased on the session's own queue, so the value
its pane holds names nobody from that moment: where its `fy`, its MCP server and its agent tools present their
own credential (`fys_…`), they are refused as an unknown one (`401`; `fy` reports it and does not fall back to
the admin token while the daemon offers `session.credential.1`). Nothing new is minted, and the old plaintext
leaves the session's stored environment.

- **The pane keeps running.** This is the intended act: the ferret is cut off from Ferretry, not killed.
- **It sticks until a person resumes it.** The session is marked `credentialRevoked`, and every launch passes
  through the one credential rotation, which refuses a marked session: no Warden auto-revive (even after the
  ferret ends its own harness), no peer's `fy resume`, no `/v1/restarts`, no migration, no revive on a send hands
  it a credential again. The Warden skips it, and a resume by anyone but a person is refused before anything is
  touched. A **person's** resume (`fy resume <session>`, or Resume in the app, on this host or on a paired device: the
  device actor `device:<id>` is a person; from anywhere but the host it is a widen, so it also needs `fleet.configure` and a passkey proved for that one act, `resume-cut-off`; a resume that is then refused puts the cut-off mark back) clears the mark, and that launch is
  handed a fresh credential. A person's restart or migration of a marked session is refused too: resume it
  first.
- **Recorded** in the security log as `session.credential-revoked`, named by the session, never by a value.
- **Honest limits:** it reaches only what presents the session's own credential. A pane still on the admin
  token plus a session header — an older `fy` or MCP server from before RF-3, until the pane restarts — is not
  cut off by this, and nor is a ferret that reads `~/.ferretry/api-token` (or runs `fy --as-owner`): to this
  daemon that is the owner at the machine, the same limit as every person route, closed only by walling the
  state home off from ferrets. To stop those too, `fy stop` it.

**A ferret's `fy` and MCP server present it.** With a `fys_` value in `FY_SESSION_TOKEN` (or the older
name) and no `FY_TOKEN`, they send `Authorization: Bearer fys_…` to a daemon that lists `session.credential.1`
and never open `api-token`; every refusal is the answer, and only a `401` from a daemon that no longer lists
the feature falls back, once. A long-lived `fy mcp serve` whose decision FAILED (the daemon away, the
listener check or the `api-token` read throwing) forgets it and decides again on the next call, rather than
failing until the pane restarts. An older daemon gets the admin token plus `x-ferretry-session-id`, as before, and
`fy --as-owner` is a person's way back to the admin token inside a pane — not a permission, since anything
that can read `api-token` can pass it. The whole order and its limits:
[secrets.md](secrets.md#what-a-ferrets-fy-presents). An older `fy` keeps working with the header.

## The state home

The state home (`FY_HOME`, normally `~/.ferretry`, and the daemon's state and config directories wherever they are
configured) holds the admin and Warden tokens, the vault and its key, every runtime's sign-in and every session's
environment. Nothing the daemon reads, copies or starts **on a ferret's behalf** reaches into it. Each refusal
names the home and never the file's contents; the rule is the same everywhere (`StateHomeFence` in
`@ferretry/fleet`), and a home the daemon cannot resolve refuses rather than guesses. The full threat model is
[secrets.md](secrets.md#what-the-state-home-fence-refuses).

### Reading a session's files

`/v1/ferrets/:ferretId/fs`, `/fs/file`, `/fs/index`, `/fs/changes` and `/fs/diff` serve any caller, and an **agent** (its
own session credential, the admin token naming its session, a warden) is held to two rules a person is not:

- **Its own tree.** A ferret reads its own session and the sub-ferrets it started, however deep (the lead reviews
  its sub-ferret's work); lineage is the sessions' own `parent`, walked fail-closed. The owner's sessions, a
  sibling's and the Warden's answer `403 not_own_session` before anything is opened. An agent with no session of
  its own reads nothing.
- **Never the state home.** Whatever the session's folder is — `~`, which holds `~/.ferretry`; the home itself; a
  folder swapped for a link into it — nothing whose real path is inside the home is read, listed into, diffed,
  read from `HEAD`, put in the file index or named in the change list (`403 denied`, "inside this daemon's state
  home"). A listing marks the home `denied`. The check is made inside the same descriptor-pinned walk the read
  uses, which never follows a link — by name, and by IDENTITY: every folder the walk opens, and what it opens
  last, is compared by device and inode with the homes and their key files, so `.FERRETRY` on a case-insensitive
  disk, or a bind mount of the home under another name, is refused like the home itself. The one opening is the session's own media folder (`scope=media`), mapped onto the home by its configured prefix,
  never by resolving the folder itself.
- **No hard link.** A file with more than one name is refused to an agent (`403 denied`), judged from the opened
  descriptor's own `fstat`: a hard link to `api-token` left in a session folder is the same inode as the token,
  and nothing about it says where its other name is.

A **person** (a paired device, the owner at the machine) is unchanged: the owner's viewer still opens any
session's files, a Warden session's included. A daemon that cannot resolve its state home answers an agent
`503 state_home_unresolved`.

### Starting a session

A ferret's `POST /v1/ferrets` and `fy new --cwd` (the same route) are refused `403 state_home` when the
working folder is inside the home, named there or reached through a link — a session's folder is what its agent
reads freely, so a child started in `~/.ferretry` would hold the tokens. This is asked before the terminal gate,
which a caller on loopback skips, and asked AGAIN of the canonical folder the start records and spawns in — by
identity — for every start a session makes (`parent` set), so a folder flipped into the home between the two, or a
`fy new` that inherits a parent's folder in the home, is refused too. The owner and the Warden may start a session
anywhere.

### Component sources

An agent's `config.write` (the `settings` control) can name a fleet component's `file:` or `directory:`, which the
provisioner copies or links into a runtime's config directory — the model's context. A source inside the home is
an **error** in the configuration check (`fy config check`, `config.validate`, every reload), so it never comes
into effect, and an older accepted version naming it is retired rather than kept. The provisioner refuses it
again at apply time, on every link hop and the real path, reading each file through the descriptor it checked;
the component-text reader treats it as absent. The fleet's asset tree (`<fleet>/assets`) is the opening, by
where a source REALLY is: an asset linked into the rest of the home is refused, and an asset tree that is, or holds,
a home refuses every apply. A copy is bounded — 100,000 files and folders, 1 GiB in all, a folder reached twice is
a loop — and writes through the folders it checked. A LINK (an asset-tree reference) is judged when it is made;
the folder it points to is not walked then, and the harness resolves it again when it reads, as the agent it runs
for.

### Component destinations

A runtime's config folder (`<fleet>/homes/<id>`) is written by its harness, so by the agent it runs — any folder
below it (`skills/`, `commands/`, …) can be swapped for a link into the home the moment after it was checked. The
provisioner therefore reaches **nothing below a folder by its path**. Every list, read, write, move aside and delete
goes through a folder it opened and checked (`openFolderOutsideStateHomes`), reaching the entry THROUGH that
descriptor — on Linux by `/proc/self/fd/N/<leaf>`, on macOS by descriptor calls (below):

- **Inside the home by name** (every fleet runtime), each folder is opened from the home down, one at a time, through
  the one above, **without following a link**. A link anywhere on the way refuses the apply ("a symbolic link stands
  where a folder must be") and it rolls back, so the skills sweep never lists the home's files as "stale skills".
- **Anywhere else** (a host `~/.claude`, which may be a link into a dotfiles checkout) links are followed only to
  find where the folder lands, which must be outside every home by real path and identity. That real path is then
  walked from `/` the same way, one folder at a time without following a link, so the handle is on the folder that
  was checked; a link met on the way (the folder flipped since) refuses the apply.
- **By identity everywhere:** a folder that is a home's device and inode anywhere but at that home's own place — a
  bind mount — is refused, and so is one of the home's key files and folders (`fleet/homes`, `state/sessions`, the
  token and vault files) met anywhere but where it is.
- **Undo and cleanup reopen the folder and must find the same one.** Each moved-aside entry records its folder's
  device and inode; restoring it, and deleting the backup once the apply commits, reopens the folder and refuses one
  that is not that folder. A backup whose folder was swapped is kept and reported (`backupResidue`, or unrestored),
  never deleted through the link.
- **Removal never follows a link.** A tree is removed one entry at a time, each sub-folder opened through its parent
  with no-follow, so a link inside it is unlinked and a sub-folder swapped for a link mid-removal is refused.
- **Reads never follow a final link** (`O_NOFOLLOW`): a settings file or wrapper swapped for a link after it was
  looked at is refused rather than merged into what the harness reads.

**On macOS every step goes through the held descriptor too, by descriptor calls.** macOS has no `/proc` and this
runtime no `openat`, so each step is one bracket (`packages/fleet/src/adapters/descriptor-calls.ts`, the
mechanism the session-file viewer already proves on macOS): `fchdir` the held folder, prove `lstat('.')` is that
folder's device and inode (bigint, on every step), make ONE synchronous call on a relative name, and `fchdir` back in
a synchronous try/finally — nothing in this thread awaits in between, so no other JavaScript runs in the window. Bun's
I/O threads can still be finishing an asynchronous file call started earlier, and a RELATIVE path there would resolve
in the held folder; none of this daemon's asynchronous file calls takes one — an audit, not an enforced rule. If the
working directory cannot be restored, the process falls back to `/` (and stops if even that fails), the step that
failed reports it, and every later folder step refuses — the provisioner's and the session-file viewer's, which share
one working directory. The one step across two folders (a publish's hard link) is `linkat` on both descriptors, each
proven still to be the folder it was opened on. So every macOS step that moves, writes or reads content does what
Linux does — at a host runtime's own folder (`~/.claude`) and below every runtime's — and a flip of a folder after it
was opened reaches nothing else. The read-only checks still go by path after a re-proof (a seal's fingerprint, whether
a displaced tree is exactly this apply's, the names shown in a report): a swap can only make them fail closed.

**If those C calls cannot be loaded**, or a Linux host has no `/proc` (where every apply is refused instead), steps
fall back to re-proving the folder by path, which a swap timed between the proof and the step could still redirect.
There the provisioner fails closed: no name is moved aside or removed anywhere but the daemon's own folders and a fleet
runtime's own folder — replacing an entry that is already there, a copy, and every sweep are **skipped**, and the
result names each one ("Left … as it was"), with why descriptor reach is missing, and the daemon keeps the last apply's skips per runtime in memory (replaced by the next committed apply, lost on a restart) and serves each runtime's paths relative to its folder as `skipped` on `GET /v1/fleet/runtimes`, never the folder's own place on disk, so every device shows "N items skipped" inside that runtime's row; a rollback that would have to take
back something it created there reports it instead. What that fallback still leaves is a NEW name landing in the home
if a folder is swapped at the exact moment it is created (`O_EXCL`: never over an existing file).

The **shared-history migration** (`file-shared-history.ts`), which moves history folders between runtime homes and the
shared pool their links lead into, goes through the same checked folders: every read of a tree or a prompt history,
every move (a hard link then an unlink for a file, a rename for a folder — `linkat`/`renameat` across two held
folders on macOS), append, link and removal is made through a folder the guard opened and checked, with the state
home's key files fenced. A folder the guard refuses — a home by identity, one that changed between two steps, one it
cannot reach — refuses the migration with nothing moved, and only `ENOENT` reads as absent (a name the guard could not
reach that is there anyway is refused, not read as absent). Every folder is synced through its held descriptor too.
Where descriptor reach cannot be loaded at all, the migration is **not made** rather than made by path: the apply goes
on without it and its result names the pool as skipped, with the reason.

The **conversation lease store** (`FileConversationLeaseStore`, the same file), whose `.leases` folder lives in that
pool, goes through the same checked folders: the lock (`flock` on `.leases/.lock`), every lease read, write, rename
and unlink is made through the folder the guard opened, with the state home's key files fenced, so no swapped folder
can land a lease on `api-token`. The daemon's claims and the wrapper's `fy history claim` build the store the same
way (`fencedConversationLeaseStore`, over the fleet-owned `stateHomeFence`). The lock is opened close-on-exec, so no
child the daemon starts while it is held keeps it; a lease is read at most 64 KiB deep, so a huge file under a
conversation's name is no lease rather than a read of all of it. Where that folder cannot be reached through its descriptor, or the lock's C call
cannot be loaded, the lease is refused (`ConversationLeaseUnavailableError`): the launch that named the conversation
fails with that reason, and nothing else does. See [account-model.md §9.3](design/account-model.md#93-one-live-writer-per-conversation)
for the one-update gap while the lock changes from SQLite to `flock`.

## Sub-ferrets and the Ferretry verbs

The same tools server serves a lead and a sub-ferret; the **daemon** tells them apart by session identity
(`config.parent`). A sub-ferret may read everything and report with `fy send`, `fy task note` and `fy task link
--pr` / `--branch`; agenda writes, `fy notify` and task moves are refused with `forbidden` and the line to tell its lead
([pack-mode.md](pack-mode.md#sub-ferret-limits)). Nothing here is a tool the model is withheld: the refusal is on
the route, so it holds for an MCP call and a shell `fy` alike. A lead may `edit`, `surface`, `done` and `dismiss`
agenda items in a sub-ferret's session with `-s <session>`, proven by lineage.

## Declared gaps

- **The shared admin token.** An agent runs as the same user as the daemon and can read the admin token
  from the state home. Such an agent can call a person's route without identifying itself and act past a
  takeover, on a person's own surface, or past a switch. A ferret on its own session credential — which its
  `fy` and MCP server present — cannot: the `caller` rule refuses it on every person route. One that reads `~/.ferretry/api-token` and leaves its
  session out is, to this daemon, the owner at the machine — for honest clients, not a sandbox, until the
  state home is walled off from ferrets.
- **Same-user processes** can read each other's environment, including another session's credential.
- **The shared profile** is shared by design: see above.
- **Chrome's sandbox on Linux.** The agent browser still runs with `--no-sandbox` on Linux. Measured on
  this project's Ubuntu host (`kernel.apparmor_restrict_unprivileged_userns=1`, a Nix-packaged Chrome
  whose `chrome-sandbox` helper is not setuid): without the flag Chrome does not start. A
  distro-packaged Chrome with a setuid `chrome-sandbox`, or a kernel that allows unprivileged user
  namespaces, can run sandboxed — dropping the flag where the host supports it is a follow-up, not a
  removal this change can make unconditionally. Until then a renderer exploit on a page an agent is
  steered to runs as the daemon's user.
- **A terminal's folder** is where the shell starts, not a boundary.
- **Files: what the state-home guard cannot see.** Reads and saves are closed against a swap, and every hard
  link is refused. What remains:
  - **A bind mount of something deeper in the home that is not pinned** (say `fleet/homes/x`, or a file
    under it) gives its files a path whose every folder is outside the listed homes and key files by
    identity too. Making one needs root (an admin bind, a container volume); a user-namespace bind is seen
    only inside that namespace, never by the daemon. FUSE reports its own device, but its server reads the
    home with the ferret's own rights, so it grants nothing new.
  - **Without `/proc` (macOS)** a save makes missing folders and reaches the file by their checked paths,
    not through the open folder. A folder swapped in that instant still refuses, but can leave behind an
    EMPTY new folder or file (never an overwritten one) where the link pointed.
  - **A same-user process that can write in the state home** could move a file out of it (a rename leaves
    one name, outside). Such a process can read the file itself anyway: the guard matters once the state
    home is walled off from ferrets, and until then is one fewer way out, not a sandbox.
- **Files: the gitignore verdict against a rename round trip is best-effort.** Git judges a NAME, so after it
  answers the read walks the name again and refuses if any folder on it is not the object it opened. A folder
  moved away and straight back is the same object; only its change time moved, and only if the clock ticked
  in between — Linux stamps from a 1–10 ms coarse clock unless the filesystem has fine-grained timestamps, so a
  round trip inside one tick is invisible. What it can launder is only that Git verdict: the bytes, the
  containment walk, the state-home fence, the hard-link refusal and the denylist are all decided on the object
  served. And whoever can rename in the worktree can already move an ignored file to a name Git does not
  ignore — the ignore gate keeps a tree's own secrets out of the viewer, never out of reach of its writer.
- **The state home fence is the daemon's, not the disk's.** It governs what Ferretry reads, copies and starts for
  a ferret ([The state home](#the-state-home)); a ferret's own shell, running as the same user, can still open
  `~/.ferretry` directly. A session folder that a ferret swaps for a link into the home after its start is
  refused by every daemon read, not by the ferret's own tools.
- **PDF needs a headless browser.** In Real window mode `browser.pdf` is refused rather than faked.
- **A staged download** sits in a daemon-owned directory (mode 0700) for up to 15 minutes before it is saved or pruned.

## The tools server in every agent runtime

`fy mcp serve` is a stdio MCP server (hand-written JSON-RPC 2.0: `initialize`, `ping`, `tools/list`,
`tools/call`; notifications are never answered). It holds exactly the authority of the agent session
whose credential is in its environment, and nothing else: it talks only to the daemon on this machine. The
agent routes get the credential on their own header; its other calls (`search_work`) present it as the
bearer, exactly as a ferret's `fy` does, and use the admin token only against a daemon that does not take it
([secrets.md](secrets.md#what-a-ferrets-fy-presents)). **It is a slim process.** Every runtime keeps one for the life
of its pane, so a machine with thirty ferrets runs thirty; loading the whole command registry made each about 170 MiB.
Every `fy mcp serve` is routed by `bin/fy.ts` to `bin/mcp-serve.ts` (only `--help` and a refused option are answered by
the full program, since they never connect). It acts **only as the ferret whose pane credential it holds**
(`FY_SESSION_TOKEN`, or its documented alias `FY_SESSION_BOARD_CAPABILITY`, starting `fys_`): it never reads `FY_TOKEN`
or the admin token file, refuses `--as-owner`, and a missing, empty or unprefixed pane credential ends it at once with a
sentence and sends nothing — no fallback to the owner (`tests/sit/mcp-serve-credential.sit.test.ts`). It loads the ferret's connection, the guard with the tool facts and contract hashes the
generator wrote into `src/generated/slim.ts`, and the serve module — no plugin's CLI half and no manifest. It is
about 46–48 MiB idle after `initialize` (budget 60, asserted by `tests/sit/mcp-serve-memory.sit.test.ts`); the bun runtime alone is about 16. Tools, guard and errors are the full program's. Every other command (`mcp ls`, `mcp check`, …) takes the full path, `bin/program.ts`. The fleet's fixed layer adds it to every
agent runtime as a locked entry, with a short built-in instruction (the tools, the rules for changing
Ferretry's own settings, then how to notify the owner and, in agenda mode, raise agenda items) in the system prompt:

- **Claude**: `--mcp-config=<inline JSON for server "ferretry">` (the person's own servers stay; its
  `env` blanks `FY_TOKEN`, since Claude hands a stdio server its whole environment) and
  `--append-system-prompt=<instruction>`. A profile's own `--append-system-prompt` is KEPT: Ferretry's
  instruction is appended after it, in the one flag Claude takes.
- **Codex**: `-c mcp_servers.ferretry.command/args/env_vars` (forwarding `FY_HOME`, `FY_URL`,
  `FY_SESSION_ID`, `FY_SESSION_TOKEN` and the older `FY_SESSION_BOARD_CAPABILITY` — never `FY_TOKEN`) and
  `-c developer_instructions=<instruction>`. A profile's own `developer_instructions` is kept the same
  way: the person's text first, then Ferretry's.

The wrapper appends each ferret's own sections to that same value at launch — hypermedia, Pack mode and
the lessons teaching, each when its switch is on ([hypermedia.md](hypermedia.md#delivered-as-system-instructions-per-ferret)).

The server's own `initialize` instructions are one line; `lessons_suggest` files a lesson through
`POST /v1/agent/lessons` ([lessons.md](lessons.md)); `instructions` answers, from the environment the
server inherited, which of those sections this ferret launched with — the `fy instructions` report
([hypermedia.md](hypermedia.md#delivered-as-system-instructions-per-ferret)).

`search_work` {`query`, `kind`?, `open`?, `all`?} is `fy search` for a ferret: tasks and agenda items by what they say
(or an id like F303 or A3, which finds its item at any age), one text line per hit — id, kind, standing, title, the matching line.
Old closed work is left out unless `all` is true; when it was, a last line says `N older closed items hidden`. It calls
`GET /v1/search` through the person gateway the MCP server already holds (the route is operator-minimum plus
`fleet:use`, and an agent's own credential is not that), so it adds no route of its own. The ferret is told
to search before it files (the board and agenda sections end their opening with the same rule), and
`fy task create` runs the daemon's related check itself
(`POST /v1/search/related`): a strong match refuses the create unless `--new` (or `--related <id>`) says what to
do instead. `fy task create` also lists
weaker related tasks and refuses an umbrella task
([board.md § One task, one outcome](board.md#one-task-one-outcome)). `fy agenda add` runs no search: it opens the item and
warns when the ask looks like two decisions ([agenda.md § One channel per topic](agenda.md#one-channel-per-topic)). A
daemon without `work.search.1` answers 404 and the create goes ahead with one dim line.

MCP tool names use `_` (`terminal_open`), because provider tool APIs refuse `.`; each maps one-to-one to
the wire tool (`terminal.open`). A refusal comes back as a tool result with `isError: true` and the
daemon's sentence, so the model reads it. The server reads lines up to 1 MiB and drops longer ones.
