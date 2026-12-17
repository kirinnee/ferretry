# Added plugins (Plugin Host)

Plugin Host (`packages/plugins/plugin-host`) runs the plugins an owner **adds**, beside the ones built in. An added plugin is a
folder, `$FY_HOME/plugins/<id>/`, that an owner or a ferret edits. What runs is never the folder: it is a **copy the owner
approved**, stored by the hash of its files. This page is the contract; the design is the Registry design site
(`ferretry-registry.pages.dev/code-plugins/`).

## One plugin system

Built-in and added plugins share ONE manifest format: `manifest.ts` with `definePlugin` from `@ferretry/kernel/manifest`, the
same hook points and the same client loading path. The two differences are where a plugin comes from and which process its
daemon half runs in (built in: the daemon; added: its own process). Core and security-path plugins can never be replaced, and
an added plugin cannot take a built-in id.

`Manifest` gained five optional fields, used by added plugins and free for built-in ones: `author`, `describe`,
`whatChanged`, `osLimits` (default false) and `programs`. `plugin.yaml` is **generated** from the manifest after every
approval (a listing for the registry, written next to the folder, left out of the hash); it is never hand-written.

## The folder

```text
$FY_HOME/plugins/<id>/
  manifest.ts        the manifest, read as DATA (see below)
  daemon/index.ts    optional: the daemon half
  app/index.ts       optional: the client half
  plugin.yaml        generated; do not edit
```

`fy plugin new <id> [--daemon|--client|--both]` writes a starter. It runs nothing. Limits: 200 files, 1 MiB a file, 8 MiB
in all; plain files only (a link or special file makes the folder unreviewable), and `node_modules`, `.git` and similar are
skipped. The hash is SHA-256 over every file's path and bytes, framed so bytes cannot move between files; `plugin.yaml` is
excluded.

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

A save is also refused when a source file names a Bun macro (`with { type: 'macro' }`): a macro runs plugin code while a bundle
is made. This is the plain spelling, not a proof; the barrier is that the client build runs in a sealed child (see
[Own process](#own-process)).

The manifest is refused when: its id is not the folder's name or is kebab-case-invalid; the id belongs to a built-in plugin or
to a core or security-path plugin (kernel, gate, vault, ferrets, mailbox, asks, access, connections, catalogs); it claims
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
   (every file in full for a first version).
2. A newer save raises the same standing ask again, so there is never more than one ask per plugin and it always names the
   newest hash. Saving the folder back to the approved version withdraws the ask.
3. The owner's yes is `POST /v1/plugins/added/:id/approve` with `{ hash }`: the hash they read. The folder is read **again at
   that moment**; if it no longer hashes to what they read the answer is 409 and the watcher asks again. The bytes that were
   hashed are the bytes copied and run, so nothing can change between the check and the copy.
4. The route is `caller: 'person'` (a ferret is refused before any handler runs) and `fleet.configure`: a governed device must
   hold it and have **unlocked the machine with a passkey**, and when the owner turned on a per-act step-up it is asked here too.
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

Two facts are kept apart. **Approved** is the owner's yes, recorded at once (it is what a restart starts). **Running** is the
version whose daemon half serves and whose client half the list names; it is committed **only after the new version is proven**
(its client half built, its process said `ready`). Until then the previous version, its copy on disk (a crash restarts it from
there), its manifest, its routes and its client hash are what the proxy, the signed list and the row use; the previous copy is
removed only after the switch. A new version that fails leaves the old one running **whole** (a client half that does not build
stops the switch too) with the cause on the row ("version 1.1.0 was approved but did not start: …; version 1.0.0 keeps
running"). After a daemon restart the approved version is the one started; if it fails then, the row is stopped with the
cause.

## Own process

A daemon half runs as **its own Bun process** (`kernel.spawn.start`, never a worker thread), started on the approved copy's
`daemon/index.ts` through a small host program Plugin Host writes into its own state folder at start. It leads its own process
group, sees only the sealed environment (`PATH`, `HOME`, …: no credential the daemon holds), and speaks **JSON lines over
stdio** behind a `PluginChannel` port, so it can move to the process bus (`docs/process-bus.md`) later. Its default export is
`{ routes: { 'GET /v1/<id>/x': handler } }`; a handler gets `{ method, path, query, params, headers, body, json() }` and
answers `{ status?, headers?, json? | text? }`. Its console is its log (`fy plugin logs <id>`, the last 500 lines).

- **Live reload.** An approved new version starts **beside** the old one; only when it says `ready` (within 10 s) is it switched in and
  the old one stopped (3 s to end, then killed). A version that fails to start leaves the old one running, with the error on the
  row and no crash counted (see [Approved is not running](#approved-is-not-running)).
- **Crashes.** A process that ends by itself restarts after a second. The third end in ten minutes **parks** the plugin with a
  sentence and a `plugin.parked` audit entry; it stays parked until the owner approves a newer version or removes it.
- **At boot** every approved copy is read back and must still hash to its name; one that does not is **never run** and the row
  says so.

### Routes

The kernel's route table is fixed at boot, so an added plugin's routes cannot be added to it. Five catch-all routes
(`GET|POST|PUT|PATCH|DELETE /v1/:pluginId/*rest`) take every call no built-in route answers. A call goes to an added plugin only
when the **approved manifest declared that exact route** (same method, same path shape); anything else is 404. Only describing
headers cross to the plugin (`accept`, `content-type`, `if-none-match`, `if-match`, `range`, `accept-language`): never a
credential, cookie or token. The plugin may set `content-type`, `etag`, `cache-control`, `content-disposition` and
`last-modified` on its answer, nothing else.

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
form of `{ daemonId, signedAt, entries }`, and `publicKey` is the identity's SPKI (base64url). It reuses the catalog signer
(`kernel.signer.signCatalog`, kind `plugin-list`); the kernel lets only Plugin Host ask for that kind, and Plugin Host for
nothing else. `chatSet` is always false until the wave that owns it. Each entry's `version` and `client` are the **running**
version's (see [Approved is not running](#approved-is-not-running)).

**`publicKey` is NOT a trust anchor.** It travels with the list it signs, so anyone who could forge the list could forge the key
beside it. A client verifies against the **identity key it pinned when it paired** with this daemon: the SHA-256 of the SPKI
must equal the paired fingerprint (the same fingerprint the pairing QR carried), and only then is the signature checked with that
key. A client that verified against `publicKey` alone would accept any list from anyone. `publicKey` is there so a client
that already holds the pinned key can tell at once whether it is looking at the same one.

`GET /v1/plugins/<id>/client/<hash>.js` is that client half as **one browser file**, immutable cache headers. For an added
plugin it is built by a **sealed child process** (`bun build --no-macros --target=browser --format=esm`, 60 s, 8 MiB, no install)
on the approved copy and the bytes read back, never inside the daemon; 404 for any unapproved or unknown hash and **never** for a
security-path plugin. A built-in plugin's entry carries the hash of its client half as compiled into this release (the
generator, `scripts/gen/lib/client-hashes.ts`, writes it), so an app that holds that hash uses it at once.
`PluginListChanged` (`plugin-host.list-changed`) is published whenever the list changes.

## Security log

`plugin.approved`, `plugin.rejected`, `plugin.removed` (each route's own record) and `plugin.parked` (written by Plugin Host)
are in [audit.md](audit.md): plugin ids only, never source.

## Declared gaps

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
- **A macro refusal is a pattern, not a proof.** The build child is the barrier (a macro runs there, with the owner's rights, but
  neither in the daemon nor on its main loop); the pinned Bun also refuses macros when asked (`--no-macros`), and the review
  refuses the plain spelling.
- **Per-route governance is the catch-all's**, not the plugin's: a call is a person's at `operator`, `fleet.use` for GET and
  `fleet.configure` for the four write verbs. A plugin cannot declare itself more open.
- **`changedBy`** is known only for a folder written through `POST /v1/plugins/added`; a save made by hand, or by a ferret
  writing the files directly, says "not known".
- **Built-in client bytes are not embedded yet:** the list carries their hash and URL, but the daemon serves bytes only for
  added plugins (404 otherwise), until the release embeds them.
- **No dedicated per-act passkey** beyond the machine unlock and the owner's per-act step-up switch.
- A `Manifest` that is not data (anything computed) cannot be an added plugin; the starter and every built-in manifest are
  data already. The reader restates the builders: a builder added to the SDK is not available to an added plugin until the
  reader learns it (it is refused by name until then).
