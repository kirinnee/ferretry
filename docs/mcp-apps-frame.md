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

## The boundary — the same frame kind as `fy-render` html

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
- **`tools/call`**: a sheet in the parent first — server, tool and **every argument** as the JSON that would be sent —
  with _Deny_ (focused), _Allow once_ and _Allow this tool for this ferret until it stops_. Then
  `POST /v1/ferrets/:ferretId/apps/:sha256/call` (`fleet.use` + the passkey unlock). The sha256 binds the server, so
  the app cannot name another. Grants live in the parent (`McpAppGrants`) and end with the ferret. One sheet at a time.
  30 s timeout, 10 MB result cap, 256 KiB argument cap.
- **`ui/message`**: becomes a composer **draft** labelled "from <app>"; never sent; at most 10 per app load.
- **`ui/open-link`**: `https:` only, no embedded credentials, a confirmation showing the full address, opened with
  `noopener,noreferrer`.
- **Size**: the app's `size-changed` height is clamped to 40–1200 px.
- **Not run**: an app whose `_meta.ui.csp` declares `connectDomains` or `resourceDomains` (v1 honours only the default
  policy; a static signed PWA cannot mint a per-app policy), bytes that do not hash to the reference, apps switched off
  for the server. The text result is shown instead, with the reason.
- **Watchdogs** (wall-clock life only, never CPU or memory): handshake, initialise (10 s), stall (heartbeat), hard
  lifetime; a **second `load`** tears the frame down.

## Measured

Real Chromium, the real shell and the shipped host: `packages/plugins/conversation/tests/integration/app/mcp-app.security.test.ts`
(16 tests: opaque frame, blocked egress with a server-side ledger, a sheet before every call, Deny never reaches the
daemon, `ui/message` is a draft, link confirmation, `-32601`, size clamp, network apps not run, lifetime / stall /
never-starting / self-navigation kills). Unit: `tests/unit/app/render/mcp-app-*.test.ts*`.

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

- Self-navigation, prerender and WebRTC egress from an opaque frame — `docs/fy-render.md` gap 1, **not softened**
  (the navigation test records that the request still left). Handover row 65 stays open.
- No CPU or memory bound (gap 3). Chromium evidence is not Safari evidence.
- New with MCP Apps: the HTML is written by a **third party** (the MCP server) and can ask for side-effecting tool
  calls; mitigated by one sheet per call, same-server scoping and no network.
- Deliberate deviation: the spec asks for `allow-scripts allow-same-origin` on a _different_ origin; Ferretry uses an
  opaque origin, which is also different and stricter. Cost: the R11 table above.
- Mounting in the tool row, the composer's draft port and the Settings › MCP "Show interactive apps" switch are not in
  this PR (`McpAppHost` takes `ports` and `enabled`).
