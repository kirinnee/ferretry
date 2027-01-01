# Plugin loading in the app

**One list, one path.** Each daemon signs a list of its plugins. For each entry the app decides where the client half comes
from and where it runs: in the app, or walled in a sealed frame. This page is the contract for the **app side**. The daemon
side (the folder, the approval, the signed list, the built files) is [code-plugins.md](code-plugins.md).

## What runs where

| Half                                          | Comes from                 | Runs                             | Reaches                                             |
| --------------------------------------------- | -------------------------- | -------------------------------- | --------------------------------------------------- |
| Built-in, hash the app holds                  | The signed app bundle      | **In the app**, as always        | Everything a built-in half may                      |
| Security-path (core, carriers, session modes) | The signed app bundle only | In the app. Never fetched.       | As above                                            |
| Added, hash not in the app                    | This daemon, or the cache  | **In a sealed frame** (the wall) | Its own daemon, under `/v1/<its id>/`, nothing else |
| In-tree, hash the app lacks                   | Nowhere                    | Does not run: "Update the app."  | —                                                   |

## The list

`GET /v1/plugins/list` is signed by the daemon's identity key. The app believes it only when:

1. the key in it hashes to **the daemon this device paired with** (the key the list carries proves nothing by itself);
2. it names that same daemon, and names no plugin twice;
3. the signature verifies over the catalog signer's `plugin-list` label, so no other signature of that identity replays as a list;
4. it is **not older than the newest list that daemon has shown this app** (`signedAt` only moves forward, per daemon; the same instant is the same list read twice). A list that verifies but is older is a replay of one the daemon has since replaced, and is refused like any other.

The app **mirrors** Plugin Host's list entry (`loading/plugin-list.ts`) because a shell reaches a plugin only through a generated registry; `tests/unit/loading/list-parity.test.ts` reads the plugin's own wire schema and fails when the two stop agreeing.

Anything else is a **refused** list: nothing from that daemon runs on its say-so, and one sentence says why. A list that
could not be **read** (no connection, a timeout) is no verdict: what was loaded stays loaded. The schema is strict: an
unknown field is a damaged list. It is read after every inventory answer (the first included, so no plugin code starts
before the bootstrap read) and again on `plugin-host.list-changed`. The FIRST list of a page is asked for only after what
the page itself reads is answered (at most 15 s): one session sends one answer after another, and the list is the largest of
an opening page. A later one goes at once, because it may take away what runs.

## The resolver

Per entry, in this order (`loading/resolver.ts`). The first row that matches wins.

| #   | If…                                                                   | Then                                                                     | Runs       |
| --- | --------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------- |
| 1   | Added, and the app ships that id                                      | **Refused**: "An added plugin cannot take the id of one this app ships." | nothing    |
| 2   | State is not `running` (pending approval, parked, stopped)            | `inactive`                                                               | nothing    |
| 3   | No `client` in the entry                                              | `no-client` (a daemon-only plugin)                                       | nothing    |
| 4   | The signed app holds **exactly** that hash                            | `bundled`                                                                | in the app |
| 5   | Security-path id, or in-tree (the daemon serves no in-tree bytes yet) | `update-app`: "Update the app."                                          | nothing    |
| 6   | The entry's url is not `/v1/plugins/<id>/client/<hash>.js`            | Refused: not its own address                                             | nothing    |
| 7   | The cache holds the hash **and** re-hashes to it                      | `fetched`, from the cache                                                | walled     |
| 8   | Fetch the url, hash matches the **signed** hash, valid UTF-8, ≤ 8 MiB | Keep it in the cache; `fetched`, from the daemon                         | walled     |
| 9   | Anything fails in 7–8                                                 | `failed` with one sentence; nothing of it runs                           | nothing    |

- **Which ids are security-path is the app's own knowledge**, compiled in: the core ids plus the takers of the carrier and
  session-mode hooks. The list's `core` flag is never consulted.
- **An added plugin cannot take a name the app ships**: every shipped plugin id, `plugins`, `plugin-host`, and the first path
  segment of every compiled route.
- **The cache trusts nothing it holds.** Any page on this origin can write IndexedDB, so a row is re-hashed on every read; a
  row that does not match is dropped and fetched again. Database `fy-plugin-halves`, one row per hash, newest 64 kept, oldest
  written dropped. A browser that refuses storage keeps nothing and fetches every time.
- **A hash is a version.** A new version is a new hash, so there is nothing to invalidate.

## The wall

A **wall** is made once per paired daemon and holds that daemon's one door, `DaemonClient.fetchedPort()`. **One wall per daemon, one sealed frame per drawn panel, plus one hidden `describe` frame per fetched half** (not one frame host per daemon): every frame of a daemon shares that daemon's wall and none can name another. A frame is opened
only from `wallOf(daemon)`. A frame has no field in which to name another daemon, another plugin, a device key or a session,
so there is nothing for it to ask for.

The frame says "this method, this path". The **parent** decides, per request:

| Check     | Refused when                                                                                                                           |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Method    | not `GET` `POST` `PUT` `PATCH` `DELETE`                                                                                                |
| Path      | not under `/v1/<its own id>/`; over 512 characters; a dot-segment; an encoded `/`, `\`, `.` or NUL; a segment outside `A-Za-z0-9._~%-` |
| Query     | not strings; over 32 pairs; a value over 2 048 characters                                                                              |
| Body      | not JSON; over 1 MiB as text                                                                                                           |
| In flight | more than 32 at once                                                                                                                   |
| Events    | a name that is not `<its id>.<name>`; more than 16 listened to                                                                         |

A refusal at the gate is a fixed answer (`status 0`, code `plugin_request_refused`, "This request was not sent."). It never
echoes the path. The daemon's door adds two more checks (the path again, and that the loader marked the plugin as running
here); a plugin that is not running gets the daemon's "paused" refusal. The request then takes the **same unlock and step-up path as any call**: the person is asked as for any other act, and a
read nobody caused never opens a prompt.

## The frame

`<iframe sandbox="allow-scripts">`: **no** `allow-same-origin`, so an opaque origin (no storage, no cookies, no reach into the
app's document), and none of forms, popups, modals, downloads or top navigation. It loads the static shell
`/plugin-frame.html`, whose headers are `frame-ancestors 'self'; sandbox allow-scripts`. It is the
[MCP Apps frame](mcp-apps-frame.md) kind with **one** difference:

```text
default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:;
media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'
```

`blob:` is admitted because the half is imported from a blob URL the shell makes from the bytes the parent sent. There is no
`'self'` and no `'unsafe-eval'`. The build of the shell stops if the policy drifts or the markup links a resource.

## The wire between the app and the frame

| Step | What happens                                                                                                                     |
| ---- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1    | The frame loads its static shell and posts `shell-ready` to its parent, again every 250 ms until answered.                       |
| 2    | The parent accepts **one** `shell-ready`, only when `event.source` is **its own frame's window** (never `event.origin`).         |
| 3    | The parent makes a fresh `MessageChannel`, hands the frame one port, and sends `load` on its own end.                            |
| 4    | `load` carries the plugin id, the half's **code as data**, the paint, the mode and the panel. Later global messages are ignored. |
| 5    | The shell imports the code from a blob URL, calls the half's `build({ manifest, client })`, and mounts one panel.                |

Frame → app is a strict schema, and the gate drops anything that does not parse: `described`, `failed`, `rendered`, `beat`,
`error`, `resize`, `request`, `listen`, `unlisten`. App → frame is data only: `load`, `paint`, `subject`, `response`, `event`.

- **Paint.** The reader's colour scheme and the app's theme tokens, as values the shell admits one by one. Never a
  stylesheet or a resource. A theme switch is a message, not a remount.
- **The client in the frame.** `client.call('GET /v1/<id>/…')`, `callWithStatus` and `subscribe` are backed by the port. A
  status of 400 or more, or 0, rejects with the daemon's code. A half sees nothing else of the app.
- **React.** The shell draws with its own copy, exposed as `globalThis.fyFrame.react`. A half that bundles its own React can
  draw only components without hooks. The sample [hello-panel](../examples/plugins/hello-panel/) uses the frame's.
- **Theme classes.** The shell carries the design kit's classes (`fy-btn`, `fy-stack`, `fy-row`, `fy-muted`, `fy-num`, …),
  so a half names no colour.

## The panel hook

A built-in half's panels are drawn by the app from the compiled manifests. A fetched half is in none of them, so:

1. For each fetched half a **hidden** frame (`describe` mode) builds it and reports its title and the panels it offers
   (`id`, `slot`, `order`). It draws nothing.
2. Each panel offered is a panel reference flagged `walled`, **on that daemon only**: a machine's plugin never shows on
   another machine's ferrets.
3. `PanelSlot` draws a walled panel as a sealed frame in its slot (`mount` mode); the height follows the content, between
   40 and 4 000 px, starting at 240.
4. The hook is `useSlotPanels(slot, daemon)`. The sample's panel is in `ferret.side`.
5. **Where a walled panel may be drawn** (`slotOpenToFetched`, `loading/claims.ts`). A shell slot (`ferret.side`, `settings` …) is open. A slot a plugin offers is named `<plugin>.<name>` and is that plugin's own place: it is **closed** when the owner is a security-path plugin (`vault.input-code`, `access.device-note` — the screens that take a code or a passkey) or any plugin this app ships, so sealed code never draws where a person is asked for something that matters. A slot of the fetched plugin's own is open.
6. **A layout's explicit list wins.** A slot a layout names shows exactly what it lists (`planFrame`). A fetched panel joins a named slot only when the list names it by its **qualified** name (`plugin.id`, never a bare id a built-in panel could share), in the list's order; the built-in layouts name every `ferret.side` panel, so a fetched panel shows there after `fy layout set panels.ferret.side <the list>,hello-panel.time`. One exception, for the side panels younger than a person's own list (`LATER_SIDE_PANELS`, today `rules`): a list written before them did not choose to leave them out, so they stand at "+" all the same until they are switched off in Settings › Layout, or with `fy layout set panels.ferret.side-off asks.rules`. A list that names 24 already, the most it may, gets one when it has room again. `checkLayout` lets a qualified name through (no compiled manifest declares it); it draws nothing where it does not resolve. A slot the layout does not name shows every open panel declared for it.
7. **A write from a frame is the person's own act only while a person is acting.** A `POST`/`PUT`/`PATCH`/`DELETE` from a walled frame asks the passkey as an `explicit` act while `personActing()` is true; otherwise it is a background request that opens no prompt (its step-up refusal is its answer), so a hidden `describe` frame can never raise one. "A person is acting" is the browser's `navigator.userActivation`, which is **page-wide**: a press anywhere on the page opens the window for a frame's write too, not only a press inside that frame (a declared residual, [security/plugins-from-a-daemon.md](security/plugins-from-a-daemon.md)).

Describing runs the half's `build`, so the half's code runs twice per page: once hidden, once per drawn panel.

## Live swap

| Event                                                | What the app does                                                                                 |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| The daemon says its list changed                     | Read, verify and resolve again; replace the snapshot in place. Nothing else reloads.              |
| A half's hash did not change                         | Its frame stays, and so does what it described.                                                   |
| A half's hash changed (a new, approved version)      | The frame is replaced (new key, new frame, a fresh chance); the half's description is read again. |
| The plugin is no longer `running`                    | Its panels go; the daemon's client stops letting it send or hear.                                 |
| The daemon is unpaired or its connection is replaced | The loader stops and every fetched half of that daemon stops running.                             |
| The list is refused                                  | Every fetched half of that daemon stops running, with one sentence saying why.                    |

Every update of an added plugin needs the **owner's yes** (an agenda ask and a passkey step-up; a ferret cannot approve it).
That is the daemon's half of this ([code-plugins.md § Approval](code-plugins.md#approval)). The app loads a new hash only
once the daemon lists it as running.

## Failure behaviour

| What fails                                                                                               | What the person sees                                                                                    | What runs                   |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------- |
| The list cannot be read                                                                                  | Nothing new; what was loaded stays                                                                      | as before                   |
| The list is refused                                                                                      | One sentence naming why                                                                                 | nothing from that daemon    |
| The half is not the signed hash, too large, not text                                                     | "The client half the daemon sent is not the one it signed. It was not loaded." (or its sibling)         | nothing                     |
| The security-path or in-tree hash is not the app's                                                       | "This daemon runs a version of this plugin that this app does not have. Update the app."                | nothing                     |
| The shell does not announce itself within 10 s                                                           | "<id> stopped working on this screen."                                                                  | frame removed               |
| A hidden describe frame says nothing about its half within 10 s of the shell being up                    | The plugin's row: "Its screen could not start: The client half did not say what it offers in time."     | frame, gate and port closed |
| The half throws, fails to build, or has no such panel                                                    | The same line                                                                                           | frame removed               |
| A drawn panel sends no heartbeat for 30 s **while the page is visible**                                  | The same line                                                                                           | frame removed               |
| The frame loads a second time (a navigation)                                                             | The same line                                                                                           | frame removed               |
| A part of the app itself cannot get its file (a page left open over two updates, a part it never opened) | "<title> did not load." and one button, "Reload to open this", which brings the page the computer is on | that part only              |
| A walled panel is drawn for a plugin not running here                                                    | "This plugin is not running on this machine."                                                           | nothing                     |

A failed frame is not retried until the half's hash changes.

## Declared gaps

Said plainly, because a frame is a speed bump to some things and a wall to others.

1. **The signed-release guarantee covers the app origin only.** A half fetched from a daemon runs **outside** it, in a walled
   frame, trusted by the daemon's signature and the owner's approval. See [pwa-release-signing.md](pwa-release-signing.md#plugins-a-daemon-serves)
   and [security/plugins-from-a-daemon.md](security/plugins-from-a-daemon.md).
2. **A frame can still leak what it was shown.** Script in an opaque frame can navigate itself, prerender and open WebRTC
   ([hypermedia.md](hypermedia.md#what-the-frame-does-not-close)). The parent tears the frame down on a second `load`; deleting the
   `RTCPeerConnection` constructors is a speed bump, not a boundary. A malicious approved half can send out what its own
   panel was shown or handed.
3. **Watchdogs bound wall-clock only.** There is no CPU or memory quota. A half can spin a core until the stall guard (visible
   page, no heartbeat) or the page closes.
4. **A half that bundles its own React** can draw only hook-free components.
5. **The frame admits `blob:` scripts** (the half is imported from one). Everything else is the MCP-app policy.
6. **In-tree client bytes are not served yet** by the daemon ([code-plugins.md](code-plugins.md#declared-gaps)). A built-in whose hash the app lacks says "Update the app."
7. **The caps and refusals are fixed.** 32 requests in flight, 16 events, 1 MiB of body, the sentences above. No setting
   changes them.
8. **A client half can see everything its view shows.** It reads its own panel's input and every answer its own routes give.
   That is the reason approval, not the frame, is what you rely on.
9. **There is ONE Settings › General › Plugins page, the kernel's** (`core/kernel/app/plugins/plugins-settings.tsx`): the switches, what waits for a restart or a yes, and "Always on" (the parts that cannot be turned off, folded, no switch). Plugin Host fills two slots of it from its app half (`plugins/plugin-host/app/index.ts`, panels `added-by-you` in `plugins.more` and `list-notice` in `plugins.notice`): "Added by you" (each added plugin by name with its state in words, and Approve — which opens the agenda ask, never a second way to say yes —, Logs and Remove, which asks first and says what is deleted; its details hold the version, where its screens run from and the reason) and the notice at the top (a list this app did not trust, an old list it kept, a parked plugin). With Plugin Host off both draw nothing and the switches work. What the app knows of each plugin (`usePluginFacts`, `loading/plugin-facts.ts`) comes from the same signed list the panels draw from. The old Machine › Plugins tab and its read-only list are gone; its address `/d/<daemon>/settings/plugin-host/plugins` opens this page through `MOVED_SETTINGS_TABS` in the shell (`shell/settings-tab.ts`), so it holds from a saved link, from Back, and with Plugin Host off.
10. **The newest `signedAt` is kept for the page's life, not across a reload.** A daemon that replayed an old list to a freshly loaded page would be believed once; nothing durable records the newest.
11. **A frame has no web font.** It is denied every subresource, so it cannot load the app's font files: it draws in the family the parent names if the device has it, else the device's system font.
