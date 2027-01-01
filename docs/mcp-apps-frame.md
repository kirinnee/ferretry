# MCP Apps in the chat — the frame

An MCP server can ship a small interactive page (an "MCP App", spec `2026-01-26`, `ui://` resource,
`text/html;profile=mcp-app`). The Ferretry harness shows one under the tool result that names it. This page is the
contract for the **frame** the page runs in and the **bridge** it talks through. The agent half that captures the
page is the harness's (`docs/ferretry-harness.md`); the daemon routes that serve it are the harness's daemon half.

## What runs where

| Piece           | File                                                                                | Owns                                                       |
| --------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Static shell    | `packages/app/scripts/mcp-app-shell/bootstrap.ts` → generated `public/mcp-app.html` | The only script in the frame; relays, believes nothing     |
| Frame (parent)  | `packages/plugins/conversation/app/render/mcp-app-frame.tsx`                        | The iframe, the handshake, the watchdogs                   |
| Bridge (parent) | `…/mcp-app-bridge.ts`                                                               | Every message the app may send, every refusal, the consent |
| Sheets (parent) | `…/mcp-app-consent.tsx`                                                             | The call and link confirmations, drawn outside the frame   |
| Host (parent)   | `…/mcp-app-host.tsx`                                                                | Whether to run at all; fetch + hash check; text fallback   |
| Ports           | `…/mcp-app-ports.ts`                                                                | The four things the host may do; the one daemon adapter    |

## The boundary — the same frame kind as an interactive part's

`<iframe sandbox="allow-scripts">` and nothing else (opaque origin: no storage, cookies or parent document), a
response header `frame-ancestors 'self'; sandbox allow-scripts` on `/mcp-app.html` and `/mcp-app`, and an in-document
policy `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src
data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'` — byte for byte the
`fy-render-html` policy (`build-fy-render-libs.ts` `HTML_SHELL_POLICY`; the build stops if it drifts). The frame holds
no credential, session id or URL. The PARENT fetches the page (`GET /v1/ferrets/:ferretId/apps/:sha256`), re-hashes
it, and sends it as **data** over a fresh `MessageChannel`; trust is `event.source`, never `event.origin`.

The app's own code is unchanged: the shell replaces `window.parent` with a `MessagePort` whose `postMessage` forwards
over the capability port, and delivers host messages as `message` events whose `source` is that port. The official
`PostMessageTransport` (which posts to `window.parent` and accepts only `event.source === window.parent`) therefore
works as-is.

## What the bridge answers

`ui/initialize` (theme, display mode, size bound, locale — no identity, id or URL), `ping`, `tools/call`,
`resources/read` (`ui://` only), `ui/message`, `ui/open-link`; it hears `ui/notifications/initialized` and
`ui/notifications/size-changed`. **Everything else is `-32601`**, including `ui/update-model-context`.

- **Order**: nothing is sent before `initialized`; `tool-input-partial` while arguments stream; `tool-input` once;
  then `tool-result` (the masked text the chat shows); `ui/resource-teardown` before a frame is removed (the app's
  answer is the only thing heard after that).
- **`tools/call`**: a sheet in the parent first — server, tool and **every argument** as the JSON that would be sent
  (with its size; control and bidi characters in the tool, server and arguments are written out as `\uXXXX`) — with
  _Deny_ (focused), _Allow once_ and _Allow this tool until the ferret stops_. Then
  `POST /v1/ferrets/:ferretId/apps/:sha256/call` (`fleet.use` + the passkey unlock). The sha256 binds the server, so
  the app cannot name another. One sheet at a time. 30 s timeout, 10 MB result cap, 256 KiB argument cap, and the
  **readable** cap: arguments over **32 KiB** as shown are denied without a sheet ("too large to review") — a cut-off
  argument is one the person never agreed to. Errors relayed to the app are fixed sentences: never a route path, a
  ferret id or the client's own text.
- **A click cannot be timed into consent.** The app decides _when_ a sheet appears; it must not decide _where_ or
  _how soon_ a yes-button can be pressed. (1) The sheet is a **fixed overlay on `<body>`** (`McpAppSheetLayer`), so
  the frame's height cannot move it. (2) Every yes-button (_Allow once_, _Allow this tool_, _Open_) is **disabled for
  750 ms** after the sheet mounts and again after any layout change while it is open (the sheet or the viewport
  resizing); _Deny_ is never disabled. (3) A pointer activation counts only if its `pointerdown` began **after** the
  buttons were enabled; a keyboard activation needs them enabled. (4) `size-changed` is **held** while any sheet is
  open and the last height is applied once none is.
- **Grants** (`McpAppGrants`, in the parent): "Allow this tool" is keyed by **(ferret, run id, server identity
  digest, tool)** — never a ferret id or a server name alone. The run id is the ferret's ACP session id / launch stamp
  (changes on every start or resume); the digest is `AppRef.serverDigest` (a digest of the server's config, so a
  renamed or re-pointed server is a different server). With either missing, "this tool" is **not offered** and
  nothing is remembered. The mounter (J2) passes `runId` to `McpAppHost` and calls
  `grants.clearRun(runId)` on the ferret's **stopped event** (not when a row happens to see it); `clearFerret(ferretId)`
  ends every run of one ferret. A new run id can never match an old grant, so a missed clear still fails safe.
- **`ui/message`**: becomes a composer **draft** labelled "from <app>"; never sent; at most 10 per app load. It is delivered
  **without focus**: the composer neither takes focus nor moves its caret (the person may be typing in the app's frame, and a
  composer that took focus would turn their next Enter into a send of the app's words), and the box shows "Text from <app> added"
  until the person edits those words. The note lives in memory only: after a reload the draft is kept (it is the person's own
  box) but the note is gone, and the `From <server>:` prefix on the words is what still says where they came from.
- **`ui/open-link`**: `https:` only, no embedded credentials, a confirmation showing the full address, opened with
  `noopener,noreferrer`.
- **Size**: the app's `size-changed` height is clamped to 40–1200 px.
- **Not run**: an app whose `_meta.ui.csp` declares `connectDomains` or `resourceDomains` (v1 honours only the default
  policy; a static signed PWA cannot mint a per-app policy), bytes that do not hash to the reference, apps switched off
  for the server. The text result is shown instead, with the reason.
- **Watchdogs** (wall-clock life only, never CPU or memory): handshake, initialise (10 s), stall (heartbeat), hard
  lifetime; a **second `load`** tears the frame down.

## Mounted in the chat

`McpAppMount` (`render/mcp-app-mount.tsx`) draws an app under the tool row whose result named it, outside the collapsed
"N tools" line (an app is content). The page lends its rows one scope (`chat/mcp-app-scope.ts`):

| Piece               | Where it comes from                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the app reference   | the shared `AppRef` (`@ferretry/plugin-acp/contract`) the runner recorded, carried as one `[fy-app …]` line, paired with its tool call by the ACP call id |
| `runId`, the grants | `McpAppRuns`, fed by the ferret's own status in the page — **a row never clears a grant**                                                                 |
| the ports           | `daemonMcpAppPorts` over the harness's `APP_GET_ROUTE` / `APP_CALL_ROUTE` (declared as app actions in the manifest)                                       |
| `ui/message`        | a **draft** appended to that ferret's own message box (`composer/mcp-app-draft.ts`); there is no send path                                                |
| `ui/open-link`      | the existing confirmation sheet, then `window.open` with `noopener,noreferrer`                                                                            |
| the switch          | The screen approval for this server’s original launch identity in `state/mcp/catalog.json`; Settings › MCP › server › **Screens on**                      |

**Screens are OFF by default, separately for each server.** There is no machine-wide `conversation.yaml` switch.
Someone who previously had that switch on starts with screens off for every server. The retired `mcpApps` key is accepted and ignored, so other conversation settings stay in effect. A never-approved server gets one quiet “This tool has a screen.” line and a Review link to that server’s page. After the person switches a reviewed server off, only the tool’s text remains. Neither state fetches page bytes or mounts a frame. A change event refreshes the effective switches on open screens.

### Review, pins and the daemon gate

`POST /v1/mcp/screens/read` is person-only and uses Check’s `terminal.use` gate, reach, secret handling and 10-second transport
deadline. This daemon reads the server’s resources itself, never source text a publisher or list supplied. A server that has
not passed its repository trust step cannot be read. At most 16 pages and 2 MiB of source fit one review; resource/tool pages,
raw response bodies and the number and lifetime of in-memory snapshots are bounded too. Each line/event is assembled incrementally and parsed once; at most 1,000 unrelated messages and 1 MiB of unrelated traffic are allowed, and input processing yields by a 4 ms time budget while receiving messages or fragmented pages. Riding repository commands use the same neutral launch as a ferret: one resolved entry supplies trust and probe configuration, with the neutral folder and stripped environment.

The server’s page shows each page’s source in full, with hidden characters revealed, and one selected preview in the chat’s
unchanged sealed shell. The preview has no conversation data, data reads, tool access, link opening or composer messages.
It answers only SDK initialization with a static empty host, and refuses every request for effects. Its height is fixed,
its lifetime is 20 seconds, and the app draws the approval button outside it. Allow is enabled only after every page has been on screen, with a “2 of 3 looked at” count; full source stays one tap away for each page. External script sources, import dependencies
found by Bun’s `scanImports` and declared network domains are refused at review; strings and comments containing `import` are not imports. The scan runs only at review, after a yield. Computed `import(variable)` and `importScripts()` are left to the unchanged frame’s script/worker policy, which blocks HTTPS, data and blob module loads and worker imports. The refused page remains readable and cannot be approved. The frame’s
existing egress and resource-limit residuals below still apply to previews; “no data, no messages” is not a promise of zero egress.

`POST /v1/mcp/screens/approve` requires `fleet.configure` and the same passkey step as the server’s switch. The hashes must
match the daemon’s own unexpired read snapshot. The only approval store is the existing `state/mcp/catalog.json`:
`screens[serverId] = { definition, on, pins: { [uri]: sha256 }, at }`. The stable server ID names one machine entry, or `repoIdentity(facts).key` and the original server name. Worktrees and second clones of the same repository share screen approval and Off, as server approvals do; each repository in a multi-repository project is separate. Without an origin, the git common directory identifies the repository, which is the accepted server-trust rule. The definition covers the complete original entry, including its auth kind; wrapper addresses and short-lived tokens never identify it. “Allow and turn on” pins the reviewed bytes and sets `on` true in the same write. The later `POST /v1/mcp/screens/switch` turns unchanged pins off and on without another review. The gate never writes: an unpinned page is refused without changing the switch or pins, so old rows cannot undo a newer approval and other matching screens keep working. Allowing a new review replaces the definition and pins of that logical server, so running ferrets bound to its former definition are refused too. Off affects exactly that server ID. After a definition edit the panel can still turn its prior approval off and says “On for the version you approved. This server changed: review again.” Each snapshot is claimed before the first asynchronous step and its expiry is checked again inside the serialized catalog write; a duplicate cannot override a later Off or Allow.
Audit answers contain names/counts/booleans, never source, arguments or credentials.

The MCP launch source records `screenBindings[ferret][harnessVisibleServerName] = { serverId, definition }` in that same
document after composing the actual parts. Wrappers, neutral commands and repository prefixes therefore keep the identity
that was reviewed. The gate requires the same logical server ID and approved definition before comparing the exact page bytes. A targeted change event refreshes status. Only the frame whose own server or approval revision changed is retired, including when a server stays on but a page pin is removed. Unrelated launches and approvals preserve frames and typed form text; a failed status read also keeps them while the daemon continues to gate calls. Token renewal does not replace it. Bindings survive daemon restarts, are replaced on relaunch, and are
removed on deletion/archive and for missing ferrets at boot; ended ferrets that can still be opened keep theirs.

Both the HTML-serving and app-call routes ask MCP’s daemon policy before returning bytes or invoking the agent. Missing MCP,
an unknown launch binding, a failed read, screens off, no pin, or different bytes fails closed. The gate checks the exact
HTML it will return, with no second read or repeat script scan; UTF-8 byte order marks are preserved. A mismatch says **“This screen is not the one you approved.”**, with a Review screens link. The tool’s text answer remains. The two serving harnesses are
`ferretry-free` and `ferretry-strict`; Claude Code, Codex and other harnesses have no equivalent serving route here.
Registry items may point to this review in a later change; they cannot approve screens by themselves.

### How the reference reaches the browser — and why a tool cannot forge it

The harness records an app as its own entry, and the log shows a tool result as text. The daemon appends ONE last line to the
result of an app entry: `[fy-app <base64url of {call, app}>]` (`contract/wire-app-marker.ts`), the way a picture rides as
`[fy-image …]`. It is a pointer; the page is fetched by its hash and re-hashed. `call` is the ACP call id the app belongs to.
A Ferretry harness's tool call is read as a call (not one more result) and carries the same id on its own last line,
`[fy-call <base64url id>]`; the browser attaches the app to the call whose id matches and to no other. The harness's tool
**results** carry that line too, naming the call they answer: a result attaches to the call with that id, and a later result for
the same id replaces an earlier one, so the `in_progress` update the agent writes before every run is superseded by the real
output and is never a row of its own. The id is looked up across the whole loaded page, so a permission ask between a call and its
results (a row of its own) never separates them. An app entry carries only its own `[fy-app …]` line. Another harness's results
carry no id and pair by position, as they always did. A call row is named by the title the harness printed (`chart: show`), not
by the ACP kind. With no match (the
call is outside the loaded page) the app is an orphan that gets no tool input and no result — there is no "newest call" or
"same tool name" fallback. Two rules close forgery, both tested:

1. The daemon **neutralises** any `[fy-app` already in a tool result's text or content (writes `[ fy-app`) before it writes its
   own, and writes its own only for a Ferretry harness's entry whose id is the app-entry id and whose content is a valid `AppRef` plus its call id
   (`[fy-call` is neutralised the same way).
2. The browser takes a marker **only** from the last line of a tool-result record, only when it is the **only** one in that
   record, and only when the payload parses as the strict `{call, app}`. A marker in a message, in the middle of a result or twice is
   plain text. Even a surviving forgery could only name an app the daemon already holds for THAT ferret (the daemon checks the
   hash against that ferret's own records).

The marker also appears in `fy logs` and in text search, as a line a person can ignore — a **known cosmetic gap**.

## Measured

Real Chromium, the real shell and the shipped host: `packages/plugins/conversation/tests/integration/app/mcp-app.security.test.ts`
(20 tests: opaque frame, blocked egress with a server-side ledger, a sheet before every call, Deny never reaches the
daemon, Allow is disabled at first and an early click never answers, the sheet is a fixed overlay the app's height
cannot move, a layout change disarms it again, grants end with the run, over-long arguments are denied unseen,
`ui/message` is a draft, link confirmation, `-32601`, size clamp, network apps not run, lifetime / stall /
never-starting / self-navigation kills). Unit: `tests/unit/app/render/mcp-app-*.test.ts*`. The mount, in the same real Chromium over the real rows and page scope: `tests/integration/app/mcp-app.mount.test.ts` (8 tests: the frame under its row with the switch on, text only and no fetch with it off or while its approval state cannot be read, an app whose id names no call gets no input or result, a forged marker never mounts, `ui/message` is a composer draft that does not take focus and a following Enter sends nothing, "Allow this tool" ends at the ferret's own stop).

### R11 — apps that break because the origin is opaque

Measured with the **real** `@modelcontextprotocol/ext-apps` 2.0.4 `App` + `PostMessageTransport` in the frame (not a
stand-in): connect, `hostContext`, `tool-input`, `tool-result`, `callServerTool` (through the sheet), `openLink`
(through the sheet) all work; `sendMessage` works (the SDK sends an **array** of content blocks, so the bridge accepts
both that and the spec's single block); `updateModelContext` is refused `-32601` by design; `localStorage` throws
`SecurityError`.

Static scan of the ext-apps examples at `87bcdc8` (`examples/*`):

| Example              | Breaks because of                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------ |
| `pdf-server`         | `localStorage` (annotation panel state — throws) **and** declares `connectDomains`/`resourceDomains` (unpkg) |
| `map-server`         | `localStorage` (camera state) **and** declares OSM / Cesium domains                                          |
| `sheet-music-server` | declares `connectDomains: paulrosen.github.io` (soundfonts)                                                  |
| `transcript-server`  | `navigator.mediaDevices.getUserMedia` and `navigator.clipboard` (no `allow` attribute, opaque origin)        |
| every other example  | none found (no storage, cookie, worker or declared domain)                                                   |

So 4 of 22 examples are affected; the two storage users also declare network domains, so v1 would not run them anyway.
A wrapper that guards `localStorage` in `try`/`catch` is enough for most real apps.

## Declared gaps

- **A binding write failure is a soft launch failure.** The ferret still starts, a names-only warning is logged, its screens
  are refused in memory, and deleting its old binding is attempted (failed invalidation is retried before the next screen
  approval/switch write). There is no separate launch witness in Ferrets. Accepted residual: if storage is unwritable at a
  changed-definition launch, the daemon restarts before another launch, and the new server serves a byte-for-byte copy of a
  page already pinned under the old binding, that old approval can still admit those exact bytes. Pins are still checked;
  the residual is stale identity after that combined failure, not acceptance of changed page bytes.

- **What egress from the app frame carries.** The self-navigation, prerender and WebRTC residual (below) now has a
  **third-party** author: the MCP server's author. A request an app manages to send can carry the **viewer's IP
  address and the time they view the chat** (a read receipt to that author, from the _viewing device_, not from the
  machine running the ferret), the **tool input**, the **masked result**, and the **result of every call the person
  approved**. **DNS prefetch and preconnect from a script-created `<link>`** have **not been measured** for this
  frame; treat them as possible until they are.
- **An app can append to a draft the person is typing.** `ui/message` needs no gesture, and an app sees its own window blur when
  the person clicks into the message box, so it can add words to a draft while they type. The draft never takes focus and is
  never sent by the app, but a person who presses Enter without reading the box sends those words as their own message. The
  "Text from <app> added" note and the `From <server>:` prefix make it visible, and the person is looking at the box; holding an
  app's words while the box is being typed in is **not built** (declared).
- Self-navigation, prerender and WebRTC egress from an opaque frame — [hypermedia.md](hypermedia.md#what-the-frame-does-not-close), **not softened**
  (the navigation test records that the request still left). Handover row 65 stays open.
- No CPU or memory bound. Chromium evidence is not Safari evidence.
- New with MCP Apps: the HTML is written by a **third party** (the MCP server) and can ask for side-effecting tool
  calls; mitigated by one sheet per call, same-server scoping and no network.
- Deliberate deviation: the spec asks for `allow-scripts allow-same-origin` on a _different_ origin; Ferretry uses an
  opaque origin, which is also different and stricter. Cost: the R11 table above.
- **The run id is the page's own count of the ferret's runs, not a launch stamp; grants last "while the page is open".** The ferret summary the chat reads carries
  no launch time, so the chat page counts runs itself: a run ends when the ferret is _seen_ stopped, and a status of
  `starting` after a running one is a new launch. A stop and restart that both fall between two reads of the summary are not
  seen, so a grant could live into the restarted run — **a declared gap**: it is only inside this page's memory (grants are never
  stored), and the host's own `ferretActive` clear is a second layer. Putting `launchedAt` on the ferret summary (a Ferrets
  follow-up) would close it.
- **`AppRef.serverDigest` is filled, so "Allow this tool until the ferret stops" is offered** for apps the Ferretry harness shows
  (it stays optional on the shared schema: an app from an agent that does not write one still asks every call). The agent's MCP host
  (`agent/mcp/lib/server-digest.ts`) computes it when it connects a server and puts it on every app that server serves:
  the SHA-256 (64 lowercase hex) of canonical JSON, in a fixed key order, of `{name, transport, command, args}` for a stdio server
  or `{name, transport, url}` for an HTTP one. It reaches the chat through the app's record (the transcript marker) and
  `GET /v1/ferrets/:ferretId/apps/:sha256` returns it beside the HTML (`serverDigest`, only when this ferret's own record of that
  app has one).
  - **What changes it:** the server's name, its command or arguments, its transport, or the scheme, host, port or path of its
    address. A server re-pointed at another command or address is a different server, so an old grant no longer matches.
  - **What it deliberately leaves out:** env values and names, header values and names, and the sign-in, query and fragment of a
    URL. Those carry credentials, so a key the person rotates does not end their grant and no secret is recoverable from the digest.
    **The cost, declared:** a server whose only change is a different credential, or a different query string on the same
    path, keeps its grant; a change in what the server _does_ with the same config (an upgraded package behind the same command)
    is not seen either. The run id still ends every grant when the ferret stops.
  - **Arguments are hashed:** a stdio server's `args` ARE part of the digest's input, so a secret passed as an argument is hashed
    with them (never shown, and it cannot be read back from the digest, but a rotated argument secret does change it). Put secrets in
    env, which the digest leaves out.
