# Added plugins (Plugin Host)

Plugin Host (`packages/plugins/plugin-host`) runs the plugins an owner **adds**, beside the ones built in. An added plugin is a
folder, `$FY_HOME/plugins/<id>/`, that an owner or a ferret edits. What runs is never the folder: it is a **copy the owner
approved**, stored by the hash of its files. This page is the contract; the design is the Registry design site
(`ferretry-registry.pages.dev/code-plugins/`).

## The principle everything here holds to

> **The BUILT FILES are what is hashed, recorded as approved, run and served, byte for byte, across restarts. At the owner's yes a
> sealed child builds each half of the approved copy into one file, and the build's own list of inputs may name only files inside
> the copy. What a built file does once it runs is NOT bounded by anything here.**

> **Approving a plugin trusts its author with your user's rights: Ferretry checks what it can see before it runs, but that check is best-effort, not a jail. A real boundary needs OS limits or a jail, and neither is built yet.**

That sentence is the one boundary claim, and it is the same word for word on the approval screen (`PLUGIN_TRUST_SENTENCE` in the
plugin's `contract/`), here and in [security.md](security.md#what-this-does-not-protect); `tests/unit/boundary-docs.test.ts` fails
when either page stops quoting it. Two checks sit in front of it, and they differ in kind:

- **Exact:** the build's own list of the files it read (`--metafile`). A file outside the copy, or a non-code file loaded as code,
  discards the build. This is Bun's own answer, not a pattern.
- **Best effort:** a list of SPELLINGS read off the built daemon file (below). A closed list of the ways a JavaScript program can
  load or run code is **impossible**: reflection reaches the same things under names no list holds, and a program can start the
  same Bun on any file it can write. The list catches accidents and gives the review something to say; it is never a promise
  that a plugin without a red flag loads nothing. No red flag means no run-time loading was DETECTED.

Source-text checks (a macro import, an import that leaves the folder, config that moves where imports resolve) are **advice
shown on the review screen, never a gate**: a spelling can get past any pattern, and nothing depends on that. What the build
read, not what the source says, decides. Each seam states this in code and is tested for it:

- **Review** (`lib/source-checks.ts`, `lib/diff.ts`): the owner must be able to READ what they approve. Two things are
  refused with a sentence before the owner is asked, and shown as the reason instead of a diff: facts about reading, each answered
  exactly (no guess at what code means) — a file Bun could load that the diff could not show (not UTF-8, outside a short list of
  image and font types), an invisible or direction-changing character in code, a file name or a manifest string, **a line break
  JavaScript reads and a diff does not show** (U+2028, U+2029, U+0085 or a lone CR, in any file read as text: CRLF is fine),
  a code or config line longer than 2 000 characters (every extension Bun loads as code — `.ts`, `.json`, `.toml`, in any
  case), a `bunfig.toml` in any letter case, a `tsconfig`/`jsconfig` that `extends` another file, or more than 50 000 lines of text.
  A `manifest.ts` over 64 KiB is refused before it is read. Everything pattern-based is **advice**
  in a "Worth a look" section: a macro import or a file loaded as code by its import attribute (`with { type: 'ts' }`), an import
  that leaves the folder or names an absolute path, a `tsconfig`/`jsconfig` (the build ignores it), an environment file.
  Every pass is linear, no line it runs on is over 2 000 characters, and a large folder is read in slices of 256 KiB with the
  main loop given back between them (a 1 MiB line of the pattern that took the old check minutes is refused in milliseconds).
  In a diff, invisible characters are written out (`\u{202E}`).
- **Approve** (`PluginHost.approve` → `#bring`, `#halfOf`): the bytes that were hashed are the bytes copied. **Each half is built
  once** from that copy by `bun build --target=browser|bun --no-macros --no-install --no-env-file --metafile --tsconfig-override` in a
  sealed child, with the copy as its working directory. `--tsconfig-override` names a file the daemon writes beside the copy
  (`{}`): **no `tsconfig.json` or `jsconfig.json` of the plugin, and nothing it `extends`, is read by the build**, so a file outside
  the approved bytes cannot shape what is built (`paths` aliases and `jsxFactory` settings in a plugin's tsconfig do not apply). The metafile (`lib/build-check.ts`) must name **only files inside the copy** and may give a
  `format` (loaded as code) **only to a code file** (`.[cm]?[jt]sx?`, `.json`, `.toml`): a `daemon/logo.png` full of JavaScript imported
  `with { type: 'ts' }` runs as code and is refused, in both halves.

  **The built daemon file is read too, best effort** (`outputProblem`, on the file Bun wrote, after Bun normalised comments, escapes and
  `['require']`). The metafile lists only what the build resolved; a load Bun leaves for run time is in the OUTPUT. Three kinds of
  thing are looked for:
  1. **Always refused, declaration or not:** Bun's own import scan of the output lists anything but a builtin (`bun:`, `node:`),
     or an import attribute (`with { type: … }`) is left.
  2. **Refused unless the manifest declares `loadsCodeAtRunTime: true`** — a spelling of loading or running code the build did not see:
     `import(x)`, `require(x)`, `import.meta.require(x)`, a literal load of anything that is not a builtin
     (`import.meta.require('../../editable/payload.ts')` would resolve from beside the built file), `new Worker` / `SharedWorker`
     or the name `Worker`, `eval`, `Function` / `new Function`, `Reflect.construct|get|apply`, `globalThis[…]`, a string given to a
     timer, `.dlopen` / `.loadExtension` on any receiver, `process.binding`, `WebAssembly`, `Bun.build` / `Bun.plugin`, and the
     builtins `vm`, `worker_threads`, `module`, `bun:ffi`. **The true aliases of those are rows too:** `__require` and `import.meta`
     used as a value or with a computed name (`import.meta["req"+"uire"]`), `getBuiltinModule`, `.constructor` / `constructor:`
     without a call (the way to `Function` and `AsyncFunction`).
  3. **Refused unless the manifest names `programs`** — a spelling of starting another program: `node:child_process`, `node:cluster`,
     `Bun.spawn`, `Bun.spawnSync`, `Bun.$`, a name imported from `bun`, or `Bun` held as a value. `loadsCodeAtRunTime` does not
     stand in for it: each declaration says what it allows, and each is its own red flag.

  A builtin named by its literal (`require('node:os')`) is not a load of anything unreviewed and is fine. The client half is a
  browser bundle that never runs in the daemon, so the output check is for the daemon half only.
  **What it cannot catch is listed, not hidden:** a name assembled at run time and looked up through reflection
  (`globalThis[["ev","al"].join("")]` through an alias of `globalThis`, `Object.getOwnPropertyDescriptor(<alias>, …)`), starting the same Bun on any file the
  plugin can write (`Bun.spawnSync([process.execPath, file])` through a spelling the list does not name), a Bun macro in a `Bun.build`
  of an editable file, `process.dlopen`, `bun:sqlite`'s `loadExtension` and `WebAssembly` reached by a name the list does not
  hold. Each of these was reproduced against real Bun, which is why this is best effort and a plugin that gets past it is a gap
  in the list, not a broken promise.
  **`loadsCodeAtRunTime: true`** and **`programs`** are the plugin's own declarations that it needs one of those: the build then
  keeps it, and the review (the ask, `GET …/review`, `fy plugin inspect`, the row) says in plain words, in red, _"This plugin can
  load and run code at run time that you did not review."_ or _"This plugin can start programs on your machine with your rights."_
  The built bytes are kept beside the copy, named by its hash
  (`plugins/<id>/<hash>.client.js`, `<hash>.daemon.js`), and **their hashes are recorded with the approval** (`clientHash`,
  `daemonHash`) as soon as the build succeeds, so an approved version that never proved itself is still served and run from
  stored files, never rebuilt.

- **Run** (`BunLauncher`): the process is started on **the built `<hash>.daemon.js` and nothing else**, inside the approved copy's
  folder (so no `bunfig.toml` or `.env` is read from anywhere else; the process also gets `--no-env-file`, `--no-macros`, `--no-install` and no
  `--preload`). The built file is the whole program: the output check above refuses a load of a file by name unless the manifest declared
  `loadsCodeAtRunTime` (best effort, not a boundary), and the approved copy it runs in is **read-only** (files `0400`, folders `0500`, the built
  files `0400`), so a relative load can only reach approved bytes and an accidental write fails. Read-only is not a jail (the process
  is the owner and can `chmod`); a copy changed anyway no longer hashes to its name, which is checked at every boot.
- **Serve** (`PluginHost.clientHalf`): after a restart the kept built files are read back and used **only if each hashes to what
  was recorded**. There is no second build: a file that does not match, or is gone, is refused, the half is not run or served and
  the row says why. A half that was approved but never built (its build failed) is not built at a restart either; the owner
  approves the same bytes again to build it (the same version is only refused when it is already ready).
- **Keep** (`PluginHost.#pruneCopies`): what is deleted is decided from the **approval record** (the owner's latest yes and the
  version that proved itself), never from memory, and only after a version came ready. A boot where both starts fail deletes nothing.

## One plugin system

Built-in and added plugins share ONE manifest format: `manifest.ts` with `definePlugin` from `@ferretry/kernel/manifest`, the
same hook points and the same client loading path. The two differences are where a plugin comes from and which process its
daemon half runs in (built in: the daemon; added: its own process). Core and security-path plugins can never be replaced, and
an added plugin cannot take a built-in id.

`Manifest` gained five optional fields, used by added plugins and free for built-in ones: `author`, `describe`,
`whatChanged`, `osLimits` (default false), `loadsCodeAtRunTime` (default false) and `programs` (programs it may start; naming any is a red flag and lets the build keep `Bun.spawn` and `child_process`). `plugin.yaml` is **generated** from the manifest after every
approval (a listing for the registry, written next to the folder, left out of the hash); it is never hand-written.

Two more optional fields belong to **built-in** plugins only, because only they can be in simple mode's fixed chat set ([simple-mode.md](simple-mode.md)): `chatSet: true` keeps the plugin on when simple mode turns every other plugin off, and `simpleModeUi: 'hidden'` (with `chatSet`) leaves its **UI** out of the app on a machine in simple mode: every screen, panel, settings tab and renderer its manifest's `ui` section declares, while its daemon half, its routes and the shell parts its app half gives the app (the carriers, the pairing walk) are untouched. The daemon says it booted in simple mode on `GET /v1/plugins` (`simpleMode: true`), and the app's one listing of what a person is offered (`ShellRuntime.listedSurfaces`) does the leaving out. An added plugin's manifest is read for its known fields only, so neither means anything there: an added plugin is never in the chat set.

## The folder

```text
$FY_HOME/plugins/<id>/
  manifest.ts        the manifest, read as DATA (see below)
  daemon/index.ts    optional: the daemon half
  app/index.ts       optional: the client half
  plugin.yaml        generated; do not edit
```

`fy plugin new <id> [--daemon|--client|--both]` writes a starter. It runs nothing. The other verbs are `fy plugin ls`, `inspect <id> [--diff]`, `logs <id>` and `rm <id>` (`inspect`, not `show`: the shell's own `fy plugin show` describes a built-in plugin, and a verb a plugin declares that the shell already has is left out). Limits: 200 files, 1 MiB a file, 8 MiB
in all; plain files only (a link or special file makes the folder unreviewable), and `node_modules`, `.git` and similar are
skipped. The hash is SHA-256 over every file's path and bytes, framed so bytes cannot move between files; `plugin.yaml` is
excluded. Besides, a folder may hold at most 50 000 lines of text and no file that is not UTF-8 text except an image or a font (`png`,
`jpg`, `gif`, `webp`, `ico`, `woff`, `woff2`, `ttf`): Bun loads json, toml, yaml, txt, html and css as well as code, and the diff can
only show text. See [the principle](#the-principle-everything-here-holds-to).

## The manifest is data

The daemon **never imports and never evaluates** `manifest.ts`, in itself or in a child: **nothing runs it at all.** The text is
split into tokens and read by a small reader (`daemon/lib/manifest-source.ts`) that knows one grammar: the SDK import, then
`export default definePlugin( … )`, where a value is a string, a number, `true`, `false`, `null`, an object, an array, or a call
of one of the SDK's own builders (`route`, `verb`, `panel`, `settingsTab`, `screen`, `tool`, `renderer`, `appAction`, `cap`,
`audit`), imported from `@ferretry/kernel/manifest` or `@ferretry/core-gate/contract`. The reader **builds the manifest from
what it reads** (the builders are restated there as plain functions over plain data) and the result is checked with zod. An
identifier, member access, operator, spread, template substitution, second statement or other import is a refusal that names it.

Characters: outside strings and comments only ASCII is read, and a carriage return, U+2028, U+2029 or a control character is
refused **anywhere** in the file (JavaScript ends a `//` comment at those, and a reader that does not is a reader that
disagrees with the engine about what is a comment: that disagreement was the first version's hole, since removed by removing the
second reader). Non-ASCII text is fine inside a string or a comment (`author: 'José'`). Files use `\n` line ends.

A source file that names a Bun macro (`with { type: 'macro' }`) is **advice** on the review, not a refusal: a macro runs plugin code
while a bundle is made. The barriers are that every build runs in a sealed child with `--no-macros` (see
[The built files](#the-principle-everything-here-holds-to)), not that the review notices the spelling.

The manifest is refused when: its id is not the folder's name or is kebab-case-invalid; the id belongs to a built-in plugin or
to a core or security-path plugin (kernel, gate, vault, ferrets, mailbox, asks, access, connections, registry); it claims
`core`, or a kind only core and security-path plugins have (`carrier`, `session-mode`, `credential-provider`, `login`); a route
is outside `/v1/<id>/`, public, unlock-exempt or declared twice; it declares sockets or member routes, or `needs`, `uses`,
`provides` or `hooks` (they wire a plugin into the daemon's own process); `title`, `author` or `describe` is missing; or, on
every version after the first, `whatChanged` is missing. A refused manifest is shown to the owner as the reason, never as a
diff of something that cannot run, and cannot be approved.

## Approval

1. A save changes the folder's hash. A job looks every two seconds (cheap change mark first; an unchanged folder is not read
   again) and, for a hash that is neither the approved one nor one the owner rejected (rejections are remembered in this plugin's
   state file, so a restart does not ask about them again), raises **one standing agenda ask** for
   that plugin. The ask reads, top to bottom: **What changed** (the author's note), **Files changed** (`path +N −M`), who
   changed it (the ferret, when it wrote through Plugin Host's own routes; otherwise "not known"), where it hooks in, the
   programs it can start, the OS-limits request, what approving means, then the **full diff** against the approved version
   (every file in full for a first version). The author's note is shown as plain text in a code fence (the author's words can
   never be a heading or a list of the review itself), every other line of the plugin's own words is collapsed to one line, and a
   hook point's route is named by the method and path the proxy will really match, never by a key the route object carries.
   The diff is made once per folder from one edit script (the stat above it is counted from the same script), inside one
   1 M-cell matching budget for the whole folder; a rewrite too big for what is left of the budget is shown as the whole old file
   removed and the whole new file added. A worst-case folder at the line cap diffs in tens of milliseconds, on the daemon's main loop.
2. A newer save raises the same standing ask again, so there is never more than one ask per plugin and it always names the
   newest hash. Saving the folder back to the approved version withdraws the ask.
3. The owner's yes is `POST /v1/plugins/added/:id/approve` with `{ hash }`: the hash they read. The folder is read **again at
   that moment**; if it no longer hashes to what they read the answer is 409 and the watcher asks again. The bytes that were
   hashed are the bytes copied and run, so nothing can change between the check and the copy.
4. The route is `caller: 'person'` (a ferret is refused before any handler runs) and `fleet.configure`: a governed device must
   hold it and have **unlocked the machine with a passkey**, and when the owner turned on a per-act step-up it is asked here too.
   On top of that, **every approval needs its own fresh passkey, whatever the unlock settings** (act `approve-plugin`, owner
   ruling 2026-12-17): the route claims a proof bound to `<plugin id>@<the hash they read>` and answers `403
grant_step_up_required` naming the act without one. It is asked of every caller (the machine's admin token included), so a
   machine with the unlock off still asks, and a proof for one version approves that version of that plugin and nothing else.
   There is no `fy plugin approve`, deliberately.

### Why `fleet.configure` and not a new capability

Gate's capability list is closed (`CAPABILITY_NAMES`) and every grant surface, every device record and the grants page list
it. A tenth capability would touch all of them for one act. Approving a plugin is the same kind of act as defining a login, a
profile or a runtime (it decides what code a ferret runs and with which secrets), so it sits behind the same wall. A device
limited to `fleet.use` can read the list and the review but cannot approve.

The reject (`/reject`) and remove (`DELETE /v1/plugins/added/:id`) routes are the same standing. A reject is remembered in the
plugin's state file (the last 20 hashes per plugin), until the folder is saved back to the approved version, a version is
approved, or the plugin is removed. `fy plugin rm` stops the process, forgets the approval, the refusals and the copies,
deletes the folder and withdraws the ask. A raise that fails (the agenda is unreachable) is made again on the next pass: the
folder is not counted as seen until the owner HAS been asked.

### Approved is not running

Three facts are kept apart. **Approved** is the owner's latest yes, recorded at once. **Running** is the version whose daemon half
serves and whose client half the list names; it is committed **only after the new version is proven** (both halves built and
checked, its process said `ready`). **Proven** is what is written next to the approval (`running: { version, hash, clientHash,
daemonHash }`) when that happens, so a restart knows which version has actually run. Until a new version is proven the previous version, its copy on
disk (a crash restarts it from there), its kept client file, its manifest, its routes and its client hash are what the proxy, the
signed list and the row use; copies are pruned only after a switch succeeded.

A new version that fails leaves the old one running **whole** (a client half that does not build stops the switch too) with the
cause on the row ("version 1.1.0 was approved but did not start: …; version 1.0.0 keeps running").

**After a daemon restart** the proven version starts FIRST, from its own copy and its own kept built files; then the approved
version, when it is a different one, is tried as an ordinary reload beside it. So a version approved but never proven cannot take the
place of one that ran: v1 running, v2 approved but failing, restart → v1 runs again and the row still says why v2 did not. When
nothing has proven itself yet, the approved version is simply tried, and a failure is a stopped row with the cause.

## Own process

A daemon half runs as **its own Bun process** (`kernel.spawn.start`, never a worker thread). The host rereads approval and checks
the **built daemon file** (`<hash>.daemon.js`) against its recorded hash before releasing a private byte snapshot. Bun runs the
daemon's embedded host program directly with `--eval`, never a runner read from disk, in an empty daemon-owned working folder.
Explicit `--config=/dev/null`, `--tsconfig-override=/dev/null` and `--no-env-file` disable implicit bunfig, preload, tsconfig and
dotenv loading from that folder and its ancestors. The entry imports through a data URL containing only the checked snapshot;
it has no filesystem identity and cannot fall back to an entry on disk. Static dependencies are bundled. Files the plugin
loads itself at run time are **outside this snapshot guarantee**; relative module paths no longer name the approved copy.
Everything still runs as the **same operating-system user**: daemon-owned folders and read-only modes are not a boundary
against another program with that user's rights (see [Declared gaps](#declared-gaps)). It leads its own process
group, sees only the sealed environment (`PATH`, `HOME`, …: no credential the daemon holds), and speaks **JSON lines over
stdio** behind a `PluginChannel` port, so it can move to the process bus (`docs/process-bus.md`) later. Its default export is
`{ routes: { 'GET /v1/<id>/x': handler } }`; a handler gets `{ method, path, query, params, headers, body, json() }` and
answers `{ status?, headers?, json? | text? }`. Its console is its log (`fy plugin logs <id>`, the last 500 lines).

- **Live reload.** An approved new version starts **beside** the old one; only when it says `ready` (within 10 s) is it switched in and
  the old one stopped (3 s to end, then killed). A version that fails to start leaves the old one running, with the error on the
  row and no crash counted (see [Approved is not running](#approved-is-not-running)).
  If the proven child dies while a replacement waits and that replacement fails, the retained proven launch specification
  is retried through the same durable approval and byte-snapshot gate, including publication of its routes and client bytes.
- **Crashes.** A process that ends by itself restarts after a second. The third end in ten minutes **parks** the plugin with a
  sentence and a `plugin.parked` audit entry; it stays parked until the owner approves a newer version or removes it.
- **Held on purpose.** A registry can hold a plugin whose publisher withdrew it or whom the owner blocked ([Pulled items](registry.md#pulled-items-rg-16)).
  A hold is durable (`plugin-host/holds.json`), is shown as `parked` with its reason, and is **not** cleared by an approval: the
  plugin does not start, at boot or after an approval, until the hold is released or the plugin is removed.
- **At boot** every copy that will start (the proven one, then the approved one) is read back and must still hash to its name, hold
  no link and pass the review; one that does not is **never run** and the row says so. Each kept built file must hash to what was
  recorded, or that half is not run or served. Order and the reload semantics: [Approved is not running](#approved-is-not-running).

### Routes

The kernel's route table is fixed at boot, so an added plugin's routes cannot be added to it. Five catch-all routes
(`GET|POST|PUT|PATCH|DELETE /v1/:pluginId/*rest`) take every call no built-in route answers. A call goes to an added plugin only
when the **approved manifest declared that exact route** (same method, same path shape); anything else is 404. Only describing
headers cross to the plugin (`accept`, `content-type`, `if-none-match`, `if-match`, `range`, `accept-language`): never a
credential, cookie or token. The plugin may set `content-type`, `etag`, `cache-control`, `content-disposition` and
`last-modified` on its answer, nothing else.

An added plugin's id can never be the first segment of a route the daemon itself serves (`pair`, `sessions`, `audit`, `plugins`, …):
the list is read from the one table the dispatcher matches against PLUS every route any compiled-in plugin declares, switched off or not
(`kernel.plugins.claimedSegments()`, not written out by hand: turning a built-in plugin off must not free its name),
a manifest or `fy plugin new` with such an id is refused, and the catch-all never forwards a call for one.

The catch-alls answer **404 for every id that is not a running added plugin that declared the route**, and they decide that
**before reading the request body** (a call that will be 404 never makes the daemon read up to 4 MiB). What they change for a
path no built-in route answers: it is governed by the catch-all's descriptor (a person at `operator` with `fleet.use` for GET,
`fleet.configure` for the write verbs) instead of the dispatcher's generic `authenticated` check, so a caller below that gets
that refusal rather than a 404; and a built-in path of the shape `/v1/<id>/<rest>` called with a verb it does not declare is
404 (it was 405 with an `Allow` header). Nothing in the repository relied on either.

## The signed list

`GET /v1/plugins/list` is one list for built-in AND added plugins (`GET /v1/plugins` stays the kernel's contract-hash
inventory). It is `{ daemonId, signedAt, entries, publicKey, signature }`: the entries are
`{ id, version, origin: 'in-tree'|'added', core, chatSet, state: 'running'|'pending-approval'|'parked'|'stopped', reason?, client?: { hash, url } }`,
`signature` is Ed25519 (base64url) over `ferretry-plugin-list-v1 ‖ 0x00 ‖ SHA-256(canonical)` where `canonical` is the RFC 8785
form of `{ daemonId, signedAt, entries }`, and `publicKey` is the identity's SPKI (base64url). It reuses the registry signer
(`kernel.signer.signRegistry`, kind `plugin-list`); the kernel lets only Plugin Host ask for that kind, and Plugin Host for
nothing else. `chatSet` is always false until the wave that owns it. Each entry's `version` and `client` are the **running**
version's (see [Approved is not running](#approved-is-not-running)).

**`publicKey` is NOT a trust anchor.** It travels with the list it signs, so anyone who could forge the list could forge the key
beside it. A client verifies against the **identity key it pinned when it paired** with this daemon: the SHA-256 of the SPKI
must equal the paired fingerprint (the same fingerprint the pairing QR carried), and only then is the signature checked with that
key. A client that verified against `publicKey` alone would accept any list from anyone. `publicKey` is there so a client
that already holds the pinned key can tell at once whether it is looking at the same one.

`GET /v1/plugins/<id>/client/<hash>.js` is that client half as **one browser file**, immutable cache headers. For an added
plugin it is built **once, at the approval**, by a **sealed child process** (`bun build --no-macros --no-env-file --target=browser --format=esm`,
60 s, 8 MiB, no install) on the approved copy and the bytes read back, never inside the daemon, and served from the kept file after any restart; 404 for any unapproved or unknown hash and **never** for a
security-path plugin. A built-in plugin's entry carries the hash of its client half as compiled into this release (the
generator, `scripts/gen/lib/client-hashes.ts`, writes it), so an app that holds that hash uses it at once.
`PluginListChanged` (`plugin-host.list-changed`) is published whenever the list changes.

**The client-capability descriptor.** The list this daemon sends does NOT carry it any more: no app code read it, and it was about four fifths of the list's bytes, fetched on every app open and every reconnect. The field stays optional in the schema (a list from an older daemon is still read), the kernel's own inventory still describes every package, and the piece that first needs it asks for it separately. What follows is what an entry carried: a built-in entry may also carry `bridges: { consumes, routes, sockets, events }`: what the
**running** version of that package declares in its own manifest, and the ids of the packages whose contracts it consumes. An app
built before that version has no manifest for it; because `bridges` is inside the signed document, the app can open exactly those
declared bridges to the fetched half. A half's authority is its own package's keys plus those of every id in `consumes`, each read
from that id's entry; an id with no `bridges` means none at all. It grants nothing on the daemon, which still checks the device's
grants on every call. An added plugin never carries it: its calls stay under its own `/v1/<id>/` prefix.

## Security log

`plugin.approved`, `plugin.rejected`, `plugin.removed` (each route's own record) and `plugin.parked` (written by Plugin Host)
are in [audit.md](audit.md): plugin ids only, never source.

## What an added plugin may do, and what nobody checks

This section is the trust summary. Each line says **built** (on the base today) or **planned** (designed, not on the base), and
names the section that owns the detail. The one boundary claim is [the principle](#the-principle-everything-here-holds-to); nothing
below widens it.

### What it may do

| It may…                                                           | State                                                                      | Detail                                              |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------- |
| Run a daemon half as its own Bun process, with the owner's rights | built                                                                      | [Own process](#own-process)                         |
| Answer the routes its approved manifest declared, and no others   | built                                                                      | [Routes](#routes)                                   |
| Offer a client half, served by hash and signed in the plugin list | built (the daemon side; the app screens that draw it are the app plugin's) | [The signed list](#the-signed-list)                 |
| Be reloaded live; a failed version leaves the old one running     | built                                                                      | [Approved is not running](#approved-is-not-running) |
| Add `fy x-<id> …` commands, ferret tools and background jobs      | **planned** (bridges, below)                                               | [Bridges and jobs](#bridges-and-jobs-planned)       |
| Be limited by the OS (memory cap, only the folders it names)      | **planned**, off unless the owner turns it on for that plugin              | [OS limits](#os-limits-planned-and-off-by-default)  |

### Approvals

- **Every version needs the owner's yes before it loads**, whoever wrote it, a ferret included. The first load and every update wait;
  until then the last approved version keeps running (built).
- **Each yes needs its own fresh passkey**, bound to `<plugin id>@<hash>`, whatever the unlock settings; a ferret is refused before
  any handler runs and there is no `fy plugin approve` (built; [Approval](#approval)).
- The owner reads **What changed**, the files, the hook points, the programs it may start, the OS-limits request and the diff
  first. The ask on the agenda may cut a long diff short; `fy plugin inspect <id> --diff` shows all of it. The approval screen
  itself is not built yet ([Declared gaps](#declared-gaps)).
- A save that is not approved changes nothing that runs. `fy plugin rm` forgets the approval, the refusals and the copies (built).

### Bridges and jobs (planned)

None of this is on the base yet: it is drafted and held, so treat it as the contract the code must meet, and correct this section
the day it lands.

- **What an approved running plugin may declare, as data only** (its manifest is read, never run): commands whose first word is
  `x-<id>`, ferret tools whose names start `<id>_`, and background jobs (`{ id, everyMs }`, one second to one day). An added
  command cannot alias or replace a built-in one, and a tool name another running plugin holds is refused.
- **Bridges are fixed, not added.** Added plugins do not get routes, tools or verbs of their own in the daemon's tables. The
  daemon gains **two fixed routes** (`GET /v1/plugins/commands`, `POST /v1/plugins/added/:id/command`) and **two fixed tools**
  (`plugin_tools_list`, `plugin_tool_call`) that pass an approved plugin's declared name through to its child. The names are data;
  they never become a new unguarded entry point.
- **The governance is fixed too, and a plugin cannot loosen it:** a person or device at `authenticated` holding `fleet.use`, an
  audit record `plugin.hook`, and the `secrets` guard. A ferret reaches a plugin tool only through the ordinary tool door.
- **Approval is rechecked on every call, jobs included.** Before each command, tool call or job tick the supervisor re-reads the
  durable approval for that hash and checks that the child is still the running process. A removed, replaced or no-longer-approved
  version is refused, and its job timers are cancelled with it.
- **A job never overlaps itself** (a second tick while one runs is refused), and a failing job is logged and tried again on its
  schedule. A crash still parks the plugin after three in ten minutes.

### OS limits (planned, and off by default)

- Today `osLimits` is a manifest field the owner sees on the ask, and **it is enforced nowhere** (built: recorded; planned: the
  enforcement).
- The design: limits are **off by default** and are switched on **per plugin** by the owner (owner decision, 16 Dec). On, a plugin
  would get a memory cap and see only the folders it declares, through cgroups and namespaces. Off, a plugin is a normal process
  of the daemon's user, as it is now.
- Until it is built, **do not read the field as a promise.** When it is built, this page says which platforms enforce it and what a
  platform that cannot says on the ask.

### What is NOT protected

The same list as [Declared gaps](#declared-gaps) and [security.md](security.md#what-this-does-not-protect), said short:

- **No jail.** An approved daemon half can read any file the owner can, **the secret store's files included**. "Use, never read"
  is a promise about Ferretry's own tools, commands and API: none of them returns a secret value. It does not stop an added daemon
  plugin, or a ferret with a shell that runs as the owner, from reading the store's files directly.
- **A client half sees what its panel shows**, and can leak it.
- **The source checks are advice.** A plugin that gets past the list of spellings is a gap in the list. The exact check is the
  build's own list of inputs, and it bounds what is **built**, never what the built file does when it runs.
- **Approval is not a boundary against a ferret that can write to `$FY_HOME` from a shell.** Boot checks the approved source copy
  and the recorded hashes of the built files, but those records are files the owner can write: a ferret that writes a record and
  matching files is believed at the next boot. Running ferrets as another user or in a jail is the only fix, and is not built.
- **Limits do not bound a plugin that is not on yet**, and the bridges (planned) do not bound what an approved plugin does with the
  rights it already has. They only make sure a call reaches an approved, running version.

## Hooks: where they are shown today

A plugin may register menu rows and text changes for any target the contract names. The app draws them only where a call site exists;
a registration for any other target is accepted and shown nowhere, and Settings › Plugins says so on that plugin's row ("not shown
anywhere yet"). `packages/app/src/hooks/wired.ts` is the one list.

| Hook            | Target                                                 | Shown today | Where                                                                              |
| --------------- | ------------------------------------------------------ | ----------- | ---------------------------------------------------------------------------------- |
| menu row        | `ferret`                                               | yes         | the ferret's Actions menu and its row menu, under the app's "From plugins" heading |
| menu row        | `task`, `ask`, `page`, `terminal`, `project`, `daemon` | no          | no menu of that kind exists yet                                                    |
| text change     | `ferret-message`                                       | yes         | the prose of a finished assistant message that has been on screen                  |
| text change     | `agenda-text`                                          | yes         | a notice's description (open or closed), no other kind of ask                      |
| text change     | `terminal-output`                                      | no          | needs its own design (the terminal draws coloured runs)                            |
| overlay, layout | home machine only                                      | yes         | see the home machine contract                                                      |

A plugin's text change never changes what is stored or copied (a copy of the drawing puts the original on the clipboard), is never
applied to approval text, never reaches code, a link's address or a part (`fy-render` included), and is never run on a message still
arriving or on a row nobody has scrolled to. A message or notice a plugin changed carries ONE line under its prose, drawn by the app ("Changed by notes", "Changed by notes and emoji", "Changed by notes and 2 more"), never inside a sentence; it is named only for a plugin that really changed a run, is not part of copied text, and takes no room while nothing changed.

## Declared gaps

- **A same-user program can change scope limits through systemd at any time.** The cap protects against a runaway plugin, not an attacker already running as the same user; that needs a root-owned scope, which Ferretry does not install.
- **No jail.** An approved daemon half runs with the owner's rights: it can read any file the owner can, **the secret store's
  files included**. Approving means trusting the code; the ask says so. A client half sees what the app shows it.
- **`osLimits` is recorded and enforced nowhere** in this build (a request for cgroups or namespaces is shown on the ask).
- **`bun` must be on the daemon's `PATH`.** Added plugins need it for the daemon half and the client build; a missing one is
  a row with that sentence, not a crash. (The manifest needs no program: it is read, not run.)
- **Approval is not a boundary against a ferret that can write to `$FY_HOME` from a shell.** The approval record and the approved
  copies are files the daemon's own user owns, and a ferret runs as that user: with shell write access it can write an approval
  record naming a hash AND a matching copy, and the next daemon boot runs it, with no yes from anyone. What approval gates is
  the **folder** a ferret edits and the routes it can reach; it does not make `$FY_HOME` tamper-proof, and a ferret with a shell
  has that user's rights anyway (it can read the secret store's files too). Boot proves only that a copy still hashes to the
  hash the record names, which catches accident and a changed copy, not an author of both. Running ferrets under another user
  or inside a jail is the only fix, and is not built.
- **The source checks are advice; the build is the barrier.** A macro import, an import that leaves the folder, a redirecting
  `tsconfig` or an escape is noticed by pattern and shown on the review, and a spelling can get past it (a comment between `from` and
  the path, a commented `paths` key, an escaped key). Nothing depends on that: **a build that read any file outside the approved
  copy, or loaded a file that is not a code file as code, is discarded** (the bundler's own `--metafile` list is the judge, for both
  halves), the build child is sealed, and the pinned Bun also refuses macros (`--no-macros`). A bare package name is found by Bun's
  ordinary lookup, which also reaches above the copy: any such file is outside the copy and refuses the build.
- **A built daemon half is not jailed at run time; the output check is lexical and best effort.** It looks for the spellings
  listed under "Approve" above and refuses them unless the manifest declares `loadsCodeAtRunTime` or names `programs`. It cannot be
  complete: a closed list of the ways to load or run code is impossible. Reproduced against real Bun and NOT caught by any list:
  names built at run time and reached by reflection, starting the same Bun on a file the plugin writes, a macro through
  `Bun.build` of an editable file, `process.dlopen`, `loadExtension`, and `WebAssembly` by an unlisted name. The process is the owner and
  can reach any file the owner can. Approving trusts the plugin's AUTHOR; a real boundary needs the OS limits switch
  (cgroups and namespaces, not built) or a jail. A plugin that gets past the list is a gap in the list, not a promise.
- **A client half can import only what the copy holds.** No package is installed (`--no-install`) and `node_modules` is not part
  of a folder, so a half that needs a package carries it as source.
- **Per-route governance is the catch-all's**, not the plugin's: a call is a person's at `operator`, `fleet.use` for GET and
  `fleet.configure` for the four write verbs. A plugin cannot declare itself more open.
- **`changedBy`** is known only for a folder written through `POST /v1/plugins/added`; a save made by hand, or by a ferret
  writing the files directly, says "not known".
- **Built-in client bytes are not embedded yet:** the list carries their hash and URL, but the daemon serves bytes only for
  added plugins (404 otherwise), until the release embeds them.
- **The approval screen is not built yet.** The `approve-plugin` passkey is claimed by the route; the app screen that asks it (the plugin list and the review sheet) is the next wave's, so today only a client that proves the act can approve.
- A `Manifest` that is not data (anything computed) cannot be an added plugin; the starter and every built-in manifest are
  data already. The reader restates the builders: a builder added to the SDK is not available to an added plugin until the
  reader learns it (it is refused by name until then).

## Signed registry installation

Plugin Host provides Registry's `plugin` part provider. Its strict payload is an id and a bounded list of
source files, as full UTF-8 text or canonical base64 for an accepted image or font, each with its byte
size. Both `check` and `prepare` use the host's existing source, manifest and review rules. Every text
file is shown in full; binary assets show their size, digest and exact base64 bytes. State, settings,
secrets, dotfiles and dependencies cannot travel in a plugin package.

A plugin part installs only on the whole machine, from a signed registry, always with a fresh passkey.
That install writes source to `$FY_HOME/plugins/<id>/` and approves nothing. The ordinary plugin
review and a separate owner passkey decide when the code may run. On update the approved copy keeps
running while the new source waits. Removing the install follows Plugin Host's own stop and revoke
path; a failed registry transaction restores the folder, approval and built copies.

Whole folders are staged under `.registry-stage/`, moved with the existing fenced root handle, and
never exposed as partial plugins. Plugin Host alone owns `plugin-sources`; that root permits rename
for staged replacements but does not permit creating links. At startup a backup with no destination
is restored before scanning; incomplete staging is removed. This is compensating rollback, not a
transaction with the registry ledger: a crash after the new folder lands but before the registry ledger
commits may leave an unapproved source folder. An exact retry recognizes that folder byte for byte and
records the install without writing the folder again. An extra, missing or changed file still refuses.
Nothing in that state grants code approval. Symbolic and hard links are refused. A local edit is never replaced
unless the owner chooses Replace my edits in the held registry review; later edits invalidate it.

A separate private origin file records only plugin id, publisher, item, version and digest before source lands.
It also precedes source restored by a failed uninstall. Editing a downloaded plugin keeps that origin. Every
removal road clears it; startup clears an origin only when both source and approval are absent. Registry receipts
are checked against this live ownership record. Removing in Settings › Plugins leaves a receipt marked “Removed
in Settings › Plugins”; uninstalling that receipt only forgets it and never touches a replacement local folder,
even one with identical bytes. Approval, adoption and removal share a per-plugin turn.

A conflicting folder during a swap keeps the original backup and refuses recovery instead of discarding it.
The backup is discarded only after the staged replacement is proven to have landed. Removal captures and
validates its source before runtime or approval cleanup, and deletes that captured folder; a new save at the
original name stays intact. Staging paths and backups must be plain directories, with the same strict file reader.
Every rename also checks its destination with lstat. A late link is removed without following it using
nonrecursive removal. A nonempty local folder that replaces that name is kept, and the original is restored
or retained as a safe backup. The operation refuses. Rename moves a leaf link, never its target; the
scanner already treats a top-level link as absent. This needs no broader kernel rename permission.
Startup origin cleanup and uninstall compensation take the same per-plugin mutation turn as installation.
If a local folder wins the restore comparison, compensation removes its temporary origin marker and keeps
that local folder, including when its bytes happen to match the removed installation.
The folder adapter reports placement before stage cleanup. A cleanup failure after placement keeps the
foreign origin, so restored registry code cannot become publishable as locally authored code.
