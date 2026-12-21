# Registry: sharing skills and MCP setups, signed

## Package parts (RG-0 / RG-0b)

An item can carry a tool or code-plugin package alongside the existing skill and MCP forms.
[`RegistryPackageSchema`](../packages/plugins/registry/contract/items/package.ts) owns its source,
immutable pin, licence and bounded list of parts. A public source is explicitly unsigned by a person;
code plugins from public lists are refused. The existing signed-manifest and item-digest checks run
before any part provider is called. Protocol format literals and signing labels retain their existing
bytes when the feature is renamed.

Each part names a provider through the open `RegistryParts` hook (`registry.parts`). Adding a provider
key does not add another branch to the transaction. Providers parse their own JSON payload and
prepare a complete review plus a destination fingerprint without writing anything. Apply re-resolves
every provider and prepares every destination again; a changed provider, review or fingerprint needs
a new review. The caller binds secret **names** through the existing picker; values never enter this
contract. Registered project and runtime targets are read independently of Skills and MCP being on.

The transaction records the rollback operation **before** calling each part's apply. A failed part,
an invalid receipt or a failed install-ledger write restores all attempted parts in reverse order,
including a part that threw after a partial write. Providers must restore the exact prior state and
make rollback idempotent. A rollback failure is reported together with the original failure; the
transaction still tries every other rollback. This is compensating rollback, not an OS transaction:
intermediate writes can be visible, and a provider that cannot restore its own bytes cannot promise
all-or-nothing installation.

Successful installs persist one record with every provider's JSON removal receipt. Updates remove
stale parts within the same transaction, and removal forgets the install only after every part is
removed. A failed removal or ledger write restores removed parts. Concrete program/skill providers
are supplied by their owning plugins (TL-6); the registry owns the transaction and signed review.
Code plugins install only on the whole machine and always require a fresh passkey, including a
request from the machine's own shell.
`RegistryPort.approvedParts(kind)` is the live approved source for consumers such as ACP. It returns
`{installId, part, target, provenance}` from committed install records only. Preparation and staged
provider writes never grant approval; a consumer reads this port on every launch and resolves the
payload it returns, so a failed install cannot become an active entry and removal ends approval.
A provider can set `view.requiresPasskey: true` to require that same proof regardless of the outer
item kind, and `view.trustedSourceOnly: true` to refuse public-list sources. Code-capable part
providers must set both. Machine packages use `{scope: 'machine'}` and the `/v1/registry-installs/machine` routes
(preview, apply, removal and stay/skip), under the fleet capability. The CLI selects this target with
`--machine`; project, runtime and machine target options cannot be mixed.

A **registry** is a named list of skills and MCP setups on one machine, the **publisher**. Someone who
is not one of your devices can install an item from it on **their own** machine, the **installer**.
Every registry is **signed by the publisher's daemon identity**, so the installer checks where it came
from itself, whatever carried it: a file, a browser, an offline copy.

This page is the **contract**: what is built, the bytes both ends agree on, and the checks an installer
runs. The full approved design, with the people, sharing codes, offline library and artifacts still to
come, is [design/catalogs.md](design/catalogs.md); the Sharing page, skill rows, versions and links that build on it are
[design/catalogs-sharing.md](design/catalogs-sharing.md). Where they differ, this page wins for what exists.

**Where it is in the app.** The **Sharing** page, `/d/<machine>/sharing/<tab>`, works like a marketplace (&B131) with
three tabs: **Subscriptions** (`shared`, the first and default tab: what you subscribe to and can install), **My
registries** (`registries`: what this machine publishes) and **People** (`people`). The old **Skills** tab is gone; an
address naming it opens Subscriptions. Phone: **More › Sharing**. Desktop: the top bar, the sidebar footer and the
narrow rail. The palette also finds **Sharing**, **Subscriptions** and **Publish skills…** (which opens My registries).
Settings › Machine › Registries is only a link to Sharing › My registries. `/shared` stays for a browser
with no machine.
Which parts are live is the [phase table](#what-is-built) at the end. The machine that makes a registry is
[the publisher side](#the-publisher-side).

The wire contract is `packages/plugins/registry/contract/wire/shared-registry.ts` (items, manifests, files),
`shared-registry-review.ts` (the review and its warnings) and the other `shared-registry-*.ts` files beside them. Signing and
checking are `packages/core/kernel/host/session/wire/registry-signature.ts`, beside the identity they use (the app and the
relay worker carry their own copies under `packages/plugins/registry/app/lib/` and `packages/plugins/registry/worker/src/lib/`). Published items use `SharedRegistry*` in code.

## Find (RG-1a / RG-1b / RG-7)

One search over many lists, one page at a time: `GET /v1/registry-find` (`q`, `kind`, `list`, `installed=true`,
`limit` 50 by default and 200 at most, `cursor`). The shapes are `contract/find.ts`. Rows are ranked exact name,
then starts-with, then text matches, with what is downloaded first. The answer names every list with its state:
`ready`, `late` (the read is old or still running) or `failed`.

`GET /v1/registry-find/:id` answers one row and where it opens: the `shared-item` sheet (publisher, registry, item,
version) or the `public-item` one (list and the list's own key, an opaque name and never an address). A row the index
no longer has is 404, and so is one of yours for a caller who may not read them.

- **A search reads the index and nothing else.** The index is one SQLite cache (`find-index.sqlite`) on its own
  worker. A list is read in the background, each on its own, under limits of time, pages and rows, and replaces its
  old rows only once the whole read arrived. A file that cannot be opened or fails SQLite's check is removed and built
  again, never read.
- **Lists.** Each registry this machine publishes is a list of yours; each registry you downloaded from is a list of
  what you downloaded from it; a public list is its own plugin on the `registry.find-sources` hook, and its rows go
  when that plugin is off. Lists are read at boot and hourly; yours are read again after a change.
- **A list's text is outside text**: cut to a bound, with control, invisible and text-direction characters taken out,
  and shown as text.
- **Guard.** It is a read under `fleet.use`. Your own registries are in the answer only for a caller who may also read
  them (`sharing.use`).

**The Find screen** (`app/features/find/`) adds four rules on top of the index:

- **The address is the filter.** The search (`q`), `kind`, `list` and `downloaded=true` ride in the address through the
  shell's router, and nothing else does; an unknown value is ignored. Typing replaces the entry it is on, picking a
  filter adds one, so Back undoes the pick, and a refresh or a shared link lands on the same search.
- **Registries this browser joined are found too.** The browser reads each one over its own membership (as Add skills
  does), all at once, each bounded in time (8 s), rows and bytes. It searches and filters them with the index's rules (exact
  name, then starts-with, then text) and shows an item the machine also has once (the row id is the index's own:
  `fit_` and the first 22 characters of the SHA-256 of the registry id, a NUL byte and the item id). A slow or unreachable one
  is named in the quiet line and never holds the page. Nothing is stored by Find itself, and nothing read over
  a membership is sent to the machine: a `list` chosen that only this browser has joined is not put in a request.
- **Offline copies in Find (RG-9).** When a publisher does not answer (it is unreachable, or silent past the 8 s), Find
  shows the registry from the copies SAVED on this device (`app/lib/saved-copies.ts`: at most 50 MiB in all and 20 MiB a registry, each item re-checked on every read): the same rows,
  the same search, one quiet line "‹registry›: From the copies on this device, checked 3 hours ago." (the copy's own
  `checkedAt`, shown on every list read only from this device, because it cannot know the friend left or revoked access), and a
  row whose item was never opened carries "Not saved on this device" (shown only once the live read has ended, so it never flashes; its Download then says the publisher is needed).
  This device's rows are read first from this device alone, after first paint, and the live read then REPLACES them whole
  (same `fit_` ids, so no row jumps and none is shown twice; the machine's own row wins over either). The same
  matcher and order are used: the saved rows are ordinary live rows. A copy is read through `SharedController.savedBrowse`,
  which drops any registry this member left, lost the grant for, or whose key is gone, and `SavedCopies` re-verifies the
  signature of every copy on every read. **Download** from a saved copy opens the ordinary review; the install carries the
  signed list and the item as bytes and **this machine checks signature, publisher pin, revision and digest itself**
  (nothing about a copy is trusted). A machine that cannot be reached for a READ (review, preview), or by a call proved never
  to have left, says "Your machine is offline. Connect it, then install." (nothing queues); a connection that drops DURING
  the install says "It may already be installed: check Installed before you try again."
- **An item of this machine's own registry opens through the owner's way in**: the machine's signed export of that one
  item, checked as any file is, in the same review sheet with every gate. A public list's item has no review until
  RG-5: its row, `fy item show` and `fy item get` say the same sentence, and `get` exits 1.
- **Still reading is said beside the rows.** While the index, or any list, is read for the first time, a line says so
  and the count reads "found so far". A refused read drops the list names it held and a list that is no longer allowed.

### The MCP Registry list (RG-4)

The official MCP Registry is the first public list: its own small plugin (`packages/plugins/registry-mcp`) on the
`registry.find-sources` hook, list id `mcp-registry`, shown as "MCP Registry · not signed by a person".

- **One fixed address**: `https://registry.modelcontextprotocol.io/v0.1/servers`, declared as the plugin's only network
  host. Every request asks for `version=latest` (the newest version of each server, one row per server), 100 at a time.
- **Off until added.** Settings › Registries › Add › MCP Registry calls `PUT /v1/registry-mcp/added` `{ "added": true }`
  (`GET /v1/registry-mcp` says where it stands). The switch is the plugin's own file, `state/registry-mcp/switch.json`
  (absent or damaged reads as off). The route is a **person's** (a ferret cannot) on `sharing.use`, the same grant, passkey
  step-up and `registry.changed` audit line as making any other registry. Off, the list is not in Find and nothing is asked.
- **A first look before Add.** The row calls `POST /v1/registry-mcp/offers` once while it is off: ONE page of 10 servers
  (`limit=10`) through the same guarded request, from the same one host, newest version only. A person's route on
  `sharing.use` (it reaches an outside host), no audit line (it records nothing and keeps nothing: no cache, no switch,
  no count). It answers `{ state: "read", offers: [{ name, version? }], more }` (servers that are gone or whose name
  hides a character are left out) or `{ state: "unavailable", sentence }`; a failed look is **not** a failed read: it
  sets no failure and never makes the next real read wait, though while the registry has asked to be left alone it asks
  nothing. The row shows the names and the kind ("MCP server · 1.4.2"), "A first look at what this list offers today; it
  can change.", and the disclosure line; if the look fails, or has no names to show (even when the registry says it goes on), it says the list could not be read just now, still names the
  kind, and still offers Add.
- **Read in the background, gently.** Find reads it at boot and hourly, never during a search. A first read is the whole
  list, a pause of 100 ms between pages. After that it asks only for what changed since the last read began
  (`updated_since`, minus five minutes of overlap), merges it into the kept rows (a server the registry marks deleted or
  deprecated leaves) and hands Find the whole set. No new ask comes sooner than 55 minutes after the last; a `429`/`503`
  or a `Retry-After` is waited out; a read that cannot reach it waits five minutes. The whole list is read again once
  a week, as a check on what incremental reads cannot see.
- **The kept rows are a cache**, in parts (`state/registry-mcp/cache/<part>.json`, at most 1,000 rows each, at most 150,000
  rows) with a small head file (`cache-head.json`) written LAST that names them: a set of parts with no head is never
  read and is removed by the next save, and only the parts that changed are written. Each part is encoded, written, read
  and handed to Find on its own with the thread given back between two, so no step holds the daemon for long. A page of
  more than 100 servers is refused before any entry of it is looked at. Delete the cache any time: the list is read in
  full again. A damaged part or head reads as no cache.
- **A read belongs to one activation of the list.** Taking the list away aborts its reads and deletes the cache; adding
  it again starts a new activation. A read of an older one can neither save nor hand Find a page (checked right before
  each write and each page), and its end is never shown as the list failing.
- **Late or failed, in words.** A read that does not work leaves the older rows and Find calls the list `failed` (an
  answer that is not the registry's list, a refusal, no connection); one not read for three hours is `late`.
- **Never signed.** Every row is `signed: false`. A row says `mcp` because the list is of MCP servers, and carries no
  `screens` flag, because the list says nothing about screens.

**Declared gaps.** The first read of the whole list is about 99,000 rows over roughly a thousand requests. The MCP Registry list's rows open
a `public-item` sheet (list and key) whose install is RG-5. Registries joined with a code live on
the phone, which merges them itself. A search for a rare word reads every row: about 75 ms at 150,000 items on a test
server, over the design's 50 ms target.

## Marketplace sites

A **marketplace site** is any static site, or git repository, that serves the official MCP registry's list answer at one
address: `<base>/v0.1/servers`, a file with **no ending**, the exact path other tools ask the official registry for. It is read
as one more **public list** in Find, and an MCP registry of your own can be written out as one. The format is the registry's own:
the list answer is `{ "servers": [{ "server": … }], "metadata": { "nextCursor": … } }` and each `server` follows
[server.schema.json](https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json) (the newest dated schema this
was built against; the aggregator rules are at <https://modelcontextprotocol.io/registry/registry-aggregators>).

### Reading one

- **Add it** (Settings › Registries › Add › Marketplace site, `POST /v1/registry-sites`, a person's act on `sharing.use`, recorded as
  `registry.changed`). Paste `https://host/folder/` or the file's own address, or `https://github.com/owner/repo` (or `…/tree/<branch>`),
  which is read from `raw.githubusercontent.com` at that branch or `HEAD`. A query or fragment is dropped; a user name, a password,
  a port or anything but `https` is refused. Adding reads the first page once, so an address that is not a marketplace is refused with
  a sentence before anything is kept. At most 16 sites; `GET /v1/registry-sites` lists them, `DELETE /v1/registry-sites/:id` removes one.
- **It is one public list**: named by its host (a GitHub repository: `github.com/owner/repo`), never signed ("not signed by a person"),
  with the age of its last good read; a list that fails keeps its last rows and says why. Find reads it at boot and hourly, like every
  public list. The same item on a site and in the official MCP Registry is two rows from two sources, each with its host; they are never
  merged, because neither is signed.
- **Guarded reads only** (`kernel.publicWeb`, [public-web.md](public-web.md)): `https` on the standard port, public addresses only, **the
  site's own host for the first request and every redirect**, 2 MiB and 20 s a page, at most 20 pages and 5,000 rows a site. A page is
  judged only by parsing, never by the content type (a static host serves a file with no ending as plain bytes). A `nextCursor` is a
  **value**, asked as `?cursor=<value>` at the same file, never an address. The public reader lets a caller choose only `Accept`, so
  **no `If-None-Match` is sent**: there is no 304 and no ETag is kept (a kernel option would be needed; declared gap).
- **Download is the public download that exists**: the same review, "not signed", landing stored and switched off. The daemon reads the
  list again from the site's host, follows its pages until it finds the name and version, and interprets that `server` with the same
  parser the official list uses (`contract/mcp-server-json.ts`): an exact npm, PyPI or OCI version, or one remote; anything else is
  refused in a sentence. Per-server pages (`/v0.1/servers/<name>/versions`) are **not** read or made.

### Making one

`fy registry site <registry> --namespace <ns> --out <folder> [--yes]` and the **Make a site** button on a registry's page build the files
with `POST /v1/registry-site/preview` (a person's act; it signs the registry as an export does and writes nothing):

| File                     | What it is                                                                                         |
| ------------------------ | -------------------------------------------------------------------------------------------------- |
| `v0.1/servers`           | the official list answer: this registry's MCP items, one `server` each, named `<namespace>/<item>` |
| `ferretry-registry.json` | the signed export of the same registry; it **carries skills too**, which the MCP format cannot     |
| `README.md`              | three lines on what the folder is                                                                  |
| `.ferretry-site.json`    | a ledger of the other files' **names and SHA-256 hashes**, nothing else                            |

- **Every file is shown in full first**, and the bytes shown are the bytes written. Nothing is uploaded. Only secret **names** appear
  (`{ "name": "KEY", "isSecret": true }`, no value); a setup holds no value to leak. The namespace is yours to name (`io.github.<you>`)
  and `io.modelcontextprotocol.*` is refused.
- **Left out, by name, with the reason**: a command that is not an exact `npx -y pkg@x.y.z`, `uvx pkg==x.y.z` or `docker run --rm -i
[-e NAME]… image:x.y.z`, a secret named differently from its variable, an OAuth server. Each `server` is read back through the reader's
  own interpreter and must give the setup it came from; one that does not is left out. It stays in the signed file.
- **A folder is written only if it is empty** (a `.git` folder beside nothing else is fine) **or holds files this wrote before and
  nobody changed**: each is compared with the ledger, and a changed file, a stranger file or a link is refused **by name**. Nothing is
  deleted. The terminal and the app share one rule (`planSiteWrite`). The app writes through the browser's folder picker and says
  "Saves on this device"; where there is none (Safari, Firefox, phones) it shows the command to copy instead of downloading loose files.
  A link cannot be seen through the browser's folder API; the terminal refuses it.

### Putting the folder on a static host

1. Make the site with `fy registry site "<registry>" --namespace io.github.<you> --out ./mcp-market`.
2. Put the folder in a git repository and push it (`cd mcp-market && git init && git add -A && git commit -m site && git push`).
3. **GitHub Pages**: Settings › Pages › deploy from the branch root. **Cloudflare Pages** or any static host: serve that folder.
4. Check `https://<your-host>/<folder>/v0.1/servers` in a browser: it is the list, with no ending.
5. Paste the host's address into Registries › Add › Marketplace site (a GitHub repository address works without Pages).

**Declared gaps.** A host that will not serve a file with no ending (measure before trusting one) cannot carry a site. No conditional
request, so every read downloads the file (bounded). A site over 20 pages or 5,000 rows is read as far as that and says so. The app's
folder picker cannot see a link. A site is read by the daemon, not
through a relay (a relay carries shares between people).

## The one rule

**Installing an item is a trust step.** A skill is instructions a ferret follows, scripts included, and
an MCP setup is a program the installer's runtimes start. Nothing makes either safe. So an install is:

- **Visible.** Every file is shown in full, and every command line, never a count.
- **Deliberate.** Every secret the item needs is mapped by the installer, to one of **their own**
  secrets, every time. Nothing is bound for them.
- **Pinned.** The publisher's fingerprint, the item version and its digest are recorded. **Nothing
  updates by itself.** A later version is a new review and a new yes.

## Items

An item is one **version**, frozen when it is published and never rewritten
(`SharedRegistryItemSchema`). Each has an `itemId` that stays the same across versions, a `name` (the
folder a skill installs as, or the MCP server's name: letters, digits, `-` and `_`, starting with a
letter or digit), a one-line `summary` and, optionally, the `harness` it is written for. Every one of
those is in the signed bytes, and its manifest line must say the same.

**A skill** is a folder: `SKILL.md` at its root and up to 200 text files. The bundle rules are Clone's
([cross-daemon.md](cross-daemon.md) §3a′, §3b), plus more, so the review lists exactly what gets
written and no two names can look alike:

- every path is one plain relative path (no leading `/`, `~` or `$`, no `.` or `..`, no `\`), at most
  16 folders deep;
- **every name in it is plain ASCII**: letters, digits, `.`, `_` and `-`, at most 255 characters, not
  ending in `.` and not starting with `-` (a shell glob would hand that to a program as an option). That rules out invisible characters, look-alike letters, Unicode normalisation and case
  folding beyond ASCII, and Windows's own tricks (`name::$DATA`, a trailing dot);
- no Windows device names (`CON`, `NUL`, `COM1`…), because a project install lands in a repository a
  teammate on Windows may check out;
- **no `.git` folder**. A carried repository's config can name programs (`core.fsmonitor`) that any
  `git` command run in that folder starts, and nothing in the review would look like a script. A folder
  laid out as a **bare repository** (`HEAD` beside `objects/` and `refs/`) is refused for the same reason;
- no file is carried twice, **including two names a case-insensitive file system treats as one**
  (`SKILL.md` and `skill.md`);
- no path is both a file and a folder;
- at most 256 KiB per file and 2 MiB in total, counted in UTF-8 bytes.

Files are text. A skill with a binary file cannot be added yet. A file's **content** may hold any
character, because a skill may need to; the review marks each hidden one (below).

**An MCP setup** is a program to start (`command`, `args`, `env`) or a server to reach (`url`, with an
optional `auth: "oauth"`). **No field exists for a secret value**, and `${` reaches nothing but a
placeholder the installer fills:

- A secret is named only as a **whole** environment value, `${secret:NAME}`. That is a placeholder the
  installer fills in.
- **Nothing else may contain `${`**: not a command, not an argument, not the address, and not part of a
  value. Otherwise a setup could ask for `${GITHUB_TOKEN}` and have the installer's own environment
  expand into its program.
- **A heuristic refuses values that look like raw keys**: the rule the MCP forms already use
  (`mcpServerRefusal`), plus a known provider prefix anywhere in an argument, value or address
  (`--token=ghp_…`, `?key=sk-…`), and a long value right after a secret-sounding word or an auth scheme
  (`--api-key …`, `Bearer …`). Those names are read as whole words, so `--author` and `/oauth/authorize`
  are ordinary, and in an address only as a query parameter. It is a heuristic: a key with no known prefix under an innocent name is
  not found by anything.
- A command, an argument, a value, an address and an OAuth client id refuse controls and invisible or
  text-direction characters. An argument or a value may hold a tab or a line break, which the review
  shows quoted, so it cannot draw a review line of its own.
- An address is plain `http://` or `https://`, with no user name or password in it. A signed-in server
  is `https://` only.
- An OAuth **client secret has no field**. The installer signs in on their own machine
  ([mcp-oauth.md](mcp-oauth.md)), and no token is ever copied.

**An artifact** item is listed in the schema now so the contract does not change later, but it carries
only a reference to an encrypted snapshot (design §3.8). Artifacts are opened, never installed, and
nothing publishes one yet.

**Labels** (a registry's name, the publisher's name, a summary) refuse controls, line breaks and every
invisible or text-direction character: the bidirectional overrides and marks, zero-width spaces and
joiners, the soft hyphen, the line and paragraph separators, the Hangul fillers, variation selectors, tag
characters and the byte-order mark (`HIDDEN_CHARACTER_SOURCE`). **Any Unicode format character (`\p{Cf}`) is refused** the same way in names, summaries, arguments and values, and marked in file bodies, so a file that parsed under an older build can be refused now. A description may also hold line breaks
and tabs. **Look-alike letters are not refused** (a Cyrillic `А` in "Аnthropic"): names in every
language are allowed, so a reader always shows **its own label** for a publisher and the first 20 characters of its
fingerprint beside the publisher's own name.

## Signed manifests

A **manifest** lists one registry at one **revision** (`SharedRegistryManifestSchema`): its name,
description, visibility, and one line per item version with its digest and size. The revision only goes
up. Withdrawn items stay listed as withdrawn, so an installer can say so.

```text
digest    = "sha256:" ‖ hex(SHA-256(canonical JSON of the item))
signature = Ed25519(publisher's daemon identity key,
                    "ferretry-catalog-manifest-v1" ‖ 0x00 ‖ SHA-256(canonical JSON of the manifest))
signed    = { manifest, spki, sig }      // spki: the publisher's public key, DER
```

- **Canonical JSON is RFC 8785** (JCS), written by `canonicalJson` and nothing else. The publisher, the
  app and the installer all call that one function. It is tested against the RFC's own vectors, and it
  refuses what has no single spelling (`NaN`, infinity, a lone surrogate).
- **The label is new.** The same identity key signs relay handshakes, rendezvous claims and
  secret-import offers, each under its own label, so a manifest signature can never stand in for one of
  those.
- **No schema transforms.** A signature covers the canonical JSON of the **parsed** document, so a
  schema that trimmed or defaulted a field would make the two ends hash different things. Every schema
  only accepts or refuses. A tested property: parsing returns exactly its input.
- **A daemon signs only for itself.** `signRegistryManifest` refuses a manifest that names another
  publisher.

## The registry file

`fy registry export` writes a **registry file** (`SharedRegistryFileSchema`, format
`ferretry-catalog-file`): the signed manifest plus any of the item versions it lists. It is the whole
trust core with no people involved: send the file, and the other person installs from it.

A reader refuses a file larger than **32 MiB before parsing it**: whoever reads one from disk or the network bounds the bytes there first (its size, or `Content-Length`), and `readSharedRegistryFile` refuses an oversized text by its length before measuring it. The schema then refuses any item the
manifest does not list, at another version or name, from another registry, or carried twice. Who made
it is decided only by the signature.

## What the installer checks, in order

The installer is the subscriber's **own** daemon. It never talks to the publisher, and it never takes
the caller's word for what the publisher said:

1. **The signature.** The public key hashes to the publisher's daemon id
   (`fy_daemon_` ‖ base64url(SHA-256(spki))), and the signature holds over the manifest.
2. **The item.** It is the version, kind, name, summary and harness its manifest line lists, and its digest and
   size are those of exactly these bytes.
3. **The publisher pin.** If this machine already installed from this registry, the fingerprint is the
   same. The first install records it, and the review says it is a first install (trust on first use).
4. **No downgrade.** The version is at least the installed one, unless the person chose an older one,
   and then the review says so first.
5. **The bundle rules** above.
6. **The target is one this machine already knows**: a registered project, or an existing runtime and
   profile.

Steps 1 and 2 are `verifySignedRegistryManifest` and `verifyRegistryItem`. The app runs them too,
before it shows anything, but the installer always runs them again.

## The review

The installer answers a preview from one module, `shared-registry-review.ts`, so what a person reads and
what gets written can never disagree:

- **Every file in full**: `SKILL.md` first, then every other file by path. Each invisible or
  text-direction character, and each control but a tab, a line break or a carriage return that ends a
  line, is **shown marked** as `⟨U+202E⟩` (`revealHidden`), so a file cannot read differently on screen
  from what it says (Trojan Source). The bytes installed are the bytes published; only what a person
  reads is marked.
- **Every command line**, quoted the way a person would type it, and **every variable**, with
  placeholders shown as written. A value holding a tab or a line break is shown quoted.
- **Warnings**, in words:
  - `unpinned-package`: each package the command fetches at launch with no fixed version. It reads npx,
    bunx, `npm exec`, `pnpm dlx`/`pnpx`, `yarn dlx`, `bun x`, uvx, `uv tool run`, `uv run --with`,
    `pipx run`, `docker`/`podman run`, `go run`, `deno run` and `nix run`/`nix shell`, every `-p` and
    `--with` package, and the command lines inside `sh -c` (also `-lc`), `cmd /c` and
    `powershell -Command` (the rest of the arguments), `env` (also `-u`, `-C` and `-S`) and `npx -c`,
    three levels deep. A container image counts as fixed only by its digest, since any tag can be pushed
    again. The text says it runs whatever is newest each time a ferret starts, so it can change without
    an update. **Even an exact version is only the top of the tree**: its own dependencies resolve fresh
    when it installs. This is a warning, not a refusal (owner decision Q15), because refusing would
    block most real servers.
  - `package-registry`: a `--registry`, `--index-url` or `--userconfig` flag (`-i` for Python tools), or
    a variable that sets a registry (`NPM_CONFIG_REGISTRY`, `UV_INDEX_URL`), a proxy (`HTTPS_PROXY`) or
    which certificates are trusted (`NODE_TLS_REJECT_UNAUTHORIZED`, `SSL_CERT_FILE`). Whoever controls
    that can serve different files for the same version, so an exact version means nothing there.
  - `network-url`: a server at an address runs on someone else's computer and can change at any time.
  - `carries-scripts`: a skill carries scripts (by extension, or a `#!` first line), named one by one.
  - `runs-on-its-own`: a skill carries files a tool runs or obeys by itself when it opens the folder
    (`.envrc`, `.env`, `package.json`, `Makefile`, `justfile`, `mise.toml`, `.pre-commit-config.yaml`,
    `.mcp.json`, and anything in `.vscode`, `.idea`, `.husky`, `.mise`, `.claude`, `.codex` or
    `.agents`), in any letter case.
  - `hidden-characters`: which files hold the characters the review marks.
  - `possible-secret`: which skill files hold what the MCP raw-key rule would refuse (a known provider
    prefix, or a long value right after `token`, `key`, `password` and the like). A guess and a warning, not a
    refusal: a skill may show an example key. The publisher's freeze also leaves out credential files by
    name (see [What a freeze does](#what-a-freeze-does)).
  - `tells-to-run` (RG-15): a skill's own text — every file that is not a script — asks a ferret to run
    commands or reach the web. A word-based guess (a shell code block, a `$ ` prompt line, "run `npm test`",
    `allowed-tools: Bash`, `curl`, "fetch https://…", a web tool by name), so a warning and never a verdict.
    It is computed from the item alone, so it shows for every source: a registry, a public download and a link.
  - Only the installer can know `first-publisher`, `older-version`, `edited-locally`, `brand-new` and
    `looks-like-another`, so it adds those itself.

### Safety signals (RG-15)

Computed by this machine's daemon at preview, from pure functions in `contract/wire/safety-signals.ts`. No network.

- **Age.** The preview carries `publishedAt` only when a source the machine trusts to date its own entries says so:
  the **official MCP Registry's own `publishedAt`** (the compiled-in list), a joined registry's signed version line,
  a link's `issuedAt`. **Nothing else dates an item.** A marketplace site (including one Ferretry's own site maker
  wrote, which has no dates), a signed export reached through the public door, a GitHub folder and a bare SKILL.md
  address have no trustworthy date (a site, a signer, a committer or a host says whatever it likes), so the age reads
  **"Age unknown"** and a missing date is **never** treated as old. Under 3 days old (`NEW_PUBLIC_ITEM_WAIT_DAYS`, one
  constant) the age line is yellow and a `brand-new` warning is added.
- **The wait.** The **intake door** decides, not the signature: an item reached through the public door as a public
  list, a marketplace site or a signed public export waits when it is under 3 days old **or its age is unknown**. An
  unknown age counts from **this daemon's first look**: the first time it saw that exact source, item, version and
  digest (`<FY_HOME>/state/first-seen.json`, `0600`; keys are SHA-256 hex, at most 2,000 entries, none kept past 90
  days, the oldest dropped first). The same unchanged item previewed again after 3 days opens normally; a new version
  or digest is a new key and starts a new wait. The shown age stays **"Age unknown"** (the first look is when we
  saw it, never when it was published), and a file that cannot be read only restarts waits, never shortens one. The preview carries `waitsUntil`, the install button says when it
  opens, and **Download now** applies with `installBeforeWait: true` and the same confirm and passkey as any install.
  An apply without it, before that time, is refused `registry_waiting` (409), nothing is installed, and the held review
  stays. Joined registries and private download links never wait. A direct one-item address (a GitHub folder, a bare
  SKILL.md) shows "Age unknown" and stays outside the wait (the brief scopes the hold to lists and sites).
- **Look-alike names.** `looks-like-another`: "Looks like ‹name›, which you already have." for a near miss of
  anything of the same kind this machine has: this daemon's install records AND the whole inventory (every skill and
  MCP setup the Skills and MCP inventories declare, from any path); the same name from a different publisher (a public
  origin is identified by the list or site it came through, so the official registry and a custom site are two
  publishers even for one namespace); or a near miss of a well-known name ("Looks like ‹name›, a well-known name.").
  A near miss is a different separator or case, a digit or symbol for a letter, a swapped, doubled or dropped letter,
  or 1 edit from 4 letters / 2 edits from 7. A name that only adds or drops a common ending (`postgres` /
  `postgresql`, `-mcp`, `-server`) is not a near miss. At most 3 flags.
- **Tells a ferret to run things.** The scan covers every skill file, including the skills carried inside a tool
  bundle (read in the bundle preview), and counts `fy` among the commands. A negated mention ("never use curl") is not
  an ask, but a ban covers only its own action: "Never use curl, but visit https://…" and
  "Without signing in, visit https://…" still warn, because "without …" is an introductory phrase that ends at its
  comma and a ", but" / ", instead" starts a new request. The comparison reads a receipt and an inventory entry as the
  same thing only when **kind and name** both match, so an MCP setup named `linear-tracker` never hides a skill of that
  name.
- **The will-install list.** Shown wherever a list is added: the built-in MCP Registry's row (real server names from one
  first page of the official list and the kind, labelled "A first look at what this list offers today; it can
  change.", or a plain "could not be read just now" with the kind and the line, before Add), a marketplace site (its first page read once through `POST /v1/registry-sites/offers`, nothing kept,
  labelled "A first look at what this site lists today; it can change." because adding reads the site again), a source
  that opens as one or several items (each with its kind), and a registry joined by a share link: its catalog is
  private before admission, so the join page says "The list appears after you join" and the list follows right after
  admission, from the publisher's verified manifest. Every list ends with "This lists what it installs, not what it does."

## The publisher side

What exists on the machine that makes a registry. Everything here needs the **`sharing`** capability
(`use`), and every write is the owner's: a ferret may read, never publish.

### Making and exporting a registry

> **Upgrading.** A device that held **every** capability before Sharing existed — the owner's phone — gets
> Sharing on once, at the first boot of this release, with nothing to run: what it would hold if it were paired
> today (owner decision; [grants.md](grants.md#capability-eight-was-added-sharing) says exactly when). Any other
> device can have it turned on in the app (Settings › Devices) by a device that has Sharing on and may manage
> devices, or at the machine with `fy device grant <device> sharing --use`. The host's own `fy registry` commands are not
> governed by a device grant and work at once. See [grants.md](grants.md#changing-a-devices-grants).

```text
fy registry create "Team skills"                       # an empty registry, revision 1
fy registry add "Team skills" --skill review-pr        # shows ALL of it, then asks y/N
fy registry add "Team skills" --mcp docs --summary "Search our docs"
fy registry export "Team skills" --out team.registry.json
```

- `ls`, `create`, `rename`, `describe`, `rm` manage registries. `add`, `publish`, `withdraw` manage items.
- `add --skill <path|name>` / `add --mcp <id|name>` freezes a **copy** of the source. A name that matches
  several sources is never guessed: the command lists them and stops.
- `add` and `publish` print the full review and the warnings the installer will see, then ask `y/N`.
  `--yes` skips the question, not the printing. `rm` and `withdraw` ask too.
- `publish <registry> <item>` freezes the source again as the item's **next version**. If the source
  has not changed it says "nothing to publish". It prints [what changed](#what-changed-registries-3d-1) from the
  version installers get now, then the full review, and only then asks `y/N`.
- `versions <registry> <item>` lists every version the item has, oldest first, with the current one marked. It only reads.
- `export` writes `<registry-name>.registry.json` (or `--out`) and refuses to overwrite without `--force`
  (before asking the daemon to sign anything). Before it signs, it **prints every live item with its
  version and digest and asks `y/N`** (`--yes` skips the ask, not the printing), and after the daemon
  answers it checks that what was signed is exactly what was printed, writing nothing if it is not. The
  file is verified with the installer's own check before it is handed over. The file is **compact JSON on one
  line**, because the 32 MiB cap is measured on those bytes and the file is for machines; the review above is what a
  person reads. `--force` writes a temporary
  file beside the destination and renames it over, and refuses a destination that is a symbolic link.
- `export --item` chooses which items the **file carries**. The signed manifest still lists **every live
  item** of the registry, so a reader sees the whole registry and which items it was not given. The ask
  above shows every live item for the same reason.
- `add` and `publish` also print **where the source was read from** (the `SKILL.md` path, or the file
  or fleet component that declares the MCP server), so a name that means two things is never silently one.
- `ls` re-reads every source to say whether it changed; the daemon does that only for
  `GET /v1/registries?sourceState=1`, which `fy registry ls` sends. A plain `GET /v1/registries` does not
  touch any source.
- Install is the other machine's side (`fy registry install`, phase 1b).

### What a freeze does

- **A freeze is a copy.** Editing the skill afterwards changes nothing already published. The list shows a
  `sourceState`: `unchanged`, `changed` (publish to ship it), `unavailable` (the source is gone) or
  `withdrawn`.
- **A skill** is read recursively. Symlinks are **not followed**, and nothing is left out silently:
  every file that does not go (binary, over 256 KiB, `.git`, deeper than 16 folders, a name the
  contract refuses, a case-clash, past 200 files or 2 MiB) is listed with its reason. The walk is bounded
  before any contents are read, and **folders count toward the entry limit** as files do.
- **Hard links are not carried** ("a hard link can be a file from outside the folder"): a file whose link
  count is above one is listed as not carried.
- **Credential files are not carried**, each listed with why: `.env`, `.env.*`, `.netrc`, `.npmrc`,
  `.pypirc`, `.git-credentials`, and any `id_rsa*`, `id_ed25519*`, `*.pem` or `*.key` name. A file that
  does go but looks like it holds a key draws the `possible-secret` warning in [the review](#the-review).
- **An MCP setup from a fleet component** converts directly and keeps `${secret:NAME}` as a
  placeholder. An OAuth `clientSecret` is dropped, and the review says so.
- **An MCP server from `.mcp.json`, `~/.claude.json` or a local config** is **refused** if an
  environment value uses `${VAR}` or looks like a raw key. The answer is the contract's sentence plus the
  fix: put the key in the secret store and add the server as a fleet component with `${secret:NAME}`.
  Headers and a bearer variable are never carried, and are listed as not carried.
- **Ferretry's own tools server** is not shareable: every install already starts it.
- Visibility is always `members`. A request for `public` is refused (400, `public_unavailable`).

### One preview, one add

`POST /items/preview` freezes the source and answers the review and a **digest** of the content.
`POST /items` sends that digest back with the source; if the source hashes differently by then, the
add is refused (409 `changed_since_preview`). So the thing you read is the thing that is published.
The digest is the content digest, with the item's identity (its id and version) set aside; the digest
the signed manifest lists covers identity and is what an installer pins.

The preview also says **where the source was read from** (`location`: the resolved `SKILL.md` path, or the file or fleet component that declares the MCP server). A name that matches more than one source is **refused (409 `source_ambiguous`) with every candidate listed**; the daemon never picks one.

### The revision rule

A registry's `revision` rises by **exactly 1** on every change the manifest can see (an item added, a
new version, a withdrawal, a rename, a new description, a new publisher name), and **never otherwise**. `issuedAt` is the
instant of that change, and a file's `exportedAt` is that same instant, so **two exports with nothing
between them are byte-identical**. A reader that saw revision 7 refuses a signed 6.

Exactly one registry's revision rises for a rename, a description, an add (new or existing), a withdrawal or a relist. A new version raises the revision of **every registry that lists the item live** (one write carries all of them, whichever route published it), and leaves a registry that withdrew the item alone. Making a registry the default changes no manifest, so no revision rises.

A registry serves the versions from the one it joined at (or was relisted at) onward: the entry's optional `sinceVersion` (absent means 1, so registries made before 3c-2 serve every version) is set to the item's current version when an existing item is added or relisted, and `frozenItem` refuses any older version as `item_unknown`, so **a registry never serves a version below its `sinceVersion`**. Publishing a new version leaves `sinceVersion` alone. `sinceVersion` is a floor, not a ceiling: when an item is added or relisted while newer versions already exist (the current version was rolled back), the entry also stores `joinedAtMax`, the newest version that existed then, because the person who added it reviewed `sinceVersion` and was never shown the ones between. **A registry may serve its `sinceVersion`, its current version, and any version after `joinedAtMax`; never one in between.** `joinedAtMax` is absent (no gap) unless a newer version existed, so entries from before 3d-2 carry none; see the declared gap below. A live entry's `sinceVersion` can never be newer than the item's current version: the document is refused as damaged if it is. Only the current version is exported. The first call on a 3d-2 daemon raises the file to **`schemaVersion: 3`** (same shape, nothing else changes) and keeps the old file as `registries.v2.json`, so a 3c-1 or 3d-1 daemon, which only reads versions it knows, refuses it (`store_damaged`) and never writes. A downgrade needs the file restored: stop the daemon, `mv registries.v2.json registries.json` ([Going back from version 3](#upgrading-from-version-2)). Without that, a 3d-1 build would have read the file, ignored `joinedAtMax` and retirement, and written entries back without them.

The publisher name the manifest carries is **stored with the registry** when it is made (the machine's
name then: the owner's, set with `fy daemon name`, else the host name) and signed from the store at every export, so renaming the machine does not change the bytes
of a revision. `PATCH` may set it, which is a change like a rename. Restoring `registries.json` from a
backup can **reuse revision numbers**: an installer that saw a newer revision of this registry refuses
the restored older one, and the fix is to publish something new so the revision passes theirs.

### Routes

All are `sharing`/`use`, `noStore`, and the writes answer a ferret 403 `owner_only` (the `person` caller check at the route boundary). The handlers keep a second line, 403 `forbidden`, that is only reached if the boundary ever lets a ferret through, and a unit test calls them directly to pin it.

| Route                                                | Does                                                                                                                                           | Ferret       |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `GET /v1/registries[?sourceState=1]`                 | every registry, its items and versions (`sourceState` only when asked), and which is the default                                               | may          |
| `GET /v1/registry-items[?sourceState=1]`             | every shared item once, with the registries that list it and where each version is used                                                        | may          |
| `GET /v1/registry-items/:itemId[?sourceState=1]`     | one shared item, as the list shows it (404 `item_unknown`)                                                                                     | may          |
| `GET /v1/registry-items/:itemId/versions/:version`   | one frozen version in full: what an installer of exactly that version is shown (404 `version_unknown`)                                         | current only |
| `GET /v1/registry-items/:itemId/changes?from=&to=`   | what a person would read differently in `to` than in `from` (404 `version_unknown`)                                                            | current only |
| `POST /v1/registry-items/:itemId/versions/preview`   | the next version from the source the item remembers, with what changed from the current one; body `{}`; works while no registry lists the item | may          |
| `POST /v1/registry-items/:itemId/versions`           | publish the previewed next version to every registry that lists the item live (201)                                                            | refused      |
| `PUT /v1/registry-items/:itemId/current`             | make a kept version current in every live registry; body `{version, from}` (409 `version_before_join`, `version_retired`)                      | refused      |
| `PATCH /v1/registry-items/:itemId/versions/:version` | retire a version or bring it back; body `{retired}` (409 `version_current`)                                                                    | refused      |
| `POST /v1/registries`                                | make one (201)                                                                                                                                 | refused      |
| `PATCH /v1/registries/:id`                           | rename, describe, set the publisher name, or `role: "default"` (no revision)                                                                   | refused      |
| `DELETE /v1/registries/:id`                          | delete it (its items and versions are kept in the store)                                                                                       | refused      |
| `POST /v1/registries/:id/items/preview`              | freeze a source for review; writes nothing                                                                                                     | may          |
| `POST /v1/registries/:id/items`                      | add the previewed source as a new item, or `{itemId, version}` to list an item already kept (201)                                              | refused      |
| `POST /v1/registries/:id/items/:itemId/versions`     | publish the next version (201)                                                                                                                 | refused      |
| `DELETE /v1/registries/:id/items/:itemId`            | withdraw an item                                                                                                                               | refused      |
| `POST /v1/registry-items/quick-add`                  | one-tap Add into the default registry: 201 `added`, 200 `already` or `review`                                                                  | refused      |
| `POST /v1/registry-items/quick-add/undo`             | take that add back with its token (single use, 60 s)                                                                                           | refused      |
| `POST /v1/registries/:id/export`                     | sign and return the registry file                                                                                                              | refused      |

Refusals keep their code: 404 `registry_unknown` / `item_unknown` / `source_unknown`; 409 `item_withdrawn`,
`name_taken`, `registry_full`, `registries_full` (256 registries), `items_full` (4,096 items, or 1,000 versions of one item), `version_current`, `version_retired`, `version_before_join`, `item_listed`, `current_changed`, `source_ambiguous`, `changed_since_preview`, `nothing_to_publish`, `same_as_version`; 404 `version_unknown`; 400
`public_unavailable`; 410 `undo_expired`; 413 `export_too_big` (the file would be over 32 MiB: export fewer items); 422
`source_refused`; 503 `signing_unavailable`; 500 `store_damaged` / `export_failed`.

### What changed (registries 3d-1)

Before a person publishes, they are shown what would be different. `POST …/items/preview` and
`POST /v1/registry-items/:itemId/versions/preview` carry an optional `changes` when the item already exists. It is
worked out **against the current version**, the one every registry serves, from the same review text a person reads, so
text that hides a character is already marked when it is compared.

- **One entry per thing in the review**, keyed by its label (`Skill file <path>`, `Starts`, `Reaches`, `Environment X`, …):
  `added`, `removed` or `changed`. A one-line entry carries its text `before` and `after`. A file carries **hunks**
  (unified-diff shaped, three lines of context), or its whole text when added or removed. `unchanged` counts the rest.
- **Flagged first.** A change to what a setup starts, reaches or has in its environment is flagged `command`; a
  changed script is `script`; a file a harness runs by itself is `runs-on-its-own`. Flagged entries are listed
  before the others.
- **Warnings** are compared too: `newWarnings` are ones the next version would draw that the current one does not,
  `goneWarnings` the reverse.
- **Bounded.** A file needing more than 4,000 edits is `tooLarge` (read it whole in the full review), and the answer
  stops at 20,000 lines in all: the entries that did not fit say `tooLarge` and the answer says `truncated`.
  Nothing is dropped without saying so. The work is bounded too: two texts whose lengths differ by more than 4,000
  lines are `tooLarge` at once, and **one answer spends one budget of 8,000,000 diff steps across all its files**.
  Once it is spent, every later document entry is `tooLarge`, is not diffed, and the answer says `truncated`.
  A folder a ferret can write therefore cannot hold the daemon busy for more than that budget.
- **A carriage return at the end of a line is marked** (`⟨U+000D⟩`) on hunk lines, so a CRLF to LF change is
  visible instead of looking like lines that changed to themselves.
- **`sameAsVersion`** says the source hashes to a version already kept. The current one is checked first, then older
  ones. Publishing it is refused: 409 `nothing_to_publish` when it is the current version, 409 `same_as_version`
  when it is an older one (making an older version current is 3d-2, below). Only a version that could be made current
  again counts: one that is retired, or that a live registry may not serve, is published as a new number instead, so
  publishing and making current never refuse each other.
- **`sameAsRetiredVersion`** (optional) says the source hashes to a RETIRED version, the newest such one, when
  `sameAsVersion` is absent. Publishing is still allowed and makes a new version number; the field is a warning for the
  app to show before it does.
- Publishing keeps the preview binding: the source is read again and refused (409 `changed_since_preview`) unless
  it still hashes to the previewed digest. One item holds at most 1,000 versions (409 `items_full`).
- `POST /v1/registries/:id/items/:itemId/versions` stays, as the same publish for an item that registry lists. Both
  routes bump every registry that lists the item live in **one write** and leave each `sinceVersion` alone.

The reads of the **current** version are open to a ferret (they show only what the owner already keeps); the publish
is the owner's. A ferret keeps only today's view: reading **any other version**, or `changes` where either side is not
the current version, is the owner's and answers a ferret 403 `forbidden` (older versions are history the owner keeps,
not something an agent needs). The `changes` and the version reads are the same bytes whoever asks. A version read reads the kept copy, and
refuses a copy that no longer matches its digest.

### Making a version current, retiring one, and the signed version list (registries 3d-2)

Publishing always makes the new version current. This slice adds the other two things an owner does with versions
already kept, and a signed list of what a registry offers. The owner's screens for it are [registries 3d-4](#the-owners-versions-in-the-app-registries-3d-4); there is no installer for the list yet.

- **`PUT /v1/registry-items/:itemId/current` `{version, from}`** makes a kept version the one every live registry
  serves. `from` must still be the current version (409 `current_changed` otherwise). It bumps **every live
  registry that lists the item in one write** and leaves each `sinceVersion` alone. Making the version that is
  already current is 409 `nothing_to_publish`.
- **`PATCH /v1/registry-items/:itemId/versions/:version` `{retired}`** retires a version (it stops being offered)
  or brings it back. The answer is `{itemId, version, retiredAt?, registries:[{registryId, revision}]}`; `retiredAt`
  is absent once it is back in use. Retiring or unretiring bumps every live registry in one write. Asking for the
  state it already has writes nothing.
- **Version numbers are never reused.** Retiring does not free a number: the next publish is still the next number.

**The audience rule.** A registry never serves a version below its entry's `sinceVersion`, and making a version
current cannot widen who sees what:

- Making a version current is refused, 409 `version_before_join`, when **any** live registry may not serve it: it is
  below that registry's `sinceVersion`, or it is one of the versions between `sinceVersion` and `joinedAtMax` (rolled
  back from v5 to v3, then listed in registry D at v3: D is never offered v4 or v5, and gets v6 when it is published).
  The sentence names those registries. `sinceVersion` and `joinedAtMax` are never changed implicitly.
- Retiring the current version is refused, 409 `version_current`. A retired version cannot be made current,
  409 `version_retired` (bring it back first).
- Every write is checked again at the commit, and a document that breaks any of these rules is refused as
  `store_damaged` with nothing written: a live entry's `sinceVersion` newer than its item's current version; the current
  version inside the entry's `joinedAtMax` gap (above `sinceVersion`, up to and including `joinedAtMax`); a
  `joinedAtMax` that is not above `sinceVersion` or is past the item's last version (it must lie in
  (`sinceVersion`, number of versions]).
- Publishing the content of an older version again is refused (409 `same_as_version`) only when **making that version
  current would be accepted**: it is not retired and every live registry may serve it. Otherwise it is published as a new
  version number, so a publish and a make-current never refuse each other.

**The signed version list** says which versions of one item one registry offers, so an app that already holds the
signed manifest can ask "what else is there" without trusting the transport.

- It is `{versions, spki, sig}`. `versions` is `format: "ferretry-catalog-versions"`, `version: 1`, then the
  `publisher`, `registryId`, `itemId`, `revision`, `issuedAt`, `current` and `offered[]`
  (`version`, `digest`, `size`, `publishedAt`, `summary`), oldest first.
- It **offers only versions the registry may serve (see the audience rule) that are not retired, and the current
  version is always offered.** A registry that joined at version 3 is never offered 1 or 2.
- The signature covers the label `ferretry-catalog-versions-v1`, one `0x00` byte and the SHA-256 of the list's
  canonical JSON. The manifest's label is different, so **a manifest signature never verifies as a list and the
  reverse**.
- A reader proves the list belongs to a manifest it holds: `publisher`, `registryId`, `itemId`, `revision` and
  `issuedAt` equal the manifest's, `spki` is the same key, and `current` and the digest of the current entry equal the
  manifest line, including its size and summary (`verifyRegistryItemAgainstVersions` in `packages/plugins/registry/worker/src/lib/registry-signature.ts`); an item
  read from the list must also match the entry's digest, size and summary. Any difference is refused.
- It is built from **the same document snapshot as the manifest**, so the two cannot disagree.

**The member route** is `GET /v1/shared/registries/:registryId/items/:itemId/versions` ([relay-protocol.md](relay-protocol.md)
§14). An unlocked member only; their grants are re-read on every request. The `ETag` is the registry's revision and a
match answers 304. The daemon first does a plain read (no write queue, nothing signed): an item the registry does not
offer, because it is withdrawn or not listed, is 404 `item_unknown` whatever tag was sent; then the tag is checked, and
only then is the list signed. A 304 never signs anything. The sibling route `…/items/:itemId/:version` refuses a
**retired** version, one the registry may not serve, and a withdrawn item the same way. **Both member routes say one fixed
sentence for every `item_unknown`** ("this registry does not offer that"): no item name, no version number, no reason, so
retired, below-join, never-existed and withdrawn are indistinguishable to a member. A damaged store is
500 `store_damaged`, not an export failure.

**What an app does with the answer (the `/versions` contract).** The app learns that an item is withdrawn from the
**signed manifest** (its `withdrawn[]` ids), never from `/versions`. A member app cannot see the feature flag
(`SharedMeSchema` is strict and has no flags), so it tries the route and reads the answer:

- Manifest lists the item live and `/versions` answers **404**: treat it as "this machine offers no version list" (an old
  daemon, or a race with a withdrawal that the next manifest will show) and show **only the manifest line**.
- Manifest lists the item in `withdrawn[]`: it is withdrawn, whatever `/versions` says.
- 200: verify the list against the manifest it holds (above), then show it.

The decision is a pure function of the manifest and the status; the member app that needs it is registries 3d-5, which
owns its unit test. Nothing in this slice builds that app model.

**Who may.** Both writes are the owner's (`sharing.use`, a person, not a ferret: 403 `owner_only`) and ask for no new
passkey. The audit records ids only: a `registry.changed` entry with action `make-current`, `retire` or `unretire`,
the item id, the version and the registries and revisions it raised. A retire or unretire is recorded only when it changed
something: the answer carries `changed`, and asking for the state a version is already in (`changed: false`, nothing
written, no revision raised) is not an audit entry. The action comes from the request's `retired` flag, so a refused
unretire is recorded as an `unretire` that did not succeed, never as a retire; a body that cannot be read is recorded
as `retirement`.

**For 3d-3 (recorded, not built).** An install chosen from the version list must keep the existing
`registry_revision_older` pin: an install chosen from a version list is checked against the manifest the list was
verified with, and a manifest older than the revision of that registry the app has already seen is refused, so a stale or
replayed list cannot install an older version.

**Declared gap.** An entry written before 3d-2 has a `sinceVersion` but no `joinedAtMax`, and the 2→3 upgrade does not
invent one. That is safe because the window needs a rollback, no released build could roll an item back, and so such an
entry never sat below a newer version. The one way to open it is to run a 3d-1 build on a file that a 3d-2 build had
already rolled back (3d-1 would add entries without `joinedAtMax`). The version 3 file stops that: a 3d-1 build refuses
it (`store_damaged`) and never writes. It happens only if the owner restores `registries.v2.json` over a file that holds a
rollback, which the downgrade note above warns against.

### One item in many registries, and the default (registries 3c-2)

An item is kept once and can be listed in any number of registries. `POST /items` with `{itemId, version}` lists an item
the machine already keeps in another registry. `version` must equal the item's current version, else 409
`current_changed`; an item the registry already lists live is 409 `item_listed`; a withdrawn entry is **listed again in
place**. Only the registry it joins gains a revision. A preview with `{itemId}` for an item the registry does not list shows
the frozen current version and reads no source. That preview is open to a ferret like the others, for withdrawn and orphaned items too: it only shows what the owner already keeps, and writes nothing. Publishing a new version through one registry raises the revision of every
registry that lists the item live.

`PATCH` with `role: "default"` makes a registry the default **without a revision** (it is not in any manifest). There is
no demoting to none: another registry replaces it, and deleting the default clears it. `role` and `defaultRegistryId` are
optional response fields. The CLI: `fy registry ls` marks the default, `fy registry default <registry>` sets it, and
`fy registry add <registry> --item <itemId>` prints the frozen review and asks y/N. The app's use of these is [The app (registries 3c-4)](#the-app-registries-3c-4).

### One-tap Add, and Undo (registries 3c-3)

`POST /v1/registry-items/quick-add` takes `{source}` (a skill or an MCP server, named as in a preview) or `{itemId}` (an
item already kept) and lists it in the **default registry**, the only target. There is no field to say "this is clean":
the daemon decides.

- **Clean means the one frozen object that is stored.** The source is read once, frozen once, and the warnings are read
  from that same object, which is then written. Any warning (a script, hidden characters, a possible secret, an MCP
  command), any file left out (`problems`), a missing summary, or a kept item whose current version has warnings answers
  **200 `review`** with the reasons (`warnings`, `problems`, `needs-summary`) and, except for a missing summary, the
  preview a person reads. **Nothing is written**, including the default registry.
- **`added` (201)** answers the registry (and whether this tap made it), the item, version and digest, whether the item is
  new, whether its source has since changed (a kept item is never re-published by a tap), and an Undo token with its expiry.
  **`already` (200)** is a double tap: the item is live in the default registry and nothing is written.
- **The default registry is made lazily**, in the same single write as the item: "<this machine's label>'s skills", the label
  cut so the name is at most 80 characters, then "… 2" to "… 9" when the name is taken (`name_taken` after nine). A refusal
  (`registries_full`, `registry_full`, `items_full`) leaves nothing written. A source is matched to a kept item by that
  item's **current** version; when two or more kept items are the same source (the sheet made one per registry) the tap is
  409 `source_ambiguous`, naming the item ids, and the caller names one by `itemId`. Whether the item is already live,
  or needs review, is decided before the default registry is made or checked. A kept item joins through the same step as
  `POST /items`, so its audience starts at its **current** version (`sinceVersion`); older versions are not served.
- **Undo** (`POST …/quick-add/undo` with `{token}`) is bound to the credential that tapped (a paired device, or the host),
  good once, for 60 seconds. A token is used up only when its write has landed, so a failed write leaves it good. It **retracts** (the entry is removed with no withdrawal record, and the item with it when this
  tap made it and no registry lists it) only while the registry is still on the revision the add made, no signed
  manifest of that revision was ever produced (a member reading it, or an export), **and the registry is not public**: a
  public registry's Undo always records a withdrawal, because a stranger's read of it is not seen by that record and a
  trace-free Undo could erase a listing a guest was already sent. Otherwise it **withdraws**, the ordinary
  withdrawal that members see. An item relisted over an earlier withdrawal is always withdrawn again. The default registry
  the tap made stays. An unknown, lapsed, used or other caller's token is 410 `undo_expired` with nothing changed; withdraw the item the ordinary way.
- Every write, and every manifest or export that signs, runs in the one write queue, so a manifest read and an Undo cannot
  interleave. **Member manifest reads and exports now wait in that queue** behind a write in flight, instead of reading
  alongside it.
- Declared gap: **the undo record is in memory.** A restart forgets every token, so Undo then answers 410 and the person
  must withdraw the item the ordinary way (nothing does it for them); it also forgets which revisions were signed, which is why no add survives a restart as
  retractable. Audit: `registry.changed`, `publish` or `undo`, ids only
  ([audit.md](audit.md)); a `review` or `already` answer changed nothing and is not recorded.

### The app (registries 3c-4)

The skill and MCP rows (`features/registries/registry-item-row.tsx`) use the two routes above.

- **Publish is one tap** when the machine says it can: the row's ⋯ item says where it goes, "Publish in ‹default
  registry›", or "Publish in a new registry, ‹machine›’s skills" while no default exists yet. The app never claims a
  registry the machine has not made. The tap sends `{source}` to `quick-add`; picking it again while one is in flight
  is ignored.
- **`added`** shows a toast, "Published in ‹registry›", with **Undo** (44px tall) and a seconds counter. It stays **10
  seconds**, shorter than the daemon's 60-second token, so a slow link still lands. Undo calls `quick-add/undo`
  with the token and shows what it did: **retracted** says "Taken back. It was never in ‹registry› for anyone.";
  **withdrawn** says "Withdrawn from ‹registry›. Someone may have seen it, so it shows as withdrawn." A refusal (an
  `undo_expired` token, a lost link) is said in the same toast as a plain sentence. The toast floats over the page
  (`fy-attn-undo`) and is drawn into `document.body`, so no list or sheet clips it; on a phone it sits above the
  bottom tab bar. After an Add or an Undo the rows read the registries again, so the version chip and the "Add to another
  registry…" entry are right.
- **`already`** is a plain 4-second toast, "Already in ‹registry›", with no Undo.
- **`review`** writes nothing and opens the Add sheet on the preview the daemon sent (the frozen copy a person reads,
  with its warnings and what was left out) and one sentence saying why the tap stopped. The default registry is
  preselected; with no default yet, the sheet offers the machine’s default name as the new registry and makes it the
  default once the add lands (the **Make default** step is best effort: the add has already succeeded). A
  `needs-summary` answer carries no preview, so the sheet starts from Preview.
- **A refused tap** (`registries_full`, `items_full`, `source_ambiguous`, `source_refused` and the rest) opens the same
  sheet with the refusal in one sentence, so the person can pick a registry by hand.
- **Sharing › My registries** marks the default registry with a **default** badge, in the list and on the detail. On the
  detail of any other registry, **⋯ › Make default** (`PATCH role: "default"`) makes it the default and says so.
- **Add to another registry…** (the row's ⋯, for an item already in a registry) reads `GET /v1/registry-items`, finds the
  item by source, and opens the sheet in **add-existing** mode: the registries that already list the item live are
  left out of the picker; the sheet opens already showing the **frozen current version** (a preview by `{itemId}`, no source read; Preview re-reads it); Add sends
  `{itemId, version}` with the version that was reviewed. If the item moved on (409 `current_changed`, or
  `changed_since_preview`) the sheet reads the frozen version again, shows it, and says so, and the person adds
  again.

Versions are in the next section.

### The owner's versions in the app (registries 3d-4)

The owner sees, compares, rolls back and retires versions from the app. Everything is
the owner's: it appears only on the surfaces that already show owner actions (the row's ⋯ on the skill and MCP rows,
and Sharing › My registries), never to a member.

- **Versions…** opens a sheet from the row's ⋯ (when the item is shared) and from the item in Sharing › My registries
  (not for a withdrawn one). It reads `GET /v1/registry-items/:itemId`. Each line reads
  `v3 · current · 2 days ago · 4 files · 12 KB`, newest first; a retired one says `retired`. Over the list: the
  registries that serve the current version ("Used by Team skills and Friends.") and **"N people can see it."** That is
  **reach, not installs**: the members who may read at least one registry that lists the item live, counted in the app
  from the members list. Nobody here says who installed what. If the members cannot be read, the line is left out
  rather than guessed.
- **What changed since vN** (on every line but the first) reads `GET .../changes?from=<neighbour>&to=<version>` and
  draws it in the Apply-diff style (`ChangesView`). Entries that deserve a second look (a command or address, a script,
  a file a tool runs on its own) and `newWarnings` come first. `tooLarge` and `truncated` are said in words; hidden
  characters stay marked (`⟨U+200B⟩`) and a carriage return at a line end is shown as `⟨U+000D⟩`. Every string goes
  through the same marked-text renderer as the full review, so raw hidden text is never drawn.
  Lines **wrap** (pre-wrap, break anywhere, the `-`/`+` gutter stays): a review never hides the end of a line, so
  nothing is cut off, ellipsised or scrolled away, on a phone included.
- **Publish update** (Add to registry's "Publish update" and the row's "Source changed — Publish update") shows
  `changes` against the CURRENT version under the preview, before the button. When the daemon answers
  `sameAsVersion`, the sheet says "That is version N. Make version N current instead." with a button that does it
  (only when N is not already current: the daemon checks the current version first, so it can name it). When it
  answers `sameAsRetiredVersion`, the sheet warns "This is the content of retired version N. Publishing makes a new
  version number anyway." and still lets the owner publish.
- **Make current** sends `{version, from}` with the current version the sheet read, after a one-line confirm ("Every
  registry that lists it will offer version N from now on. Copies people already have stay as they are."). Refusals
  are one sentence each, shown **beside the version that was refused** (the confirm closes): `version_before_join`
  says it in plain words and names every registry that joined later ("Friends was added after version 2, so it can't
  offer version 2. Keep the current version, or make a newer one current."; the names are read out of the daemon's
  message, since the wire carries them nowhere else); `current_changed` reads the item again and says it moved on; `version_current` says "Make another
  version current first." (also what a retire of the current one says).
- **Retire…** and **Bring back…** (`PATCH .../versions/:version {retired}`) each confirm in one sentence. Only the
  buttons the daemon would accept are drawn: the current version offers neither, a retired one only Bring back, an
  ordinary one Make current and Retire.

The frames are `harness/registries-versions-screenshot.tsx` (`harness/out/registries-versions-*.png`).

### Why a ferret may only list

A ferret holds the admin token, but a registry hands skills and MCP setups to other machines. A
prompt-injected agent that could publish would be one that could hand a skill, or the address of a
server, to whoever the owner next sends the file to. So the daemon refuses a ferret (an agent caller)
every route above except the two reads. Governed remote callers also need a passkey step-up for
`sharing.use` ([grants.md](grants.md#capability-eight-was-added-sharing)).

### Storage

Under `<FY_HOME>/state/registry/`, directory `0700`, files `0600`, written atomically:

- `registries.json` (**schema version 3**): one shared **item table** and the registries that list its items.
  An item holds its kind, name, source and a line per version. A registry holds its own settings, its
  `revision` and an ordered list of `entries` (`itemId`, `addedAt`, `withdrawnAt` once withdrawn). A
  version carries two digests:
  - `contentDigest`: the digest of the version with the three fields that name a registry
    (`registryId`, `itemId`, `itemVersion`) replaced by fixed placeholders, so the same content has the
    **same** `contentDigest` in every registry. This is the **shared copy**.
  - `bindings[registryId] = { digest, size }`: the digest and size of the item **as that registry signs
    it**. A signed item names its registry, so the digest differs per registry and the signed format
    cannot change.

  The file carries a `schemaVersion` and is parsed with zod on every read. A damaged file is a clear
  `store_damaged` error; it is never silently reset.

- `blobs/<hex>.json`: one frozen item version each, **content-addressed**: the name is the SHA-256 of the
  file's text, so a file that holds other text is replaced with the right text on the next write (see the gap
  below). Version 2 stores the **shared copy**, named by the hex of its `contentDigest` (no `sha256:` prefix
  in the file name), once per version. Reading it for a
  registry sets the three placeholder fields back (a pure step), and **every read checks both**: the
  shared copy against its `contentDigest`, and the re-identified item against that registry's
  `bindings[registryId].digest`. A blob is written before the document that lists it.
- `registries.v1.json`: the version 1 file as it was, kept by the upgrade (see below). Nothing reads it.
- `registries.v2.json`: the version 2 file as it was, kept by the 2→3 upgrade (see below). Nothing reads it.

Mutations are serialised, so two requests never interleave a read-modify-write. A new version of an item
raises the `revision` of **every** registry that lists it live, in one document write; a registry where it
is withdrawn is not raised, but still gets a binding so it can be listed again later.

Deleting a registry removes it and its bindings and **keeps the items and versions** it listed (and their
shared copies); the route still answers as before. Nothing yet removes an item no registry lists.

#### Upgrading from version 1

A version 1 `registries.json` listed items inside each registry, with one blob per registry version. The
first call that finds one upgrades it, **inside the write queue**, so two first calls upgrade once. The
steps run in this order and each is safe to run again:

1. Read every version 1 blob and **verify it against the digest the file lists**. Any blob that is
   missing, not JSON, not an item, not the item the file says it is, or that no longer hashes to its
   digest stops the upgrade with `store_damaged` naming `blobs/<hex>.json`. **Nothing is written.** The
   next call tries again; restore the file, or install the previous Ferretry version.
2. Write the shared copies (`blobs/<hex of contentDigest>.json`, no `sha256:` prefix).
3. Write `registries.v1.json` with the exact text of the old file.
4. Write the version 2 `registries.json`.

A crash between any two steps leaves the version 1 file in place, and the next call repeats the upgrade
to the same bytes. The upgrade is pure and deterministic: a version 2 file is left alone. It changes
**nothing a member or an installer can see**: the signed manifests, the per-registry items, their digests
and the revisions are byte-identical before and after, and the next export equals the one before.
The version 1 per-registry blobs stay on disk.

**One thing does change: a preview held across the upgrade is stale.** A version 1 `contentDigest` kept the
registry's real id; a version 2 one is registry-independent (the shared copy carries placeholder ids). A
preview taken before the upgrade and sent back after it is therefore answered `409 changed_since_preview`;
take a new preview and send that. Nothing is published by the refusal.

**Going back.** A previous daemon only reads `schemaVersion: 1`; it refuses the version 2 file and never
writes to it (`store_damaged`). To go back: stop the daemon, move `registries.v1.json` over `registries.json`
(`mv registries.v1.json registries.json`), then start the previous version. **Caveat:** everything changed
since the upgrade is lost, and revision numbers may be **reused**, which an installer that saw the newer
revision refuses ([the revision rule](#the-revision-rule)). The refusal's advice to "move the file
aside" is the wrong way back: the previous daemon then starts with no registries, and the next upgrade
would write a new `registries.v1.json` over the backup.

**If the version 2 file was already moved aside** and the previous daemon has run since, stop the daemon
first. Copy `registries.v1.json` somewhere safe if it is the backup you want to keep. Then either put the
moved-aside file back as `registries.json` (it is a whole, valid version 2 file, so the newer daemon reads
it as it was, with every shared copy still in `blobs/`), or, to go back to version 1, move your saved
`registries.v1.json` over `registries.json` as above. Anything the previous daemon published in between is in
the file it wrote and is lost either way; keep that file too if you need it.

#### Upgrading from version 2

Version 3 has the same shape as version 2. It exists so that a build that does not know `joinedAtMax` or retirement
cannot read the file and write it back without them. The first call that finds a version 2 file, inside the write
queue, writes `registries.v2.json` with the exact text of the old file, then writes the version 3 `registries.json`. A
crash between the two leaves the version 2 file in place and the next call repeats both to the same bytes. A version 3
file is left alone.

**Going back from version 3.** A 3c-1 or 3d-1 daemon refuses the version 3 file and never writes to it
(`store_damaged`). To go back: stop the daemon, `mv registries.v2.json registries.json`, then start the previous version.
Everything changed since the upgrade is lost and revision numbers may be reused, as for version 1. Copy
`registries.v2.json` somewhere safe first if you want to keep it: a later upgrade writes a new one over it.

### Audit

Ids only, never what an item holds ([audit.md](audit.md)): `registry.changed` (`create`, `update` (a rename, or a role change, which records `role`), `delete`, `publish` (a new item, a new version or an existing item listed in another registry) and `withdraw`,
with item id, version, digest and revision; `make-current`, `retire` and `unretire` with item id, version and the registries and revisions raised) and `registry.exported` (revision and
item ids). Both are **kept** events.

## Installing from a file

Installing is two steps and every route has exactly one capability. A project write is governed by
`filesystem` and a runtime write by `fleet`, so each scope has its own preview and its own apply
(`packages/plugins/registry/daemon/lib/routes/registry-installs.ts`):

| Route                                             | Capability             | What it does                                                              |
| ------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------- |
| `POST /v1/registry-installs/project/preview`      | `filesystem.use`       | verifies everything, answers the review and a `previewId`; writes nothing |
| `POST /v1/registry-installs/project`              | `filesystem.configure` | applies exactly that preview into a project folder                        |
| `POST /v1/registry-installs/runtime/preview`      | `fleet.use`            | the same, for a runtime and profile                                       |
| `POST /v1/registry-installs/runtime`              | `fleet.configure`      | applies it as one fleet change                                            |
| `GET /v1/registry-installs`                       | `fleet.use`            | what is installed, and where                                              |
| `GET /v1/registry-installs/targets`               | `fleet.use`            | the runtimes (with their profile) an item can be installed into here      |
| `DELETE /v1/registry-installs/project/:installId` | `filesystem.configure` | removes exactly what that install wrote                                   |
| `DELETE /v1/registry-installs/runtime/:installId` | `fleet.configure`      | the same, for a runtime install                                           |
| `PATCH /v1/registry-installs/project/:installId`  | `filesystem.use`       | stay on this version / skip one (no file is touched)                      |
| `PATCH /v1/registry-installs/runtime/:installId`  | `fleet.use`            | the same, for a runtime install                                           |

- **The preview** runs the checks above in that order. Each refusal has its own code and a plain
  sentence (`REGISTRY_INSTALL_REFUSALS`); the first one to fail is the one reported. The body is refused
  past 16 MiB before it is parsed. The answer is the full review, the publisher (with `firstSeen`),
  where it would land in words, and every placeholder. `held` (whether B holds a secret of that name) is
  told only to a caller who may list secret names (`secrets.use`, as `GET /v1/secrets` asks); to any other
  it is left out, so a preview never tells which names exist. `replaces` is set only when B's own record shows the same publisher, registry and item at the same
  target; another publisher's item of the same name is never replaced.
- **Previews live in memory** only, for 600 seconds, up to 8 per caller. A preview is bound to the item's
  digest, the target **and the caller that reviewed it** (a paired device by its id, the machine's own
  shell as the host, a ferret as an agent): another caller's apply is `registry_preview_unknown`, and one
  caller can never push another's preview out. An apply consumes it.
- **The apply** takes `{previewId, secretBindings}`. The bindings name **exactly** the preview's
  placeholders. Each maps to one of B's own secrets (it must exist) or to `null` (unbound). Nothing is
  bound silently, so a mismatch is `registry_bindings_invalid`. **`null` leaves the variable OUT** of what is
  written (the project `.mcp.json` and the runtime component alike), the install records it as unbound,
  and the apply's notes say "NAME is not set by this install. The program runs without it unless its own
  environment already has a variable of that name." An unbound placeholder is never filled by a secret of the same name. A bound project
  server gets `${OWN}` in `.mcp.json` (the variable must be set in the ferret's environment, and the apply
  says so); a bound runtime server gets `${secret:OWN}`. No secret value crosses any route.
- **It writes only through existing paths**: the project `.mcp.json` compare-and-swap, a project skill
  folder (a new port that never follows a symbolic link and refuses one on the path), and for a runtime
  the plugin that owns the item's kind (MCP for a server, Skills for a skill). The installer, after its checks,
  hands that owner an INTERNAL `registry.install` change (the component, its skill files and the profile entry)
  through the `registry.items` hook's `runtime.installRegistryItem`. It is Registries' own shape, not a Runtimes change:
  Runtimes' change kinds (`component.put`, `profile.put` and the rest of `POST /v1/runtimes/proposals`) do not
  include it, so no route can submit one; only the installer produces it. The owner must resolve every
  file path and refuse any write outside the skill's own folder in the assets directory. **Skills and MCP each
  take this hook for the kind they own** (`registry.items:skill`, `registry.items:mcp`), so a registry lists, adds,
  exports and installs both: Skills reads a skill through Runtimes' bounded home reader or the `imports` root scoped
  to one project skills folder (never through a link), writes a project skill folder through the kernel's `project-files`
  root (`.claude/skills/<name>/**`, `.agents/skills/<name>/**`, declared in its manifest) and keeps a runtime install in its
  own `installed/<name>/` tree beside `config/skills/<name>.yaml` and one `skills/<name>` profile layer; MCP reads every
  declaration the machine has, writes a project's `.mcp.json` (`project-files`, `.mcp.json` only) and keeps a runtime
  install as `config/mcp/<name>.yaml` and one `mcp/<name>` layer. Both write the item through the kernel's config
  writer as the caller and the layer through Runtimes' `changeProfileLayers`, which judges the caller; a refusal after the
  first write takes back what that call wrote. While the owner of a kind is off, publishing or installing that kind
  answers `503 registry_kind_unavailable` and writes nothing (the artifact kind has no owner yet: a declared GAP in
  `ports-pending.json`). Anything already at the destination that B's install record did not write is
  `registry_install_conflict`. An update replaces an install only when every file it wrote still has the
  hash B recorded (files are compared by exact relative path); a file edited by hand is refused as
  `registry_install_edited` (see [Updating an install](#updating-an-install-registries-3d-3)). A runtime component is compared by a hash of what it holds, recorded at install, so a hand
  edit is found even when its provenance is kept. B records the resolved project folder and root, so a
  removal needs no re-derivation from the spelling the install used.
- **A passkey for every install.** An apply from a governed caller needs a fresh step-up for the act
  `registry-install` (`403 grant_step_up_required` otherwise). **The unlock is not that proof**: it
  opens the machine, and only a passkey proved for this act counts. Each proof is stamped with the act it
  was proved for (the app names the act when it asks), so a leftover proof for another act, such as loosening
  a configuration file, does not count either. The proof is claimed atomically at
  admission, so one confirmation buys one install even when two applies race, and it is **not** given
  back when the install is then refused: if the install is refused after you confirm, you confirm again. An update asks too. **Removing never asks.** A loopback caller is ungoverned: the CLI asks y/N instead.
- **A ferret may preview and list, but never install or remove**: it is refused with `403 forbidden`
  , because an install is code that will run.
- **What "pinned" means.** The first install from a registry records the publisher's fingerprint, and
  later installs of that registry from any other fingerprint are `registry_publisher_changed`. B also
  records the highest manifest revision it has installed from, and an older revision is
  `registry_revision_older`. The pin, the revision and the install are recorded **only when an apply
  succeeds**, never by a preview. Nothing updates itself: a newer version is a new preview and a new yes.
- **Storage.** `<FY_HOME>/state/registry-installs.json`, mode `0600`, written by temp file and rename,
  with a `schemaVersion` and checked on read. It holds each install with the SHA-256 of every file it
  wrote, the publishers, the pin per registry and the highest revision seen. A damaged file stops every
  install route with `500 registry_installs_unreadable` instead of starting afresh.

### Updating an install (registries 3d-3)

Installing again over an install of the same item at the same target is an **update**. Everything
below is on the installing machine and the daemon decides it from that machine's own bytes. Nothing here
is automatic: an update is always a new preview and a new yes (and, from a governed device, a fresh
`registry-install` passkey).

- **Move to any offered version.** The preview request may carry `signedVersions`, the publisher's signed
  version list ([above](#making-a-version-current-retiring-one-and-the-signed-version-list-registries-3d-2)).
  When `item.itemVersion` is **not** the version the manifest lists as current it is **required**, and the
  installer checks it with `verifyRegistryItemAgainstVersions`: the list must be signed by the pinned
  publisher, be for this registry, this item and this manifest revision, and offer that version with the
  digest of the bytes sent. A list lifted from another registry, item or revision is refused
  (`registry_signature_invalid` / `registry_item_mismatch`). A version the publisher retired is not on the
  list and so is refused. The provenance records the version moved to and its digest. A move below the
  installed version still needs `allowOlder` and shows the older-version warning. The
  `registry_revision_older` pin applies to an install chosen from the list exactly as to the current one.
  Installs already on a retired version are untouched.
- **See what changes.** When the preview `replaces` an install it also answers `changes`: the diff from
  **the copy on this machine, as installed now, local edits included** to the offered version
  (`registryItemChanges`, the same 8M-step budget as the publisher's diff). Skill files are read through the
  same no-link rules as every other skill read, bounded to what a registry skill may be; a file too large or
  not text is shown as too large. An MCP server is read from the project `.mcp.json` entry or the stored
  component, with the values the install filled in mapped back to their placeholders. If the installed copy
  cannot be rebuilt, `changes` is left out and the preview still stands.
  **See changes is conservative: a part that MAY hold a secret is not drawn.** The preview is open to a ferret and
  the installed copy is read from this machine's own bytes, which can hold a password pasted into a skill or a server's
  environment. So nothing is cut out and nothing is guessed: the installed side and the offered side of each changed
  entry are first checked by a broad detector (`mayHoldSecret`, `lib/registry-installs/conservative-changes.ts`). If
  EITHER side trips it, the entry is `{ change: 'changed', hidden: true }` with **no hunks, no before and no after**,
  and the screen says "changed — hidden: this file may hold a secret. Open it yourself to compare." An entry that is
  the same on both sides stays "unchanged", decided by comparing the two, never by showing either. **The detector
  trips on** any text holding a name that announces a secret, in any case, with any separator or none (`pass`,
  `pwd`, `secret`, `token`, `key`, `auth`, `cred`, `bearer`, `jwt`, `cookie`, `private`, `signature`, `dsn`,
  `webhook`: `api_key`, `apikey`, `X-Auth`, `passphrase`); a well-known token prefix (`ghp_` `gho_` `ghu_` `ghs_`
  `ghr_`, `github_pat_`, `sk-`, `xox`, `AKIA`, `ASIA`, `glpat-`, `npm_`, `hf_`, `AIza`, `eyJ`, `-----BEGIN`); a
  `${…}` expansion (`${X:-default}` included); any run of 24 or more base64, base64url or hex-like characters; and
  credentials in an address (`scheme://user:pw@host`, `user:pw@host`); and a short flag that takes a credential (`-u`,
  `-p`, `-a` followed by a word, or `-p` with its value attached: `curl -u bob:pw`, `mysql -phunter2`,
  `redis-cli -a hunter2`). The long-word rule is tried again with invisible format characters and the
  `⟨U+00AD⟩` marks the review writes for them taken out, and the names, prefixes and `${` with line breaks (a lone
  carriage return too) taken out as well, so a name or token split by one is still seen, in the text a person reads as
  well as in raw text. A server's arguments are also read one by one as they were written, because the `Starts` line
  quotes an argument with a line break in it. **A server's environment
  values are never shown**: a changed one is only "changed" (hidden), whatever it holds. A new or old warning that
  carries a value (an address, a registry, a package) and trips the detector reads "Hidden: this may hold a secret".
  **Over-hiding is the accepted cost**: a file that merely says "token" or "key" is hidden whole, and a plain file
  with none of these still gets a normal line-by-line diff. **The detector is linear and bounded**: plain scans, no
  backtracking pattern, and a text over 2 MiB is hidden without being read. It never runs the fleet's `redactText`
  (or any pattern that can backtrack) on a publisher's bytes. The same function (`conservativeChanges(onDisk,
offered, budget?)`, with `mayHoldSecret`) is what any other install path that shows an on-disk comparison uses.
  The rest of the answer (`edited`, warnings, the refusal text) names paths and servers only, never text from disk;
  the full `review` is the offered item, the publisher's own text.
- **Keep my edits, or replace them.** If the place is held by this install and the only differences are
  files it wrote whose hash changed (a stored component, or the server's `.mcp.json` entry), the preview is
  refused with **`registry_install_edited`** (409), naming the paths. Nothing is changed. **Keep** is
  doing nothing. **Replace** is the same preview with `replaceEdited: true`: it lists `edited` with an
  `edited-locally` warning and **saves the hashes it saw**. The apply re-reads the place and compares it with those
  hashes (`sameEdits`), so a file edited again after the review is refused `registry_install_edited` again; an
  edit **undone** after the review is no edit, and the write is guarded by what is on disk at the apply, not by the
  hash once reviewed. A project server's `.mcp.json` entry is checked again at the write, against the entry the
  check saw, so a file that moves between the two is `registry_install_conflict`. A file the
  install has no hash for, or anything another install holds, is never overwritten or deleted: that stays
  `registry_install_conflict`, and it wins over `edited`.
- **Stay or skip.** `PATCH …/:installId` with `{hold?: boolean, skippedVersion?: int | null}` records the
  person's choice about future versions and answers the install (with `hold` / `skippedVersion` when set).
  `hold: false` and `skippedVersion: null` clear. It touches no file and asks for no passkey, but it is the
  person's act, so a ferret is refused. The choice lives in `<FY_HOME>/state/registry-install-prefs.json`
  (`schemaVersion` 1, `0600`, written by temp file and rename; a damaged file refuses every NEW choice, never
  "no choices", but it does not hide the installs: the list shows all of them without any choice and a `note` that
  says the file is damaged), apart from `registry-installs.json`, which stays at version 1. A choice is dropped when its
  install is removed or replaced. Neither choice ever updates, or stops, anything on its own.
- **Declared gap: the revision a machine has seen rises only on an apply.** A machine that never installed from
  revision r+1 accepts a cached (manifest r, version list r) pair, exactly as the current-version path does:
  `registry_revision_older` is judged against what this machine has installed from, not against what it has
  merely been shown.
- **Feature flag.** `GET /v1/health` lists `registry-installs.updates.1` once the daemon does all of this, so
  an app can tell a daemon that answers `changes` from one that does not.

### The command line

```
fy registry install <file> [--item <name>]
    ( --project <root> --harness claude|codex | --runtime <r> --profile <p> )
    [--bind PLACEHOLDER=MY_SECRET]... [--unbound PLACEHOLDER]... [--older] [--yes] [--json]
fy registry installs [--json]
fy registry uninstall <installId> [--yes] [--json]
```

`install` checks the file's size before reading it, previews, prints the **whole** review (every file,
command and warning), asks for each placeholder you did not name (or fails when it cannot ask), asks
y/N unless `--yes`, then applies. When the daemon wants a passkey it says so and changes nothing.

With `--json` (on the verb, or on `fy registry` itself), which `install` and `uninstall` accept only
together with `--yes` (a script cannot answer y/N; a person reads the review without `--json`), stdout
carries exactly one protocol payload: the
applied install with its notes, the install list, or what was removed. The preview still goes out in full,
as JSON on stderr, so a script never skips the review a person would have read.

## Pulled items (RG-16)

What a publisher takes back, and a publisher whose code you will not run. Two facts, both about **one machine**, kept in
Registries' state folder as `pulls.json` (ids and names only; `0600`; a damaged file shows no withdrawal and refuses a new
code plugin from anyone, never guesses) apart from `installs.json`.

- **Withdrawn.** A publisher's signed list names the items it withdrew. The app hands the list it read to each machine it is
  connected to: `POST /v1/registry-pulls/withdrawn` with `{ signedManifest }`. The machine **checks the signature itself**,
  counts the list only for a registry it is already pinned to that publisher for (any other list changes nothing; a different
  publisher for a pinned registry is `registry_publisher_changed`), and ignores a revision older than the **floor** (below). It
  then marks the installs of those items. Marked installs list as `withdrawn: true` (and `codePlugin: true` when the copy
  carries a code plugin) in `GET /v1/registry-installs`. A withdrawal stays until a **strictly newer** verified list **names the item again**: a list that merely leaves the item out, or one at the same revision, clears nothing. A committed install from such a newer list records the same decision: the install ledger stores the revision of the verified list it came from (`listedAtRevision`) in the SAME write as the install, the mark and the hold are lifted right after it, and if that second step fails (or the daemon stops between the two) the install says so in its notes and boot finishes the job from the ledger. No browser report is needed. The answer is what
  is withdrawn there now, how many code plugins were parked, and how many could **not** be (`incomplete`). It needs only
  `fleet.use` (it can only stop things) and is a person's act; it is recorded as `fleet.configured`.
- **One floor, one decision.** The floor of a registry is the newer of the revision an install came from (`installs.json`) and the
  newest list a withdrawal report took (`pulls.json`); both outlive an uninstall. Intake, preview and apply all read it, so an
  older list changes no hold and installs nothing. A withdrawal the machine already knows refuses a preview or an apply made
  from a list that is not strictly newer; only a **newer, verified list that has the item again** lets it be installed, and the
  next report from the app clears the mark.
- **One queue.** Installs, removals, withdrawal reports, blocks and unblocks take their turn in the same queue, and apply judges
  the block and the withdrawal again at the write. A block that succeeds therefore covers every install that was in flight: it
  waits for the write, then parks what landed.
- **A withdrawn item** keeps working (a withdrawn code plugin is parked, below) and gets no updates. It cannot be installed again:
  a preview of it is refused `registry_item_withdrawn`, whatever version is asked for. Remove is the ordinary uninstall (one
  confirm, no passkey).
- **A withdrawn code plugin is parked at once**, with the reason "Withdrawn by its publisher". Parked here means the same
  as a crashing plugin that was parked: stopped, with a reason, shown as `parked`. It differs in one way: a crash is cleared by
  approving a newer version, **a hold is not** (see below).
- **Block this publisher** (`POST /v1/registry-pulls/blocked` with `{ publisher, name }`; `DELETE …/blocked/:publisher` lifts it;
  `GET /v1/registry-pulls` lists them). Its code plugins are parked at once, with "You blocked plugins from ‹name›", and a new
  install of a code plugin (or a tool that carries one) from it is refused `registry_publisher_blocked` with the sentence "You
  blocked plugins from ‹name›, so ‹item› was not installed. Unblock them in Settings › Registries to install it." Skills, MCP
  servers and tools without code are not affected. Blocking and unblocking are a **configure act with the same gate as
  installing a code plugin**: `fleet.configure` and a fresh passkey for the `registry-install` act from **every** person,
  the machine's own shell included (an unblock can resume code that was approved long ago). Unblocking releases only the plugins
  that were held for the block; one that was also withdrawn stays parked.
- **Parking that did not finish.** A provider that fails to hold or release a plugin, or that has no way to hold one it recorded, is counted in `incomplete` (the report, the
  block and the unblock say so); nothing is swallowed. The durable record already says what must be true, so the daemon settles
  it again at boot and every later report, block or unblock does too.
- **Holding a plugin.** A registry part provider may offer `hold(receipt, reason | undefined)`. Plugin Host's does: it keeps a
  durable record of held plugins (`plugin-host/holds.json`), stops the process at once, never starts a held plugin at boot or at
  an approval, serves none of its client half, and shows the reason on its row. Releasing starts it again from its approval.
  An ordinary removal forgets the hold; a registry removal keeps it through a rollback and drops it only after the registry has
  written the removal down (`committed`), so a failed uninstall never restarts held code. A plugin the person already removed is
  passed over.
- **Remove everything from it** (Settings › Registries › a publisher). The app lists every install that publisher gave this
  person — from a registry **and from a signed link** — on **every machine this browser is paired with** (it reads each machine's
  `GET /v1/registry-installs`), then removes them one after another through the ordinary uninstall after one confirm: only the
  files each install wrote, checked by hash; a file the person edited is left and named in the result; a removal that fails is
  named and the rest go on. Every removal is the ordinary `DELETE`, so each is in the security log (names and ids only). The
  screen says it covers **only the paired machines** and names each machine it could not check. **Declared gap:** a machine this
  browser is not paired with is not listed, and no machine lists another's installs. **Block** goes on past a failing machine,
  reports each machine, and **Finish blocking** asks only the machines that do not hold it, so the ones that took it are never undone. A machine that answers a block with `incomplete > 0` is shown as "Not fully blocked" with the count, and stays a Finish blocking target even though its policy entry exists. The count is **that publisher's** only (another publisher's unfinished parking is not reported by this block), and the machine keeps it on the publisher's blocked entry, so `GET /v1/registry-pulls` returns `incomplete` for that publisher and a reload restores the warning. A new block is written already **pending** (every plugin of that publisher counts as not yet parked) in the same write as the block, and the count is replaced only once reconciliation confirms it, so a count write that fails still reads as not fully blocked. The app drops the count only when a later block or unblock on that machine succeeds; a retry that fails keeps it.
- **A registry that stopped answering.** Where the person has something installed from that publisher, its line says
  "‹publisher› has not answered since ‹time›. Your copies keep working." (or "‹publisher› is not answering. Your copies keep
  working." when no copy of its list was saved).
- **Delivery needs no open page.** The shell mounts Registries' withdrawal forwarder as a **background view once per allowed paired
  daemon**, so the app reads **every** registry of every publisher this browser joined — shortly after the page loads, every 15
  minutes, and when the tab comes back — and hands each live, signed list to every machine it is connected
  to. A list a machine could not take waits in a small durable queue in this browser (newest list per machine and registry, at
  most 40, given up after 8 refusals or 7 days) and is tried at the next pass; it is written to the queue **before** it is sent, so a browser closed mid-pass keeps the retry. **Declared gap:** the registry is read over the
  browser's membership, so a machine learns of a withdrawal only while some paired browser is open on it (or was within the
  last pass); one nobody opens hears nothing. Nothing here removes a file by itself; removal is always the person's act.
- **Matching a withdrawal to a copy** uses publisher, **registry** and item id, so Remove never targets a live copy from another
  registry that lists the same item id.

## Public registries

Public means anyone can read and install the registry. No code or sign-in is needed.
Code plugins are never offered through public sharing. Making a registry public does not publish it in a marketplace.

The owner makes a registry first, then turns on public sharing. `PUT /v1/registries/:id/visibility`
accepts `{ visibility: 'public' | 'members' }`. **Making a registry public ALWAYS takes a fresh passkey for
`publish-registry`, claimed once, whoever arrives** (owner rule: an act that outlasts one login always needs a fresh
passkey, as Secrets' reveal does). There is no bypass: the host's admin token holds no device and so can never hold the
proof, and a ferret's credential is refused outright — both are answered `403`, and only a governed device that holds
`sharing.configure` and just proved `publish-registry` can publish, once (the proof is spent by the claim and does not
buy a second publication). Turning public sharing off narrows access, so the proof is not asked for it — from the
host's admin token or a device — though Gate's ordinary unlock and `sharing.configure` checks still apply before the
handler runs.
Creating or patching a registry with `visibility: 'public'` is refused: use the visibility action.
The visibility route needs `sharing.configure` (a device with only `sharing.use` is refused, public or private);
copying the link needs `sharing.use`. A ferret cannot change public access or copy its link. The security log
records each change as `registry.public.changed` naming the device (or the host) that made it.

`GET /v1/registries/:id/public-link` returns `{ link, notice }` while public. The link is
`https://<app>/registry#v1;url=…;fp=…;registry=<id>`. It uses the same reachable address and
app origin as a share link. A machine with no reachable carrier refuses to make one.
If the relay carries the session, it sees the machine's fingerprint, the person's IP address,
when they connect and how much is sent. It can tell someone opened the link. It cannot read the
registry or items; sizes and timing can suggest their number and changes.

A guest session belongs to one registry and reads only these three routes:

- `GET /v1/shared/public/:registryId/manifest`
- `GET /v1/shared/public/:registryId/items/:itemId/versions`
- `GET /v1/shared/public/:registryId/items/:itemId/:version`

A private registry and an unknown one give the same refusal. Guests cannot read a second registry,
use member passkeys or reach the main API. Members cannot use guest routes.

**What a guest can and cannot take on this machine's own carriers.** Guests have a pool of their own on each
carrier: at most 4 at once on the direct and tunnel carriers and 2 on the relay. A newer guest ends the oldest. A guest
is never reported as proved, so its socket stays evictable. **A guest budget never refuses an upgrade.** A socket's mode
is only known from its first sealed record, so the direct and tunnel carriers admit every upgrade by the checks they
always had (a per-address allowance of 30 a minute, 2 sockets per address that have not yet said who they are, and the
carrier's total) and know nothing about guests there. Only when the first record says "guest" does the carrier apply
guest bounds, and only to that guest: one **network** (see below) is admitted at most 10 guests a minute and
holds at most 2 at once. A guest past the 10-a-minute limit has its own socket closed at that moment, which hands its slot
back; a guest that arrives while the network already holds 2 is admitted and the **oldest** guest from that network is closed.
Past that, the guest is refused before the kernel does any admission work or seats it, so a refused guest displaces no
seated guest. An admitted guest stops counting as one of the address's 2 not-yet-identified sockets, but it **still counts in the
carrier's total of 16 sockets that have not identified themselves**, so guests and unidentified sockets together never pass
16, and a newcomer that finds the carrier full ends the oldest of them (guest or not) before it is refused.

**Which address each limit reads, per carrier.** The two address-keyed families read different things, and the table says
exactly what is built:

| Carrier | Where the address comes from                                           | Upgrade allowance (30 a minute) and the 2 unidentified sockets per address                   | Guest window (10 a minute) and guests held (2)      | Guest request budget (30 a minute)    |
| ------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------- |
| Direct  | the socket's own peer address, as the operating system reports it      | the **whole address**, so an IPv6 subscriber's /64 holds as many of each as it has addresses | the address's **network**: IPv4 whole, IPv6 its /64 | the same network                      |
| Tunnel  | `CF-Connecting-IP` from the Cloudflare edge, read once at the listener | the **network**: IPv4 whole, IPv6 its /64 (the listener keys it before the carrier sees it)  | the same network                                    | the same network                      |
| Relay   | none: the relay hides the peer                                         | not this daemon's (the relay's own allowance, see the declared gap below)                    | not applicable: guests have a pool of 2 sessions    | one shared source for the whole relay |

An IPv4-mapped IPv6 address is read as the IPv4 address it carries wherever a network is taken. On the tunnel, a missing or
garbled `CF-Connecting-IP` falls into one shared bucket, so those callers share every limit above. The network is taken by one
function, `ipNetwork` in `@ferretry/std`, that the tunnel listener, the direct carrier's guest bounds and the guest budget all
call. **What this does not do:** a guest's upgrade is charged to its address's
30-a-minute allowance exactly as any other arrival's is, admitted or refused. Someone holding the link who makes 30
connections in a minute from one address can therefore use up that address's allowance, and a paired device or a member
behind the same NAT or proxy is then refused at the upgrade until the minute ends. That was already true of any caller
at that address before guests existed, and this change leaves it as it was (on the direct carrier the allowance is keyed by
the whole address, on the tunnel by its network, as the table says). What it does guarantee: guests alone never exceed 10 admitted a minute and 2 held, so a few
guests, or a full guest window, leave the rest of that allowance to the others. A guest session ends after 30 seconds with no request and after 2 minutes at most; it cannot renew, and
the app opens a new one when it needs one.

**Declared gap, pre-existing: guest traffic can fill an address's ordinary upgrade allowance.** The 30-a-minute upgrade
allowance of one address (one network on the tunnel) existed before guests, and any unauthenticated client could already
fill it with garbage upgrades, so guests add no new lockout. **Who it affects:** only devices and members behind the
flooding address (the same NAT, proxy or network); nobody on another address is touched. **What to do:** pair or connect
over another network, or use the relay, which has its own allowance. This change does not narrow it: the guest bounds above
limit only ADMITTED guest sessions, and refused guest upgrades can still use the ordinary 30-a-minute allowance in full.

**Declared gap: the hosted relay cannot tell a guest from anyone else.** The relay worker assigns a slot and charges its
arrival window before the daemon can see what kind of session it is, and it counts every byte against one daily
allowance per daemon. This daemon caps its guests at 2 relay sessions, but that cap is applied after the relay has
already accepted them. In plain words: **someone holding a public link can use up the relay's 30 client arrivals a
minute and its daily byte allowance for this machine, and then the owner's own devices cannot connect over the hosted
relay until the minute or the day ends.** Nothing is read or changed by this, and direct and tunnel connections are not
affected. It was already true for anyone who had seen a pairing QR or a member link; a public link only makes the
audience larger. What is guaranteed: no more than 2 relay sessions at a time are guests, and a guest cannot get past
its own request and byte budgets. What is not: the other relay slots are free of guests, but not of strangers who
connect and never send a credential. Closing it needs a guest allowance, an arrival budget of its own and a guest byte
budget at the relay (`packages/plugins/connections/worker`), which this change does not touch.

**The request budget follows the source, not the session.** Each source (a peer address on the direct and tunnel
carriers, an IPv6 address as its /64; every relay session together, because the relay hides the peer) gets 30 requests
a minute and 16 MiB a minute, and one registry gets 120 requests and 64 MiB a minute across all sources, then
`429 guest_rate_limited`. Bytes are counted as encoded (UTF-8) bytes of what is sent, never UTF-16 units. The budget
is checked before the registry file is read, so an over-budget request costs a counter. The byte allowance is a cap, not a tally: once an
answer's encoded size is known, both windows (the source's and the registry's) are checked and debited in one step
before the payload is returned, and an answer that would take either past its allowance is refused with the same
`429 guest_rate_limited`, so reads that started together cannot all cross it. The signed public manifest and
version lists are made once and kept until the registry changes (or a minute passes), an unchanged manifest answers
`304` from the revision without signing, and an answer over 4 MiB is refused `413 guest_response_too_large`.

**A guest never waits in the owner's write queue.** A guest's cache miss (a cold manifest, a version list, an item) is
computed from the committed snapshot of the registries file, not through the owner's serial queue: at most 2 at a
time with 16 waiting, then `503 guest_busy`; concurrent misses for the same answer share one computation; and an
answer that a write superseded while it was being made is discarded and made again from the new document. A guest
handshake never reads or validates the registries file: it is answered from which registries are public, which the
daemon learns once at start (before it accepts a guest) and every owner write updates directly. If that has gone a
minute without being confirmed, one shared refresh runs in the background (the handshake gets the known answer, it does
not wait), and after a failed refresh nothing counts as public and no new try is made for a minute, so a flood of
strangers costs at most one read of the file per minute, and none inside the handshake. Turning a registry private or
deleting it still takes effect at once; a file that cannot be read stops counting as public from the first failed refresh.

The link carries the machine's fingerprint, so everyone who holds it holds the fingerprint too. That is the same
exposure as a pairing link and gives no way in without a registry made public.
The manifest is signed again with code plugins removed, at the honest registry revision, and says `visibility: public`;
a member's copy of the same registry says `members` and keeps its plugins. Plugin,
withdrawn and retired item reads answer `404 item_unknown`.

Turning public sharing off or deleting the registry ends its live guest sessions and stops new reads.
Copies already taken stay. Installing still uses the installer's ordinary review, safety signals and
public wait; public access gives no permission to install on another machine.

At the terminal: `fy registry public <registry> off` and `fy registry link <registry>`. `fy registry public <registry> on`
sends nothing: a terminal cannot give the fresh passkey that publishing always needs, so it says to make the registry
public from the app (Registries › the registry › Public). Off asks nothing. `fy registry ls` shows visibility.

## Members (phase 2)

**Status: the contract (2a) is written; 2b-1 and 2b-2 serve the publisher's half of it.** The relay's `join`
and `member` records, the member route table, member passkeys and closing a revoked member's live sessions
are built in 2b-2; the app is built in 2c ([Built in 2c](#built-in-2c-the-app-for-members)) and the end-to-end test is built in 2d (`tests/e2e/registries-members.e2e.test.ts`). The wire is `packages/plugins/registry/contract/wire/` and
`packages/plugins/registry/daemon/lib/registry-members/member-session.ts`; the session records are
[relay-protocol.md](relay-protocol.md) §14 "Member sessions", which also fixes the exact order of a join's
checks.

**A member is a person, not a device.** The owner names a member ("Alice", "Workshop Oct 31"). A
member can read the registries they were given, and nothing else on the machine: no capability, no unlock
of the machine, no place in the device list. One member can have many browsers; each is a **member
key** that browser made and can never export, plus that browser's own **member passkey**, named
"‹member› · ‹registry› · ‹publisher›" (for example "Alice · Kirin's skills · kirin-box", at most 64 bytes)
so a person can tell their passkeys apart. That name is the publisher's own text and proves nothing. Each
passkey is filed under its browser's key id, so a synced password manager never replaces one browser's
passkey with another's.

**Sharing.** The owner mints a **share**: the registries it grants and either one person (a new person, or a
member who already exists) with a **single-use** code that burns when used, or a **sharing code** (below) that any
browser exchanges for an identity of its own. A code works for 15 minutes, 1, 3 or 8 hours, 1, 7 or 30 days, or, when
it has a cap on exchanges, with no time limit. Minting needs the `sharing` capability and, from a device, a passkey proved for this
act alone (`share-registry`), as minting a pairing code does.

- **The code is shown once.** `fy_share_` and 16 random bytes (128 bits). The answer to the mint is the
  only place it ever appears; the publisher keeps only its SHA-256, and no list, view or audit event has a
  field for it (a test walks every schema).
- **A code for an existing member is a credential for everything that member can read**, not only the
  registries the share adds: whoever opens it becomes another browser of that member. The share sheet says
  so before a code is minted for an existing member, and suggests a new member instead when in doubt. Opening it
  also takes one of that person's passkeys ([Joining as someone who is already here](#joining-as-someone-who-is-already-here)),
  so a forwarded code alone does not add a stranger's browser.
- **The link carries it in the fragment only**: `https://<app>/join#v1;url=…;fp=…;share=…`. The pairing
  link's grammar and the same reader, but the code is under its own field name: a share reader refuses a
  link carrying `code=`, a pairing reader one carrying `share=`, so no link is read by both. The app routes
  by path (`/join` is a share). The publisher's address must be http(s). A link-preview fetcher never sees
  a fragment.
- **A link works on the carriers pairing uses, and names no rendezvous.** `url` is an address another device
  can dial, or — on a machine that answers only on loopback but dials a rendezvous another browser discovers
  for itself (the hosted relay) — that loopback address, exactly as a pairing link from the same machine
  carries it ([pairing.md](pairing.md) "The link names no rendezvous; the device finds one itself"). The
  reader's browser goes to the rendezvous its build discovered and proves the publisher there against `fp`
  before the code leaves it. Because a loopback address names the reader's own computer, a browser that has a
  rendezvous to try **never dials that address** — for the join and for every later member session — unless the
  app itself was opened on loopback (a local build), where it is tried last; with no rendezvous it is the only
  candidate. Any other address is still tried first. A `publicUrl` that is itself loopback is judged as a
  loopback bind, so a loopback link is always a relayed one. The share sheet and `fy registry share` say so
  beside such a link (`shareLinkNotice` in `@ferretry/protocol`): the relay sees this machine's fingerprint,
  the person's IP address, when they connect and how much is sent, and can tell whether they joined; never
  the code, their keys, their name or the registries. The relay is checked once, at boot, as pairing checks it:
  a relay that drops this machine later still lets a link be minted (a declared GAP, at pairing's parity). There is no anonymous route for any of this: the
  join is the sealed `join` record and nothing else.

**Joining.** The browser opens the link, makes its member key and box key, proves the publisher against
the fingerprint, and sends one sealed `join` record, on the direct address or the hosted relay. Every
failure is one generic refusal, and the answer is padded so its size alone does not tell a relay whether it
worked (its timing and the session that follows still can). Checks that need nothing stored come first, so a broken client never loses a code; then, in one
step, the code is found, room is checked (a refusal for room leaves the code live), and the code is burned.

- The new key then has **ten minutes to register ONE passkey**, and can do nothing else. A key that
  registered none when its window closes is removed. More passkeys for a browser are added only from a
  session already unlocked with an earlier one.
- After that every member session needs a **member unlock** with that passkey, which lasts 30 days by
  default (1 to 90), because a member only reads. A key without its passkey can read nothing beyond its
  own join answer (the member's name and how many registries) and the passkey's name while it registers one;
  after the window, without the passkey, it can read nothing at all.
- If a session is refused (`4403`), the browser keeps its key and says so: a relay could forge that close,
  so a key is only ever forgotten by the person's choice or a sealed revocation (phase 5).

**Already a member?** The browser signs in first, then spends the new code inside its session. A
single-use code is burned whatever happens next; one made for a different member, or for a new member, is
refused and the owner is told (owner decision Q5). A multi-use (sharing) code spends nothing on a redeem, so
reopening a workshop link costs nothing, and a member it was not made for is refused without telling the owner
(below). Q5 is enforced for a browser that signs in first; a
browser that joins instead becomes whichever member the code names, once it has proved one of that person's passkeys (or the owner marked the invite for a new passkey), which is what the code and the person allowed.

**What a member can reach** is a **separate route table**, `/v1/shared/*`: their own summary, the signed
manifests and items of the registries they hold now, redeeming a code, registering passkeys and unlocking,
and leaving. Every request re-checks their grants, so a revoke works on the very next request. Members
never see each other (Q14) and never share onward (Q16).

**Bounds.** 128 members and 512 member keys per publisher, 200 keys per member (a sharing code makes a member per exchange, so a leaked one is bounded by its cap, its
time limit and the 60 an hour, and fills members only until the owner ends it), 64 live shares, 64 registries per share, 60 successful joins
and redeems an hour per share, 10 failed joins a minute per peer on the direct carrier. A full publisher refuses a
join and leaves the code live. A member key unused for 90 days is removed; the member stays. Until the sweep reaches it, such a key is already
refused (`4403`) and opening a session never refreshes it: one predicate decides both.

### Sharing mode (owner decision 2026-12-21)

The owner's words: _"private we can allow sharing mode, where a one time code will allow any client to exchange for an perma
identity with it, much like v4's design. the code can be controlled to allow X number of exchanges or time limited or
both, and ppl who are all registered won't count against the limit."_ A **sharing code** is a share with
`uses: { "kind": "multi", "cap"?: n }` and no person named.

- **Each exchange is its own identity.** A browser that opens the link joins as a NEW member, named after the code and
  numbered ("workshop 1", "workshop 2", the next free number if the owner already holds that name; `exchangeName`),
  with its own browsers and passkeys, listed under the code that made it (`viaShareId` on the member). No proof is
  asked, because nobody is being claimed. The owner can rename or remove each one alone, like any person.
- **The limits.** A number of exchanges (`cap`, 2 to 200) and/or a time limit (15 minutes to 30 days). The mint refuses a
  code with neither, and "no time limit" exists only on a sharing code that has a cap: the API refuses a single-use invite
  with no time limit too, because that would be a forever invite for one named person (the app never makes one). The CLI's
  `--multi` takes a cap of 50 when none is given, and needs `--expires` or `--cap`; it is never silently unlimited.
- **An exchange counts when its join COMMITS.** A join that is refused or fails (a browser key already registered here, a
  registry taken away meanwhile, a failed write of the member) spends nothing. Admission only checks that the cap has a
  place left, counting the joins already in flight, so the cap is never passed; a place is held for up to 30 seconds or
  until its join commits or fails, and a code whose last places are all held answers like a spent one while it stays live.
  So a cap of 30 means at most 30 identities, and a stranger who cannot finish a join cannot use the cap up. The one thing
  admission does count is the hourly limit (60 an hour per code), which is what limits a stranger. A join whose
  identity could not be written after the use was saved stays counted (burn first), as a single-use code does.
- **The counters are bounded.** A code's count stops at 1,000,000 and its history keeps the latest 50 exchanges (the whole
  count is `used` on the share's view), so a busy code with a time limit and no cap can never write a share file the
  schema refuses, and the lists the owner reads (the app's Members screen, `fy registry shares`) load however many people
  exchanged it. The history is trimmed to the latest 50 on every write, and a share file holding up to 1,000 is still read
  (and trimmed as it loads), so a share this build wrote always loads and never takes the owner's controls down. The app
  and the CLI say how many earlier uses are not listed. A time-only code has no cap: its limits are
  the 60 an hour, the 128 members and 512 browsers of the publisher, and its time limit or End code.
- **A name another invitation holds is never taken.** An identity's name is the code's name and the next free number; a
  user ID a live named invitation holds for someone who has not joined, or a join in flight holds, counts as taken. A
  lookup of a user ID (`GET /v1/registry-members?name=`) answers the person an invitation reserved it for before a member
  that happens to hold it.
- **When a code stops.** A code that is spent or ended records when (`endedAt`), and the sweep forgets it 30 days after
  THAT (or after its expiry), never from its last use: a code with no time limit can sit idle for months and still take its
  last exchange, and ending an old code keeps it listed as ended until the normal sweep. While any code is live the agent
  browser refuses to act on the app's pages (Never show it to an agent, docs/pairing.md), so a 30 day code or a capped code
  with no time limit keeps agents off the app until it is spent, ended or over; spending or ending it closes that
  interval at once, whichever act did. A new code's interval opens only once its write has succeeded, before the link is
  returned, so a mint that fails leaves none; a failed End keeps the protection for links already issued, and a join that
  fails writes through the same queue as a mint, so it can never switch off the guard for the code made meanwhile.
- **Registered people do not count.** A browser that already belongs here and opens the code inside its own session
  (`POST /v1/shared/redeem`) is recognised and spends nothing when its member either was made by this very code or
  already holds every registry it gives. It is given nothing (a registry the owner took from it stays taken). Any
  other member is refused (`share_other_member`), the code stays live, nothing is counted and the owner is not told:
  a code for strangers never widens an existing person. A browser whose storage was cleared has no key to prove, so
  it exchanges again as a new identity and counts once more.
- **End code** (`DELETE /v1/registry-shares/:shareId`) stops new exchanges and leaves every identity it made. The owner
  removes one identity (`DELETE /v1/registry-members/:memberId`, it does not end the code) or all of one code's
  (`DELETE /v1/registry-shares/:shareId/members`, after one confirmation). **Remove all runs on the daemon**, in the
  queue the joins run in: it removes every identity the code made at that moment, including one made after the list the
  app loaded, and refuses any join of that code that was admitted but has not committed. It reports how many went and
  each person who could not be removed, keeps going past a failure, and asking again finishes the ones that failed. A
  person whose removal could not be saved stays listed (memory matches the disk), and the app keeps a "Try removing N
  again" on the code from the reported failures, whatever the lists then show. It never says everything was removed
  when something was not.
- **An identity left with no browser** because its passkey window closed without one is removed by the sweep and frees
  its place and its name; a person the owner invited by name stays, as before.
- **Removed people lose access, not their copies.** When a removed person's browser is refused, its installed copies on a
  paired machine show "The publisher ended your access. No more updates." with **Remove** (the ordinary uninstall),
  under the Access refused panel; they keep working until removed.
- **Kept:** the code shown once, only its SHA-256 stored, the hourly limit of 60 exchanges per code, and the passkey step-up
  for minting.
- **What existed before this change:** the hash-only code, expiries up to a day, single use or many, the hourly limit, the
  passkey step-up, End code, removing one person, the Access refused panel (kept, never forgotten) and the install records
  that stay installed. What changed: many-use no longer means one shared member, expiries 7 and 30 days and "no time
  limit" were added, redeem by a recognised identity is free, the sweep drops empty sharing identities, and the ended-access
  sentence with **Remove** was built. Not changed: the join wire, `join-options` and the passkey window.

### A member's name is their user ID

A member's name is the **user ID** the owner knows them by, and it is unique on this machine. On the wire it is
still the `label` of a member and the `name` of a person in a mint, so nothing already built has to change.

- **One name, one person.** Two names are the same ID when `memberNameKey` (protocol) gives the same text: Unicode
  NFKC, trimmed, inner whitespace collapsed, case-folded. "Alice", " ALICE " and "Ａｌｉｃｅ" are one ID. NFKC also
  makes "bob²" and "bob2" one ID, so the stored spelling is what a screen should show. The schema refuses what a
  person cannot see or read as one name, each with its own message: hidden and format characters, private-use and
  unassigned code points (some fonts draw them as nothing or a box), and a name that mixes scripts the way a
  look-alike does. A name may be in any one script, and may add Latin to the East Asian sets that are written
  together (Japanese: Han, Hiragana, Katakana; Chinese: Han, Bopomofo; Korean: Han, Hangul), as Unicode's "highly
  restrictive" rule has it; digits, spaces and punctuation belong to no script. So "Аlice" with a Cyrillic А and
  "bοb" with a Greek ο are refused. **A gap remains:** a name written wholly in one script can still look like
  another (an all-Cyrillic name that looks Latin), and no check here catches it. Only the owner types names, and a
  joiner never picks one. The members file refuses two members with the same key. Every write checks the schema
  first, so a duplicate is a refusal with nothing written (`store_damaged`, "members.json was not written"). A
  file that already holds one (written before names were IDs) is upgraded, below, not called damaged.
- **Mint names a person by ID.** `member` takes `{ "name": "Alice" }`: whoever holds that ID is reached
  (`existing`), and an ID nobody holds makes a new person. The older arms stay accepted. `{ "kind": "new",
"label" }` for an ID that is taken is refused `409 member_exists` with the `memberId` that holds it ("Someone
  here already has the user ID ‹id›. Pick another."), so a mint never makes a second person of the same ID. A
  **sharing code** takes a name too, but it is the CODE's name, not a person's: nobody holds or reserves it, a member
  may have the same name, and every exchange makes a new person named after it ("workshop 1", "workshop 2"; see
  [Sharing mode](#sharing-mode-owner-decision-2026-12-21)). A sharing code can never name an existing member.
- **A new ID is reserved.** An invite for an ID nobody holds yet holds it, as the shares themselves do (nothing
  is stored apart): the ID is held while any live share that names the person has not been used, and while a join
  with it is in flight, and lets go by itself when every invite naming them is used up, ended or expired and they
  have no browser. Removing a person who never joined frees the ID too. Once someone joins, the ID is theirs.
- **Rename keeps the person.** `PATCH /v1/registry-members/:memberId` needs an ID nobody else holds or has
  reserved (`409 member_exists`); a person may change the case or spacing of their own. The `memberId` keeps
  every browser, registry and passkey, and codes already minted still reach them. The rename is audited as
  `registry.member.renamed` (member id only; the old and new names are the owner's own text).
- **Asking first.** `GET /v1/registry-members?name=Alice` also answers `match`, the `memberId` that holds or
  has reserved that ID (nothing else, no name), so a share sheet can say "Alice is already in" before it mints.
  The same capability as the list; any other query parameter is a `400`.
- **Upgrading a machine that already has twins.** A `members.json` written before names were IDs may hold two
  people of one name. It is not damaged: the first read keeps the **oldest** member's name and makes the later
  ones "‹name› (2)", "(3)", … (within 80 characters). Nobody is merged, and no browser, registry or passkey moves.
  The original file is kept as `state/registry/members.before-unique-names.json`, then the new one is written
  atomically, once; a crash before that leaves the old file and the next boot does it again. A name that was
  already unique never changes, and no one is given an ID someone already held (so a file with "Alice", "alice" and
  "Alice (2)" becomes "Alice", "alice (3)" and "Alice (2)": the second is renamed to the first number nobody holds).
  The backup is never replaced: when the plain name is taken by a different file, the next is numbered
  (`members.before-unique-names.2.json`). The upgrade runs in the same queue as every other write, and only
  after its write succeeded is each rename audited (`registry.member.renamed`, `reason: "duplicate-name"`, IDs
  only) and the owner told once; if it cannot write, the members file is refused as unreadable, with nothing
  half-done and nothing audited, and the next boot tries again. The notice: "2 people had the same user ID, so the later one was renamed: alice → alice (2). Each still signs in with
  their passkeys. Rename or remove whichever is wrong in Sharing › People." (for several people: "Several people had the
  same user ID, so the later ones were renamed: …"). **GAP:** the notice has no path to the app yet. The daemon
  holds it for its own log (`bootNotices`, stderr), and no route or event carries it to the owner's browser, so the app
  cannot show it once. The sentence is final so that the day a channel exists nothing about the words changes.
- **A person's passkeys.** The daemon can list ONE person's passkeys across all of their browsers
  (`MemberPasskeyService.passkeysOf`). It is an internal read, not a route. A passkey's WebAuthn `user.id`
  is unchanged: a passkey belongs to a browser's member key, not to the person. The `user.id` stays per browser on
  purpose: a passkey manager that syncs would let one browser's registration overwrite another's if two shared a
  `user.id`, so the people of one ID would lose each other's passkeys. The join flow gained the proof below, which
  uses this read to find every passkey that can vouch for the person.
- **Removal is final.** Removing a person writes the members file first, then ends the invites that name them. If
  either write fails, the person is already gone in memory and their sessions are closed; asking again finishes
  the writes, and a restart does too (the person is gone from the file, the invites are still live to end).

### Joining as someone who is already here

A share code for a person who already has a passkey is **not enough** to add a browser to them: whoever held a
forwarded invite for Alice would be Alice. So a later join **proves** the person first, and nothing is filed and no
code is spent until the proof holds.

1. The browser asks `join-options` with the code ([relay-protocol.md](relay-protocol.md) §14). The answer is one of
   `join-open` (no proof wanted), `join-challenge` (prove one of these passkeys) or the one generic refusal.
2. For a challenge, the app has the browser sign it with ONE of the person's passkeys. `allowCredentials` is the
   passkeys that person has made at this page's origin, **newest first, up to 64** (and at most 12 KiB of ids, so the
   sealed answer always fits), so a passkey synced to this browser, a passkey made on a newer browser, or one on a
   phone through its hybrid QR code, just works. (A step-up lists at most 8, one device's own passkeys; a person
   spans many devices, so `join-challenge` has its own larger bound.)
3. The browser sends `join` with that assertion. The daemon checks it exactly as an unlock does (origin, rpId, a
   challenge bound to this join, user verification as the unlock rule asks, and the signature counter), against the
   passkeys of THIS person only. Only then is the code spent and the browser's key filed.
4. That browser then registers its **own** passkey, in the usual ten-minute window. **Passkeys stay per browser**: a
   passkey's WebAuthn `user.id` is still its browser's member key id and never changes, so a synced password manager
   still never replaces one browser's passkey with another's.

The challenge is random, held in memory for two minutes, and issued per (share, browser key). It is spent when a `join`
arrives, whether or not the assertion verifies, so replaying a captured assertion, or an assertion made for another
share or another browser key, proves nothing. A failed or missing proof is the uniform refusal: the code is **not**
spent, the browser is **not** added, and the browser cannot tell why. A passkey of a revoked person or a removed
browser is no longer on the list, so it cannot prove either, and another person's passkey is refused. The Q5
cross-member refusal is unchanged.

**The app shows the sentence, the wire does not.** The daemon answers `join-refused` and nothing more. The app, which
knows from `join-challenge` whose passkey it asked for, says it (&B131 B3, `join-screen.tsx`). Every name is the
person's user ID with hidden characters spelled out (`revealHidden`); ‹machine› is the host of the link, on every
screen, because the machine has not named itself before the join: one name from the first screen to the last.

- **The heading** is "You're signing in as **alice** on ‹machine›." on every screen after the Join tap.
- **A first invite** (`join-open`): once joined, "Create a passkey for **alice**. You'll use it to
  sign in here." The join answer is what names the person, so this line is shown after the join, not before.
- **A later invite** (`join-challenge`): "Sign in with your **alice** passkey to add this browser." and a **Sign in
  with passkey** button. The challenge is asked for on the **Join tap**, never on page load, and the passkey on the
  tap after it, because a browser only opens its passkey sheet from a tap. Nothing is filed until then.
- **No passkey here:** "This invite is for **alice**. Use alice's passkey (on another device: choose "use a phone or
  tablet"), or ask the person who sent you this link to let you set up a new one." with **Try again** (asks for a
  fresh challenge) and **Back to start**. It is shown when this browser has no passkey the daemon listed, when the
  person dismisses or times out the browser's sheet (a browser says all three the same way on purpose), and when the
  daemon refuses the proof: a wrong passkey and an expired challenge look the same as a dead code on the wire. ‹owner›
  is "the person who sent you this link", because the owner's own name is not known before joining.
- **On a relay** the same screens appear: `join-options` and `join` are each their own session, over the same carrier
  walk as a plain join (direct first, then the rendezvous), and only a transport failure moves the walk on. The two
  sessions carry the same browser key, because the challenge is per (share, browser key).

#### Lost devices: "They need a new passkey"

A person whose every passkey is gone (a lost phone, a wiped laptop) cannot prove anything. The owner can mark ONE
invite **"They need a new passkey"** (owner decision D8), at mint (`newPasskey: true`) or on a live invite
(`PUT /v1/registry-shares/:shareId/new-passkey`; `DELETE` takes it off). Putting it on needs the owner's fresh
`share-registry` passkey, because it widens who a code can add. Such an invite joins like a first join, with no proof,
even though the person exists; the browser then registers its own passkey as usual.

- **It is never automatic.** Nothing sets it but the owner's own request. When the person has no passkey left, the
  mint's answer carries `noPasskeyLeft: true` so the app can pre-tick the box, but the owner still marks it.
- **It is per invite and single use.** The invite burns when used, taking the mark with it.
- **A multi-use code is refused it** (`400 new_passkey_multi`): a mark that opens a code for many browsers is a hole,
  so make one single-use invite per browser. An invite that is no longer live cannot be marked (`409 share_not_live`).
- **A ferret may not mint or mark**; it may list, as for every share route.

#### The decisions behind it

- **A sharing code needs no proof.** Every exchange makes a person of its own, so there is nobody to prove, and
  nothing a person can skip (their passkey, or an open window) closes it. It never takes the D8 mark.
- **An existing person with no passkey and no D8 mark is blocked.** The join is refused (the code stays live) rather
  than opened by default. The owner marks the invite, or mints one that does. A second invite for a person who
  has not joined (`memberKind: 'new'`) joins freely **only while a browser of theirs is inside its passkey window**
  (the owner made two invites and the second arrives while the first browser is registering); once no window is
  open, the person is as good as one who existed and the invite is blocked until the owner marks it.
- **`join-options` tells a holder of a live code three things:** the person's name (which the invite names anyway),
  the credential ids of the passkeys that can answer (ids, never keys), and that the code is live. It is the price of
  letting the browser pick the right passkey, and it needs only the code. It spends nothing and issues at most 16 live
  challenges per share, 1,024 in all.
- **Passkeys do not move between people or browsers.** Joining by proof proves the person; it does not copy anything.

**Audit** ([audit.md](audit.md)): `registry.member.join-proved`, `registry.member.new-passkey-used`,
`registry.member.join-proof-refused` (at most one a minute per share), `registry.share.new-passkey-marked` and
`registry.share.new-passkey-cleared`. IDs only; never the code, the challenge or the assertion.

### Built in 2b-1: shares and members on the publisher

The publisher daemon keeps two files, `state/registry/members.json` and `shares.json` (directory 0700, files
0600, atomic writes, a `schemaVersion`, zod-checked on read; a damaged file is an error, never reset). Only the
SHA-256 of a code is stored.

- **Admission** (`registry-members/admission.ts`) is relay-protocol §14 step 2 as one synchronous function:
  constant-time find against every share and a dummy, live/expired/ended, room (128 members, 512 keys, 200 per
  member), the share's hourly count (60), burn or count a use, reserve a key slot. Room and hourly refusals
  leave the code live. `commit` and `release` finish a reservation; a failed persist leaves the code spent.
- **A reservation can be voided.** A reservation lives 30 seconds, then lapses and frees its slot. A revoke,
  a registry taken from a member or deleted, and an ended share void the reservations they touch in the same
  queue, and a `commit` refuses a reservation that is no longer held. A commit also files only the registries
  that the share still gives and that still exist, and a join for an existing member needs that member to be
  there, so nothing the owner removed comes back through a join already in flight. Whoever admits MUST commit
  or `release` in a try/finally.
  Taking a registry away from a person, or deleting it, while they are mid-join refuses that WHOLE join, by design:
  the joiner is refused and the code stays spent, so the owner mints another.
- **A burn is on disk before the answer.** Every admission that changed a share (a burn, a counted use, a Q5
  refusal) returns `persisted`, a promise for the write; the caller awaits it before replying, and
  `flushed()` waits for every queued write. A failed write still leaves the code burned in memory.
- **The share list is bounded.** A share that has been over for 30 days is forgotten on the next write or
  sweep, the stored list holds at most 500, and a mint past that is refused with a sentence.
- **Redeem rules (owner decision Q5).** A single-use code burns before it is compared with the redeeming
  browser's member; another member, or a code made for a new member, is refused and the owner is told
  (`registry.share.cross-member`). A sharing code spends nothing on a redeem
  (below): an identity that holds what it gives is recognised, and any other member is refused without counting or
  telling the owner.
- **Sweep.** Passkey-less keys are removed when their 600 s window closes and idle keys after 90 days; a timer
  adapter calls the pure sweep every minute.
- **Owner routes**, all `sharing.use`: `POST/GET /v1/registry-shares`, `DELETE /v1/registry-shares/:shareId`,
  `DELETE /v1/registry-shares/:shareId/members` (remove every identity a sharing code made, run on the daemon),
  `PUT|DELETE /v1/registry-shares/:shareId/new-passkey` (the D8 mark, above),
  `GET /v1/registry-members`, `PATCH|DELETE /v1/registry-members/:memberId`, and `DELETE` of one browser or one
  registry of a member. A ferret may list and nothing else. Minting needs a fresh `share-registry` passkey from a
  governed caller, claimed atomically. The code and link appear ONLY in the mint's answer. Minting is refused
  (`share_link_unavailable`, 503) only when **no carrier** reaches the daemon from another person's browser:
  no address another device can dial and no rendezvous it can discover (`registry-members/link-target.ts`, fed
  the same `discoverableRelayUrl` that decides whether pairing draws a QR, so the two cannot disagree). The
  sentence says that and what to set — turn on the hosted relay (`{ "kind": "relay", "source": "discovery" }`,
  not switched off), or bind and set `publicUrl` — so no code is spent on a link nobody else could open. Two
  cases stay refused as pairing refuses them: a wildcard bind with no `publicUrl` (no address to put in `url`),
  and a machine reached only through a **self-hosted** relay, which a stock browser cannot discover
  (pairing's declared GAP, mirrored rather than widened).
- **Revoke writes first** and is idempotent. Closing a removed member's live sessions is built in 2b-2 (below).
  Deleting a registry also removes it from every member and share.
- **CLI.** `fy registry share <registry...> (--member <name> | --to <person>) --expires 15m|1h|3h|8h|1d
[--multi [--cap N]]` prints the link once with a locally drawn QR; `fy registry shares`, `fy registry unshare`,
  `fy member ls|rename|revoke|forget-key|take`. `--json` prints one payload; the code is in the mint's only. `--to` warns what the link opens BEFORE it
  makes one and asks y/N; `--yes` skips the question and is required off a terminal.

### Built in 2b-2: join and member sessions on the publisher

The browser reaches the publisher on the same carriers a device does; the relay's sequence-1 union
now has `join` and `member` ([relay-protocol.md](relay-protocol.md) §14 "Member sessions").

- **Join** (`registry-members/join.ts`) is a record, never a request. The order is contract: the per-peer
  budget of FAILED joins (10 a minute, direct carrier only), the stateless checks (code, member key, box key,
  client name, the proof over this session's transcript), then the 2b-1 admission, then AWAIT the write of
  the burn, then `commit`, then the sealed `joined`. A reservation is committed or released in a `finally`.
  Every refusal is the same refusal, and both outcomes are padded to `MEMBER_JOIN_OUTCOME_BYTES`. One
  attempt per session, then `4440`.
- **A member session** proves the filed key. An unknown, revoked or idle key, or a bad proof, is the one
  `4403`. Accepted, it answers `authenticated` and serves requests from the **member route table**
  only.
- **The member route table** (`/v1/shared/*`, `registry-members/shared-routes.ts`) is a separate table
  the main router never contains. A member principal meets no minimum of the main table, the main
  dispatcher refuses it `403` before routing, and a test sweeps every route of the main table to prove
  it (and that no device credential reaches `/v1/shared/*`). Ten routes: passkey options and register,
  unlock options and unlock, then `GET /v1/shared/me`, a registry's manifest (`ETag` is the revision,
  `304` on a match), an item's signed version list (3d-2), an item, `POST /v1/shared/redeem` and `DELETE /v1/shared/me/keys/self`.
  Every request re-checks the member's current grants, so a revoke applies to the very next request.
- **Member passkeys** (`registry-members/passkeys.ts`): before the first unlock a key may register ONE
  passkey, and only in its own ten-minute window; after an unlock it may add more. One assertion unlocks a
  browser for `registries.memberUnlockDays` (default 30, range 1–90; read at start, set in the daemon's
  config file), kept in `state/registry/member-unlocks.json` so a restart does not ask everyone again.
  Member passkeys live in `state/registry/member-passkeys.json`, apart from the devices' file. A not-unlocked
  member reaches only unlock and, in the window, passkey registration.
- **Redeem** awaits the write of the burn before it answers anything — a Q5 refusal and a redeem that
  adds nothing included — and commits or releases its reservation in a `finally`.
- **Revoke closes sessions.** Removing a browser, revoking a member or deleting a registry ends the
  member's live sessions with `4403`, after the write. A browser that **leaves** (`DELETE /v1/shared/me/keys/self`)
  gets its `200` first and then `4440` (concluded), never `4403`, so it can tell "I left" from "I was refused";
  the key's other sessions end with `4403`. The idle and passkey-less sweep that 2b-1 built runs in the
  daemon and now has sessions to close.
- **Audit** ([audit.md](audit.md)): `registry.member.joined`, `registry.member.passkey-added` (both kept),
  `registry.member.unlocked` and `registry.member.join-refused` (general; at most one a minute per carrier, with a `count`). Never the code, a key or a proof.
- **Not in 2b-2:** the app (built in 2c) and the end-to-end test with a real browser (built in 2d). Known limit: after a
  revoke the member's rows in `member-passkeys.json` are not removed when the member is (the closer is not told
  key ids), which is harmless because every request re-checks the key.

### Built in 2c: the app for members

**Owner, in Sharing › My registries.** A registry's **Publish skills** (&B131 A3) lists every skill on this
machine once, by its SKILL.md path, with where it lives ("account claude-work", "project app", "Ferretry"), says which
ones the registry already holds and their version, and publishes the rest through the same Add to registry sheet, aimed
at that registry; it reads `GET /v1/skills`. Its **Invite people…** sheet (&B131 B3) has one field, **Their user ID** (help: "Unique on this machine. They'll
create a passkey under it and sign in with it. The same ID always means the same person."; placeholder "e.g. alice"),
and no new/existing choice. As the owner types it lists up to five people already here whose ID holds the text
(those that start with it first); nothing is listed once the text is exactly someone's ID. Under the field one line says what the ID
means: for someone already here "**alice** already has access here (2 browsers · Team skills). This invite reaches
the same person: they sign in with their alice passkey."; for an ID nobody holds "New user ID. The person who opens
this invite creates a passkey for **alice**."; for an ID with a hidden character the daemon's refusal ("A user ID
can't contain hidden or invisible characters. Type it again.") and no invite. The app sends the typed ID as the
member name and the daemon decides whether it is a new, an existing or a reserved person. A single-use invite for an ID
somebody has reserved shows the daemon's 409 `member_exists` sentence ("Someone here already has the user
ID **sam**.") plainly. **GAP:** an ID reserved by an invite nobody has used is not in the people list, so the
sheet calls it "New user ID" and the daemon's 409 is what stops a second invite for it.
The warning "whoever opens this can read everything they can read" is shown before anything is made, for 15 minutes, 1, 3 or 8 hours, 1, 7 or 30 days, for one person or a sharing code (the sheet's second choice, see Sharing mode). It asks for a passkey
(act `share-registry`) and shows the link **once**: a QR drawn in the page, Copy link, a countdown and **End this code
now**. The app keeps and logs nothing about the code. **People and codes** lists each person, titled by their
**user ID** (the row's title is the ID itself, with no repeated "User ID" label), with their registries and browsers (remove one browser, take away a registry,
revoke the member with the plain sentence of what stops) and the shares (live, used, expired).

**They need a new passkey (D8).** For a person who is already here, on a **single-use** invite only, the sheet offers
the checkbox "They need a new passkey (lost or new device)" with the line "Only tick this if alice can't use their
passkey any more. Whoever opens this invite can then sign in as alice." It is **never automatic**: it is
unticked unless the person has no passkey on any browser, in which case it is pre-ticked with "alice has no passkey
left, so this invite lets them create one." and the owner can untick it. The app works that out from the people list,
because the daemon only reports `noPasskeyLeft` on the mint answer, after the choice. A many-use invite never offers it (the daemon answers 400 `new_passkey_multi`).

**Change user ID.** Each person's row has **Change user ID**. The form says "alice becomes alicia. They keep
their browsers, passkeys and installs." It calls `PATCH /v1/registry-members/:memberId` with `{ "label" }`. An ID
someone holds answers 409 `member_exists` and the form stays open with "Someone here already has the user ID **sam**.
Pick another." Any other failure closes the form with the plain failure line.

**Subscribing is by link.** **Subscribe with a link** is a paste field at the top of Sharing › Subscriptions, and only
there: My registries is the publisher's page and has neither it nor Install from a file. Subscribing installs nothing.
The context rail's Skills and MCP lists carry no link of their own (&B131 A1). A `/join` link (any app origin; read by path and fragment) opens `/join` with its
fragment, the same page the phone's camera opens, so there is one way in. A link whose fragment does not parse says
"This link is damaged or incomplete. Ask for a new one."; a pairing link says it links a device; anything else says it
is not a registry share link. **Install from a file…** lives under **More** next to the paste field, for offline swaps. There is no in-app
QR scanner; the camera app already opens the link.

**A second link in the same tab is read, not left behind.** The join page re-reads the address when it changes (the
paste field's navigation, or a pasted `hashchange`), strips the fragment with `replaceState` at once so the code is
not left in the address bar or history, and starts the join flow over for the new link. The router's own state is
dropped by that `replaceState`, the same as the pairing link.

**Member, at `/join`.** The page is routed by its **path**, never by the fragment shape, because a share fragment also
matches a pairing fragment. The browser makes a non-extractable Ed25519 member key and an X25519 box key **for that
publisher**, proves the publisher against the link's fingerprint before sending anything, sends one `join`, and
keeps the keys only after `joined` (IndexedDB `ferretry-member-keys`, keyed by the verified daemon id). It then asks
for the one passkey inside the 10-minute window, with a countdown said before it ends, and unlocks. A key the
publisher refuses (`4403`, or `401` on an open session) is **marked, never deleted**: the person sees "Access refused"
and chooses **Try again** (asks once more with the kept key, and takes the mark off if the publisher answers; one
refusal can be a dropped connection, and a forged `4403` must not nudge anyone to delete a key), **Join with a new
link**, or last **Forget this registry**. Leaving answers `200` and is never shown as a
refusal. A browser that already has a key opens a member session and redeems the code (`share_other_member` and
`share_new_member` have their own sentences).

**Subscriptions (online only): a store page per publisher.** One line under each publisher says that nothing installs
or updates by itself: "Install what you want; each install stays on its version until you update it." Every item is a
**store row**: its name and kind (`pdf-tools · Skill`), one line of what it is, and on the right **Install** (when this
browser has a paired machine to install on; it opens the item's review and install hand-off) beside the version the
publisher lists (`v3`). Once a paired machine's install records hold the item, the right side is a status chip that
carries the versions, so the title never does and no version is said twice, then the acts. One row on a desktop, at
most two on a phone, every target at least 44 px, no sideways scroll:

- **v2 installed**: the machine holds the version the manifest lists. Nothing else is offered.
- **v1 installed · v2 available**: the manifest lists a newer version. **Update** and **See changes** (the diff this
  machine computes, shown before anything is written) sit beside the chip; one **More** (⋯) menu holds **Stay on v1**,
  **Skip this version** and **Move to version…** (any version the publisher still offers, newer or older), each with a
  line saying what it does. **Stay** is `hold`: keep v1 and stop asking about every newer version until **Ask
  again**. **Skip** is `skippedVersion`: hide only the version now listed, so a newer one asks again. They are not
  the same, and both are kept.
- **v1 installed · Staying on v1** / **Skipped v2**: the person said no to the listed version. **Ask again** clears the
  choice. See changes (after a skip) and Move (in More) stay open. Stay and Skip are
  `PATCH /v1/registry-installs/{scope}/:installId` (`hold` / `skippedVersion`) and touch no file, so they take no passkey.
- **v3 installed** when the publisher has since taken the newer version back: only **Move to version…** is offered, in
  More. In the Move list the installed version carries a check and "Installed" at full contrast.

Update and Move open a sheet that fetches the version from the publisher, verifies it in the browser, and sends it to
the machine that holds the install through the installer's own `/preview` and apply routes (no route is added for
this): the machine answers what changes and the app shows it; the one button that writes (**Update · confirm with
passkey** or **Move · confirm with passkey**) asks for a fresh passkey exactly where the installer requires one. A
version other than the listed one travels with the publisher's signed version list, and an older one is sent with
`allowOlder`. If the install was edited on the machine, the preview answers `registry_install_edited` and the sheet
shows one neutral notice ("Not updated. You edited SKILL.md.", not an error: nothing failed) and offers **Keep my edits** (nothing changes) or **Replace my edits** (the same preview again with `replaceEdited`). If the
machine reads the version as something other than the one the publisher listed, the sheet refuses it in one sentence.
Nothing here ever runs on its own. **Unsubscribe** (was Leave) stops showing the publisher; what you installed stays and
keeps working. Each publisher shows the person's own label and the first 20 characters of its
fingerprint. Every manifest and item is verified before it is shown. **An item that opens must be the one the list names**: after the item verifies, its id
and version have to equal the entry the person tapped, otherwise it is refused ("This item is not the one the registry
lists, so it was not opened.") and nothing from it is shown. **Withdrawn items are said, not hidden**: each registry
block counts them ("2 items were withdrawn by the publisher") and offers none. An item a paired machine installed that is
now withdrawn is matched by item id against that machine's install records and named from the record (the list names
withdrawn items by id only), in one sentence: "pdf-merge was withdrawn by the publisher. If you installed it, it keeps
working but gets no updates; it can't be installed again." The count then says "1 more item". With no machine to read,
only the count shows. A name the publisher chose is shown with hidden and format characters marked. An item opens in the phase 1c review, and
**Install on a machine** hands the signed manifest and item to the member's **own** daemon's install preview, which
verifies them again. The offline library is built: [Offline copies in Find](#find).

### The app: public registries

Sharing › My registries offers **Make public…** on each registry. The sheet explains that anyone
can read and install it without a code or sign-in. Making it public asks for the owner's fresh
`publish-registry` passkey through the ordinary carrier. The returned link and locally drawn QR
stay in the sheet until it closes. The relay notice explains what the relay sees. Public registries
have a **Public** chip and **Stop sharing publicly**; stopping asks for no further confirmation.
Copies already taken stay.

The `/registry` page takes its code-free link fragment from the shell, which removes it from the
address and history before rendering. It opens a guest session pinned to that publisher and registry,
verifies the manifest and each opened item, and uses the subscription store row and existing signed
file review. **Install** asks for the person's own paired machine. That machine verifies the bytes
again and applies the normal safety signals, public wait and passkey rules. Code plugins are refused.

**Follow** saves a guest subscription beside member subscriptions in the same browser database,
under a distinct publisher-and-registry key. It saves no member key or other credential and installs
nothing. Sharing › Subscriptions and Find read followed public registries live. Public copies are
online only. An unavailable, private or unknown registry says **“This registry is not available.”**
**Stop following** removes only that public subscription, leaving memberships and other follows intact.

### The skill and MCP rows (registries 3b, reworked by &B131 A1)

The context rail's **Skills** list and its **MCP** list draw every item with **one** row
(`features/registries/registry-item-row.tsx`). Since &B131 the side panel lists **what this session can use** and nothing
on a row publishes: a list of what an agent has is not a shop (owner, 2026-11-02: "the side panel should show skills
ACTIVE in this session … the add button is too overloaded").

- **The Skills header** says it in words: "16 active in this session · Claude · inserts /name · account ‹runtime›"
  (`activeSkillsLine`). The count is the skills no same-named skill elsewhere overrides.
- **Left**: the name in mono (tapping it still inserts the invocation), where it came from, a version chip when one is
  known, and one truncated description line (the full text is its tooltip, and **Open SKILL.md** shows the file).
  Hidden and format characters in any name, publisher or registry name are marked.
- **Where it came from**: **This project** (the project's skills folder, so every session in that folder has it),
  **This account** (the account's own skills folder) or **Ferretry** (built in). A skill another one of the same name
  overrides stays listed, dimmed, with "Not active: the skill of the same name in ‹place› wins".
- **Version chip**: `v3` for an item in one of **this machine's** registries (the newest version it holds); for an item a
  registry install wrote, **from ‹publisher› · v2** (the version it is pinned to; the tooltip names the registry). No
  chip when no version is known. A withdrawn item is not held, so it shows none.
- **Which registry holds an item** is read from the registries list the machine already answers, by source: the
  `SKILL.md` path (a list that only knows a skill's name matches by name) or the MCP server id. No new route.
- **Right: only ⋯** (44px). There is no Share and no Add on the row, and the side panel has no "Add from a link…".
  The ⋯ holds, in order:
  - **Open SKILL.md** or, on an MCP row, **Show details** / **Hide details** (so
    every MCP row has a ⋯);
  - **Publish in ‹default registry›**, one tap with Undo
    ([The app (registries 3c-4)](#the-app-registries-3c-4)). Once a registry
    here holds the item, **Publish in another registry…** too. Only for items this machine could share, never for what
    someone else's registry installed;
  - **Share…**, for this machine's own items: **Send a copy** makes a download link; where a registry holds it,
    **Invite** opens that registry's existing invitation. Neither choice gives access until the owner confirms it;
  - **Uninstall**, for registry installs only, with the same confirm ("Uninstall ‹item› from ‹place›?"). With several
    installs there is one per registry, "Uninstall (from ‹registry›)". The daemon removes exactly the files the install
    recorded and refuses one changed since, so a skill somebody wrote by hand never gets the item.
- **Registry versions live in Sharing › My registries**. The row's Share choice can also open an invitation to a
  registry that holds it; an invitation grants every item in that registry, which the choice says before opening it.
- **Show details** (MCP) opens a few plain lines under the row from the inventory the list already read: what it runs
  or its address, where it is declared, its project, the harness, and which runtimes see it with their approval. The
  address has no query and the program no arguments by construction, and hidden characters are marked.
- A row never shows a secret value. The side-panel lists have no paste field or **Install from a file…**: they are in
  Sharing › Shared with me.
- **A running Claude Code session picks up a newly installed skill** in an existing `skills/` folder without a restart.
  A `skills/` folder that did not exist when the session started needs `/reload-skills`
  ([Claude Code skills](https://code.claude.com/docs/en/skills)). Codex: see the finding below.

### + Add skills, the page (&B131 A2)

In 5.0 the page is Registries' (`plugins/registries/app/features/add-skills/`, screen `add-skills` at
`/d/<daemon>/ferrets/<id>/add-skills`). Skills' panel offers the slot `skills.add` beside its "N active" line and
Registries contributes the **+ Add skills** button to it; the ferret's folder, harness, runtime and where its skills come
from ride in the query. The page below is otherwise as it was, less the "from this machine" group.

Skills also offers the slot `skills.row` at the end of each skill's first line (after **Open**), with that skill's name,
invocation, SKILL.md path and scope. Registries contributes there the "from Ines · v2" chip and a **⋯** with Publish and
Uninstall (`RegistryItemRow` in its `controls` form; `app/views/skills-row.tsx`). Every row of one daemon shares one read
of the installs and registries (`registry-rows-store.ts`), so a Skills tab asks the daemon twice, not twice per skill.

MCP's servers panel offers two slots the same way (`@ferretry/plugin-mcp/contract`, `contract/slots.ts`): `mcp.row` at the
end of each server's status line (after Check and Sign in), with the server's inventory id, name and scope, and
`mcp.install` beside **Add…** in the header, shown only to a caller who may control the ferret. Registries contributes the same
"from Ines · v2" chip and **⋯** to the first (`app/views/mcp-row.tsx`, `kind="mcp"`, Publish pointing at the server's id) and
**More ▾ › Install from a file…** to the second.

The Skills tab has one **+ Add skills** button by its "N active in this session" line. It goes to a page of its own,
**Add skills** at `/d/<daemon>/session/<id>/skills` (`features/context-rail/add-skills-page.tsx`), with **Back to the
session** and **Refresh** at the top; the install review stays a sheet over it. The page:

- **From your subscriptions**: every skill of every registry this browser subscribes to, **grouped under the registry it
  is from**. Each group has the registry's name, "from ‹publisher›" and its skill count; each row has the name, the
  version and **Install** (or **Installed**, read from the machine's install records by the publisher and item id). A
  search field (a search icon, "Search skills") narrows by every word typed. When more than one registry lists a skill, a **filter chip per registry**
  (All registries first, each with the count the search kept) narrows to one; two registries of the same name are told apart
  by their publisher. A publisher that cannot be read takes the place of its registries, in the list, under its own name: a
  locked one says so with **Unlock with passkey** inside that section (its registry name is unknown while it is locked,
  so the heading is the publisher's); an unreachable one says so with **Try again**; a refused or failed one says why. Only the skills of a registry that verified are listed.
- **Refresh** reads the subscriptions, every registry and the machine's install records again, so a skill a registry added
  after the page opened shows up. The rows already on screen stay while it reads, a filter on a registry that vanished
  falls back to All. Beside the button the page says "Updated just now" (then "5m ago" and so on), or, when a
  publisher did not answer, "Could not reach ‹names›, so the list may be out of date." (the earlier rows stay), and the
  icon spins while it reads. On a phone, pulling the list down from the top runs the same Refresh with the same
  words. Nothing is polled. No stale cache serves the list: the members' reads are never cached, and the page reads
  again when it opens and **whenever the person comes back to its tab or app** (the page used to read only once, so
  a skill added while it sat in the background never showed).
- **Subscribe with a link…** opens Sharing › Shared with me, where an invite is pasted. The page never pastes a link.
- **Install** goes through the existing review and hand-off (`SharedItemSheet` → `InstallFromFileSheet`, the same
  passkey and the same `/v1/registry-installs` routes). The only new behaviour is the **default place**:
  **this project (every session in this folder)** when the session's folder is inside a registered project (the
  deepest one wins), otherwise **this account (every session on ‹runtime›)**, by the runtime the skills inventory
  names. When neither can be told the page says so and the person picks. The person can always change it.
- **After an install** the Skills list re-reads and the page says where it went, in two sentences:
  - Claude: "It is active in this session now." When the session saw no skill of that kind before, so its skills
    folder was probably just created: "It may need /reload-skills in this session…". The daemon does not say whether it
    created the folder, so that line is a hint, worded as one.
  - Codex: "It is active from the next session."
  - An install the session does not read (another project, another account) says "This session does not read that
    place, so it is not active here."

**Codex finding (A2, 2026-11-02): hot reload is not verified, so the page promises the next session.** The Codex
0.156.1 binary contains a skills watcher (`skills_watcher.rs`), a `skills/changed` notification and the
`.agents/skills` folder name, which suggests a running session may notice a new skill. Confirming that a _running
session actually uses it_ needs a paid model run, which this slice did not make. Until it is checked the page claims
only what is known; changing the sentence is one constant (`CODEX_NEXT`).

### An account home outside the fleet: what each reader does with a link (BG-033)

A home the fleet places outside its own folder (an operator's own folder, a home-manager home whose `skills/`,
`settings.json` and `config.toml` link into a store) is read **read-only**, and each reader treats a link by its own rule.
"Inside" means the link's real path is inside that account home.

| Reader                       | A link inside the home                                  | A link out of the home (a store, `~/.ssh`)                                                                                   | A link to nothing, a loop, a sign-in file                   |
| ---------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Skills list (`skills()`)     | followed, listed (when its `SKILL.md` is a plain file)  | skipped silently                                                                                                             | skipped silently                                            |
| A skill's `SKILL.md`         | read                                                    | not read                                                                                                                     | not read                                                    |
| A file inside a skill folder | never followed (a link is listed as a link, unreadable) | never followed                                                                                                               | never followed                                              |
| The three documents          | followed, read                                          | **followed**, read (a regular file, a second name only in a proven-immutable store, at most 16 MiB, parsing as the document) | refused in one sentence naming the link; to nothing: absent |

**The first-run import** (Runtimes' scan of `~/.claude/skills`, a different reader) follows a skill link only to a directory
with a regular root `SKILL.md`, inside a Nix store item or strictly inside the person's home. A linked skills collection is
metadata-only: it can be listed, never read or copied wholesale, and each child must pass the skill check separately.
The target may not be inside, equal to, or contain a private directory or any known harness home (including canonical
configured homes supplied to the scanner). Each of those names is compared by its spelling AND by where it currently leads, so a
private folder that is itself a link (`~/.ssh` to somewhere else) refuses the destination too; a name that leads nowhere keeps its
spelling check, and both are re-run at apply. Private paths include SSH/GnuPG keys, keyrings, cloud and package-manager
credentials, password stores and browser profiles; those names are also refused within a skill. Every descendant is
judged before traversal or a byte read, during both scan and per-file import. Nix store directories must be world-readable
and searchable, and files world-readable; these modes are checked again at apply. The kernel independently fences
Ferretry's own folder, declared private identities, hard links and escapes from each scoped source root.

The source recorded is the real folder; imports copy files, never bind to that host source. Refusals name why, and the
setup header counts skills that did not sync. Per-file links are never copied: a skill consisting entirely of links is
refused, and mixed real-file skills name the linked files left out in the scan and the setup import receipt. Every
offered skill, including an ordinary directory, must hold a regular root `SKILL.md`; a linked or missing marker is refused.

Known gaps: the kernel exposes the final real path, not intermediate symlink-hop names, and `harness-home` has no atomic
descriptor binding between the canonical-directory check and later reads. Final-target checks and the regular marker
reject credential directories even through an alias; the scoped kernel root refuses an ancestor replaced by a link
before a read or copy (`link_escape`). These guards do not prove absence of a swap within one kernel call. Follow-ups:
a kernel traversal policy that exposes every hop, and descriptor-bound canonical-directory reads/copies. No owner-uid
check is claimed (`RootStat` has no uid). A harness home configured only through a shell variable, outside Ferretry's
logins, is checked by default spelling only: the plugin has no daemon environment reader or login harness-home path.

Against the readers of the same homes before, reader by reader:

- **Skills list.** What `skills()` lists is a **superset** of the machine skill inventory of such a home in what it lists
  (a plain folder and an inside link are extra: that inventory listed neither), **except** where that inventory followed a
  link into `fleet/`: a link into the fleet's `assets/` it listed as Ferretry's, and here it is skipped (waived, because
  no root can name both the home and `assets/`). Skills closes it: it binds the homes and lists
  `fleet/assets/skills/<name>` itself as Ferretry's, so such a link is a duplicate path to the same skill and is never
  followed. The list is also **narrower** than the session
  skill picker (which listed store links too). A plain folder in such a home is listed only when it holds a plain,
  single-name, non-sign-in `SKILL.md`.
- **A skill's `SKILL.md`, and the files inside a skill folder.** The machine inventory followed links into `fleet/`, the
  session picker followed every link, and the skill-folder reader (tree and file) followed none; here `SKILL.md` follows a
  link inside the home only, and a walk or a file read follows none.
- **The three documents.** They follow a link out of the home, as the MCP document reader did, but under bounds that
  reader did not have, so they are **narrower** than it: a link to a folder, a pipe, a second-named file outside a proven-immutable store, the daemon's
  home, a target whose real name is a sign-in file's, or something that does not parse as the document is refused, and the
  refusal names only the link. A sign-in file's second name under another basename is refused outside the store (it is a
  hard link) and read inside it (see below).

A hard-linked `SKILL.md` is not listed. A file read is checked after it was read: if the name no longer reaches the file
that was judged, the bytes are dropped, and a followed document that grew after it was judged is refused rather than
returned cut short. A second name on a followed document is the kernel's own hard-link rule (S49): allowed only inside a
proven-immutable store such as `/nix/store`, so a home-manager link into an optimised store keeps working, and refused
everywhere else. What is refused: a target whose real basename is a sign-in file's (any letter case, after every link),
and any hard link that is not store-shaped. What is allowed: a store-shaped hard link (a file owned by root, in a closed
folder chain under the store), whatever its basename, unless that basename is a sign-in file's. So a second name of a
sign-in file under another basename inside the store is read; that exposes nothing, because the store is root-owned and
world-readable and only root can add a name there.
The refusal of a hard link costs about 200 ms (the kernel retries the check about twenty times, five milliseconds apart,
before it gives up, which is meant for a publish leftover); that retry is the kernel's and is left as it is, so up to
three refused documents cost about 0.6 s.

Four things the document follow still leaves, declared:

- **A swap of a folder above the target.** A folder above the target swapped for a link to another folder after the
  judge can make the read return that folder's same-named file: a regular file that parses (with a second name only
  inside a proven-immutable store), outside the daemon's private places, and never one whose own name is a sign-in file's.
- **A link to nothing in the daemon's home.** It answers absent, like any link to nothing, so whoever owns the link can
  tell whether a name exists there, never a byte of it; the MCP document reader answered the same.
- **A target under `/proc`, `/sys` or `/etc`.** What happens differs per case. A `/proc` file is never returned: the
  kernel syncs every file it reads durably, `/proc` refuses that sync, so a `/proc` target is refused whatever it holds,
  an empty one included. A `/sys` file is read up to the size it reports (often 4096 bytes), and an `/etc` file up to its
  real size; either one is returned whole when it parses as the document (a config file of comments only is valid TOML)
  or reads blank, as a blank file inside the home is (declared, not refused; the test of an empty linked document pins
  that answer), and dropped otherwise. That a readable file which parses is returned is the rule of
  every followed document (the table above). None of this is new exposure: the account owner who authors the link
  already reads these files as themselves, and the MCP document reader read all of these too.
- **A kernel test gap, kernel-owned.** The kernel's unit tests do not pin its store-root check against a looser match (a
  substring of the real path); the check that the file is owned by root still refuses, so nothing opens. It is left to
  the kernel's owner and is not changed here.

## Links (registries 3f)

> **PARTLY BUILT.** The libraries below (3f-1), the store Worker (3f-2) and the daemon's owner side (3f-4 and 3f-5,
> [The daemon](#the-daemon-3f-4)) exist, and the daemon reports `registries.links.1`. The Worker is bound behind the
> hosted relay (3f-3, merged at `f59c89df`; its relay deploy succeeded and `LINK_STORE` is bound). The app makes and manages
> download links; `/get` opens and installs them through the ordinary review and transaction. A CLI flow remains separate work. Whether the store answers is a separate operator runtime control (the
> `available` and `serving` switches, [relay-protocol.md](relay-protocol.md#operator-routes-and-the-kill-switches)),
> not a release. Where a
> sentence says "the store", it means the link store of [relay-protocol.md](relay-protocol.md), a Worker of its own
> behind the relay by service binding.

A **link** is ONE skill or MCP setup, signed by its publisher and shared as a URL. Nobody joins, nothing is revised and
the publisher is not asked again. Two kinds:

- **one-time**: the first fetch uses it up. Ends within a day (default one hour).
- **public**: anyone holding the URL can install it until its end. Default a week; `never` is allowed, and an optional
  install cap (1 to 10,000).

Owners decided (2026-11-02): the `share-link` step-up act is confirmed; a public link with no end lapses after 30 days
of the publishing machine being off and revives when it returns; the store is its own Worker.

### The URL

```
https://<app>/get#v1;b=<bundleId>;k=<key>;fp=<fy_daemon_…>[;s=<store origin>]
```

- The key `k` (32 random bytes) lives **only in the fragment**: a browser never sends it, so no server, log, preview
  fetcher or `Referer` sees it. `b` is the bundle id (16 random bytes), `fp` the publisher the signature must be from.
- `s` is written only for a self-hosted store, and must be a pure `https:` origin (no path, no user name). Without it
  the app uses the store it discovers itself.
- `formatLinkFragment`, `parseLinkFragment` and `registryLinkUrl` (`registry-link.ts`) write and read it with the same
  field reader as pairing and share links. The `/get` reader **refuses** `code`, `share` and `url`; the pairing and
  share readers refuse `k`. A fragment that is two kinds of link is read by neither.

### The signed document and the bundle

`shared-registry-link.ts`. The publisher signs `SharedRegistryLink`: publisher, name, `linkId`, `bundleId`, kind,
`sequence`, `issuedAt`, `notAfter` (`min(expiresAt, issuedAt + 30 days)`), optional `expiresAt` and the item line
(id, kind, name, summary, version, digest, size). The signature covers
`"ferretry-catalog-link-v1" ‖ 0x00 ‖ SHA-256(canonical JSON)`. The install cap is **not** signed: the store enforces it
and changing it needs no re-sign. A one-time link has sequence 1 and an end within a day; an artifact is not a link
item. The bundle is the signed document plus the one item, whose `registryId` is `LINK_ITEM_REGISTRY_ID`
(`cat_` and 22 `A`s, the id every shared copy is stored under, so a link item is never mistaken for a registry item).

`verifyLinkBundle` (`registry-signature.ts`) checks, in order, that the key hashes to the publisher the URL named, the
signature, the bundle id and sequence the envelope carried, the end (with 5 minutes of clock skew), and that the item is
exactly the one the signed line describes (digest, size, version, name, summary). Nothing is shown before it passes.

### The envelope

`link-bundle.ts`. What the store holds is opaque to it:

```
"FYL1" ‖ uint32be sequence ‖ nonce(12) ‖ AES-256-GCM(ciphertext ‖ tag)
key = HKDF-SHA256(k, salt = bundleId bytes, info = "ferretry-link-bundle-key-v1/" + decimal(sequence), 32)
AAD = "ferretry-link-envelope-v1" ‖ 0x00 ‖ bundleId(16) ‖ uint32be sequence
plaintext = uint32be L ‖ canonical JSON (L bytes) ‖ zero padding to a multiple of 16 KiB
```

- Padding is exact and all zero, or the envelope is refused. The size class (16 KiB) is all the store learns.
- The cap is 3 MiB (`LINK_ENVELOPE_MAX_BYTES`); over it is `link_too_big`, which the daemon reports from the preview
  before it asks for a passkey.
- The fetch token is `HKDF-SHA256(k, salt = bundleId, info = "ferretry-link-fetch-v1", 32)`. The store keeps only
  `SHA-256(token)`, which is useless without `k`.

### The store wire

`link-store.ts` (schemas, paths, refusals, transcripts) and `link-store-reducer.ts` (every rule below, as a pure
`reduceLinkStore(state, event) → [state, response]`; the Worker in 3f-2 only wraps it). Signed requests use the
transcripts below and the labels listed in [relay-protocol.md](relay-protocol.md) (signing domains); the full
"hosted link store" chapter of that document is written with the Worker in 3f-2. Each transcript is its label, then
length-prefixed (uint32be) fields: protocol id `ferretry-link-store/1`, daemon id, the host the store is serving, the
32-byte nonce, then the action's own fields (an absent optional is the empty string; status ids are sorted and joined
with `,`). The labels are `ferretry-link-store-upload-v1`, `-delete-v1` and `-status-v1`.

- **Gone is one answer.** Every failed peek or fetch (unknown id, wrong or malformed token, used, ended, lapsed,
  expired, capped) is the same frozen `410 link_gone`, byte for byte. A public link at its cap stays `live` in its
  owner's status, and answers 410 to peek and fetch alike.
- **The token is matched before the wrong-token window.** A request that presents the link's real token is never
  refused for wrong guesses at its id, so a stranger who knows only a bundle id cannot lock the recipient out or burn
  a one-time link. Only a wrong token counts toward, and is stopped by, that window.
- **Limits answer 429 by the id asked for, whether or not it exists**, so a 429 says nothing about an id. Defaults are
  operator configuration: per daemon 50 live links, 64 MiB and 100 uploads a day; per link 120 fetches a minute, 5,000
  a day and 20 wrong tokens a minute; per address 60 peeks and fetches and 20 challenges a minute; across the store
  20,000 live links, 4 GiB, 5,000 uploads and 200,000 fetches a day (one-time fetches count in that last figure).
- **One-time is serialised.** The first fetch sets `used` and drops the bytes in one step; a racing second fetch gets
  the uniform 410. A lost response costs the link, which is declared below.
- **Replace** (public only) is compare-and-swap on `expectSequence`, needs a higher sequence (the store refuses one that
  does not go up), keeps the kind and keeps the open count. Every upload's clear envelope sequence must equal the
  sequence the request names, and a sequence never exceeds 2^32 − 1. A **lapsed** public link is revived only by its own owner with a sequence above the stored one. Any
  other existing id, whatever its state, is `link_exists`.
- **Delete** ends a link, is idempotent and keeps a tombstone until `max(notAfter, now) + 30 days`, so a replayed URL
  stays 410 and the id cannot be reused.
- **Kill switches.** `available: false` refuses challenges and uploads; peek, fetch, delete and status keep working.
  `serving: false` answers peek and fetch 503, as an emergency act of the operator.
- **Uploads** may be at most 5 minutes in the past and must end within 30 days (one-time: one day). Every challenge nonce
  is spent by its first use.

### The owner's wire

`registry-link.ts` holds the schemas for `/v1/registry-links` (create, preview, move, update, list, copy, store status) and
their refusals. An owned link carries **no URL, no key, no bundle id and no store address**; the URL appears only in the
create answer (once; a one-time URL is never shown again) and in a public link's Copy answer. Making, moving and
widening a link want a passkey proved for the act `share-link` alone, so a `share-registry` proof never buys a link and
the reverse. Copying needs only the unlock; turning a link off never asks.

### The daemon (3f-4)

`packages/plugins/registry/daemon/lib/registry-links/` is the domain, `packages/plugins/registry/daemon/adapters/` the file store, the sealed key vault,
the store client and the store locator, and `lib/runtime/mounts/registry-links.ts` the routes. Every route is
`sharing`/`use`, `noStore`, minimum `operator`.

| Route                                    | Caller | What it does                                                                                                              |
| ---------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/registry-links/store`           | any    | whether a store is set up and reachable, and its origin (not a secret)                                                    |
| `POST /v1/registry-links/preview`        | person | what a link would hold and whether it fits; no passkey; nothing is signed or uploaded                                     |
| `GET /v1/registry-links[?itemId=]`       | any    | the owner's links, newest first; no URL, key, bundle id or store address                                                  |
| `POST /v1/registry-links`                | person | mint; a fresh `share-link` passkey for a governed caller; `201 {link, url}`                                               |
| `GET /v1/registry-links/:linkId`         | any    | one link                                                                                                                  |
| `PUT /v1/registry-links/:linkId/version` | person | move the link to another kept version of its item; `share-link` passkey; `{version, from, digest}`                        |
| `PATCH /v1/registry-links/:linkId`       | person | change a **public** link's end and cap (`{expires?, installCap?}`, `null` removes the cap); a passkey only when it widens |
| `POST /v1/registry-links/:linkId/copy`   | person | a **public** link's URL again; a one-time link is `link_not_public`                                                       |
| `DELETE /v1/registry-links/:linkId`      | person | turn off (idempotent, no passkey)                                                                                         |

A ferret holds the admin token and may only read (`GET`). Preview, mint, copy and turn off answer it 403 `forbidden`
(`ownerOnly`): a prompt-injected agent that could mint could hand a stranger a skill from this machine, and one that
could Copy would read a public link's key.

**Where the store is.** `registries.linkStore` in `registries.yaml` is `{ "source": "discovery" }` (default: the origin the
relay advertisement names), `{ "url": "https://…" }` (a self-hosted store; links then carry `s=`) or
`{ "enabled": false }`. The daemon signs only for the **host of the origin it discovered or was configured with**; the
client uses `redirect: "error"`, `cache: "no-store"` and a 20 s timeout, and reports no store body: a closed refusal
code, or `unreachable`. The manifest declares the `link-store` network resolver and the daemon supplies its hosts from
the configured, discovered and remembered stores; the kernel applies that resolver to every fetch. 3f-3 (merged)
bound the Worker behind the hosted relay. Runtime availability is reported before the app asks for a preview.

**Mint**, in this order: locate the store → daemon identity → quota (50 live) → `linkSubject` (the item frozen as a
shared item, **kept only after the upload succeeds**) → digest check against the preview → sign and envelope → seal the
key (`vault.put`, public only) → write a `pending` record → upload → keep the item → write `live`. A crash between
steps leaves a `pending` record. **Boot reconciliation** (and every 60 s) settles it against the store's status: live
there ⇒ `live`; absent ⇒ `ended`. A link being turned off is `ending` and is retried with jittered backoff until the
store has confirmed the delete.

**The key.** A public link's key is sealed in `link-keys.json` (AES-256-GCM, AAD `catalog-link:<linkId>`) under the
vault's own key: the seventh holder in [secrets.md](secrets.md). A one-time link's key is never written; the URL is
shown once. `links.json` holds ids, kinds, states and times, the store's origin, the daemon id that uploaded the link
and the **bundle id**, and no URL, key or fetch token. The bundle id has to be there (the store names a link by it) and
it is not a secret: it opens nothing without the key. No owner answer and no audit line carries it, and
`wire-secrets.test.ts` walks every owner schema for such a field. If the vault key (`secrets.key`) is lost, Copy
answers `500 links_store_damaged`; the link keeps working for anyone who holds the URL.

**Turning a link off under another identity.** A store answers `404 link_unknown` to a delete from anyone but the
uploader, exactly as it does for a bundle it never had. So `link_unknown` counts as "already gone" only while the
daemon id that uploaded the link (`publisher` in `links.json`) is still this machine's. If the identity has changed
(pairing state was reset, or `state/registry/` was restored onto a fresh machine), Turn off keeps the link and its key,
answers `503 signing_unavailable` with "made under this machine's previous identity, so it cannot be turned off from
here. It stops working by ‹end›", and retries only slowly. The link is marked `expired` once its own end has passed.

**Hostile or broken stores.** The address the daemon signs for must be `https:` (an `http:` address only for this
computer itself), whether it comes from `registries.linkStore.url` or from the relay directory origin; a stored link's
`storeOrigin` is held to the same rule. A store's answer is read through a 64 KiB cap and the 20 s deadline: more than
that, or too slow, is `unreachable`. A store that fails a status call is not asked again for a minute, so a reader that
polls the list cannot hold up Mint or Turn off. A mint whose upload answer never came says "the link may have been
made", not "no link was made": the pending record stays and reconciliation settles it.

**Audit.** `registry.link.minted` (link id, item id, version, kind, expiry, install cap, and `created` when the link
made a new item), `registry.link.copied`, `registry.link.ended`, `registry.link.moved` (`from`, `to`, `sequence`),
`registry.link.changed` (the new end and cap) and `registry.link.revived` (written by the daemon itself, with the
sequence) ([audit.md](audit.md)). Never the URL, the key, the token or the bundle id.

**Move (3f-5).** `PUT /v1/registry-links/:linkId/version` points a **live public** link at another kept version of the
same item. The request names the version it is moving `from`, so a move from a stale screen is `409 current_changed`, and
the digest the person reviewed, so a version that changed since is `changed_since_preview`. The link keeps its URL,
bundle id and key; the daemon re-signs the document at `sequence + 1` and uploads it as a compare-and-swap on the old
sequence, with the same pending-record order as Mint (pending record, upload, commit). The link then reads
`movedFrom`. A one-time link is `409 link_not_public` (it is made once and cannot be changed); a pending, ending or
ended link is `409 link_not_live`; moving to the version it serves already is `nothing_to_publish`. The check that the target version is still kept runs again after the pending record is written,
so a retire that races the move cannot leave a link serving a version that is gone.

**Change (3f-5).** `PATCH /v1/registry-links/:linkId` changes a public link's end and install cap. Narrowing (an
earlier end, a lower cap) needs only the unlock, like turning a link off; **widening** (a later end, a higher cap or
removing the cap) is a `share-link` act. The route asks the service whether the change widens before it claims the
passkey, and the service refuses an unproven widening as `current_changed`.

**Lease, refresh and revival (3f-5).** The store keeps a link only for its `notAfter`, at most 30 days after the
document was signed, so a link with no end of its own is re-signed. `refresh()` runs at boot and every six hours: a
live public link with less than 23 days of lease left (a week after its last signing) is re-signed at `sequence + 1`
up to the new lease, never past its own end. A link the store reports **lapsed** (this machine was off past the lease,
or the store no longer knows the bundle) stays `live`, shows `storeState: lapsed` and a sentence in the list, and is
**revived**: uploaded again with action `create` at `sequence + 1`, under the same id and key, then `revivedAt` is set
and `registry.link.revived` is written. A lapsed **one-time** link becomes `expired` instead (it cannot be revived: a
spent or lost one-time link is never put back). A store that cannot be reached leaves everything as it was.

**Identity rotation (3f-5).** The store takes a link's owner only from the daemon id that uploaded it. When the
daemon id is no longer the link's `publisher`, every pending or live link of that publisher is ended with reason
`identity-changed` and its key is forgotten; `stopsBy` is the last time the store may still serve it (its own end) and
the list sentence says how many are stranded. Turning one off remains the slow retry described above.

**Retire and usage (3f-5).** A kept version that a pending, live or ending link serves cannot be retired: the item
route answers `409 version_linked`. `usedBy.linkIds` on the item's versions lists those links. The retire check sees a
version whose link is still `pending`, so a Mint cannot race a retire either.

**Reported.** The feature `registries.links.1` is reported by the daemon (`NOT_YET_REPORTED` is empty). The app's Share
choice on an owned skill or MCP item offers **Send a copy** and, where it belongs to a registry, the existing invitation.
A registry's Share offers only an invitation: a whole registry cannot be a public download. Send a copy previews every
file and command, secret names and warnings, the encrypted size and store, then asks who can open it and how long.
**Opens once** defaults to one day and means the first holder, not a named recipient; **Anyone with the link** has its
own expiry choices and optional maximum opens. **Never ends** has a separate warning. The carrier keeps the mint's
fresh `share-link` passkey confirmation. The result holds the address only while open, draws its QR locally, and offers
Copy plus the system share sheet where supported. A one-time address cannot be recovered after closing.

Sharing › My registries also lists **Your links**: state, kind, version, opens (fetches, not installs), end time and cap.
Public live addresses are copied only on an explicit press; End now confirms that new opens stop while existing
copies stay. The list holds no address. Recipients open download links at `/get`; their CLI flow remains unbuilt.
The Worker is bound behind the hosted relay (`LINK_STORE` in `packages/plugins/connections/worker/wrangler.hosted.json`);
the operator `available` and `serving` switches are separate runtime controls that can still turn the store off.

**Built in 3f-4 and left to later slices:**

- App controls for moving or changing existing public links; CLI flows.
- Preview returns no `matches`, and it needs no summary, so a skill that needs one is `source_refused` at preview.
  `link_kind_unsupported` is unreachable today. A stored link carries the item's name and kind.
- **A new item whose upload answer never came is never kept**, so its `pending` public link reconciles to `ended`
  (`item-gone`). The link is safe (the store was not told, or its delete was retried); the owner makes it again.
- `storeState` stays `ok` on a link the refresh has just found used.
- **The link URL's app origin is the hosted app's (`HOSTED_APP_ORIGIN`) in the daemon.** `FY_APP_URL` is read only by
  the CLI, so a daemon run for a self-hosted app still mints links that point at the hosted one. The review of 3f-4 (F8)
  asked for it; it is left until the daemon has a configured app origin of its own, which also shares need.

### Declared gaps

- **A link cannot be recalled from what was already downloaded.** Turning it off stops new fetches; a copy already
  fetched stays with whoever has it.
- **A malicious store can withhold or replay until `notAfter`.** It cannot read or alter an item (it holds no key and
  every check is signed), but it can answer 410 early or serve an older signed copy; the reader refuses a lower
  sequence it has seen.
- **A one-time link whose response is lost is spent.** The store cannot know the bytes arrived.
- **The open count is fetches, not installs.**
- **A self-hosted store (`s=`) is trusted for availability only**, and the app names its host before fetching.
- **A lapsed "never" link's id can be squatted once its tombstone is purged.** After the tombstone window another
  daemon could upload under the same bundle id and the old URL would then reach that daemon's link. It cannot read or
  forge anything (the key and the signature are the publisher's), so this is an availability gap only.

### Opening a download link (R-share-B)

`/get` is a daemon-less page, paired or not. The early arrival script takes its fragment off the address and history
before the module graph loads, including a Back arrival. The page keeps a seed only in this tab's memory/sessionStorage,
for at most ten minutes; pairing receives no seed or credential in its address and returns to this tab's pending link.
The store host and fingerprint in the link appear first. Peek spends nothing and supplies only store-reported kind/end;
the publisher label appears before opening only when this browser already joined that fingerprint. No unverified item
name or file is shown. One automatic peek belongs to the arrival, including route remounts.

Opening is a press. The person first chooses a paired machine, and an authenticated readiness read must answer after
unlocking it. Ready names this caller's configure scopes; no scope leaves the link unused, and the target picker offers only those scopes. A project-only device is warned that the unknown copy may be an MCP setup requiring machine permission. The press checks readiness again **before** the browser fetches, decrypts and verifies the envelope.
The exact HTTPS store host must be the one disclosed; credentials and referrers are omitted, redirects refused, with a
20-second deadline and 3 MiB byte cap. The browser verifies the pinned fingerprint, signature, bundle id, envelope
sequence, signed lease and exact item. Bad bytes produce no held review or install write.

The seed goes when a successful fetch answers. A store refusal (429 or 503) preserves it and names Retry-After; only a 429 says the link is unused, because a 503 can follow a failure just after it was used; an unknown/lost response may be spent. A verified bundle stays only in the tab's operation owner until the chosen daemon accepts it;
a delivery failure offers **Send it to the machine again**, without another fetch. A lost fetch response may already
have spent a once-only link. The daemon receives only the signed bundle and pinned fingerprint, verifies independently,
and returns an opaque opened id. Session storage then holds only that id, its target machine and deadline, never content
or fetch credentials. In-app navigation cannot cancel delivery or lose its id; reload/tab-close uses the existing leave warning until delivery settles. Reload continues on that same machine using the id, without contacting the store again.

Held copies belong to their caller, are capped at eight per caller, and end at the earlier of ten minutes and the signed
lease. A daemon restart forgets them: “The review ended. Ask for a new link.” The ordinary TargetPicker, full review,
secret mapping, Confirm, passkey and install transaction apply. The review names its deadline from the start, permits an
explicit older-version choice without re-fetching, and says when the signer is new. The signer chose their own name;
their short fingerprint accompanies it. Provenance is `source: 'link'`, with publisher, signed owner-side `linkId`, item,
version and digest. It contains no bundle id, key or token, creates no registry membership/pin/revision, and is excluded
from registry Find facts. A new linked MCP setup uses the existing stored-and-off machine transaction. A same-item update preserves enabled destinations, names who receives the new version before Confirm, and refuses unknown or changed enablement instead of guessing; public downloads use the same rule.

Expired, used and ended all remain the same `410 link_gone` sentence:
“This link no longer works. It ended or was already used. Ask for a new one.” Offline and newer-format failures stay
separate. An already fetched copy survives ending the link; its review deadline still applies.

Declared recipient gaps:

- A same-site window opened from this tab copies its saved seed until expiry; a one-time link still opens only once.
- Sending the same signed copy after the ten-minute hold starts another review within its signed end; no new timer is added for held bytes, which are dropped on the existing open/read cleanup paths.
- A browser on the previous hosted release can lose the first arrival, leaving the link unused; roll out the release that knows `/get` before handing out links, then press the original link again after updating.

## Declared gaps

What this does **not** protect against, said plainly (more in design §4.8):

- **Trust on first use (G5).** A valid signature proves the bytes came from the machine with that
  fingerprint. It does not prove that machine is the person you meant. Compare the fingerprint with them
  if it matters.
- **Unpinned package managers (G6)** change what runs without an update. Warned, not refused. Neither
  warning is complete: a launcher this module does not know, or a script that downloads something
  itself, is only visible as its command line.
- **A program you install is a program you run.** Leaving a secret unbound stops that secret from
  being handed over. It does not stop the program reading whatever else its process can reach,
  including variables it inherits (`sh -c 'echo $AWS_SECRET_ACCESS_KEY'`).
- **Raw keys are found by a heuristic.** No field holds a secret value, but a key with no known prefix,
  under a name that does not sound secret, passes.
- **Look-alike names.** A publisher may name itself with letters that look like another's. The reader's
  own label and the fingerprint are what tell two publishers apart.
- **Files left behind.** If B's state file cannot be written after the files were, they stay on disk
  with no record, and the next install there is a `registry_install_conflict`. Nothing is deleted
  that B has no hash for.
- **A folder swapped for a link mid-install** (the installer side). The write refuses a link on the path when it checks and
  again for each file, but a folder swapped for a link in the instant between the two is not caught.
- **Refused previews are not in the audit log.** Only applies and removes are.
- **Signed means attributable (G9).** Anyone holding a signed manifest can prove the publisher
  published it. A registry file's `exportedAt` is not signed: it only says when the file was written.
- A registry file is plain JSON that anyone can read. Signed is not secret: do not add what you would not
  hand over.
- Skill content is shown in full but is only checked by the heuristics in [The review](#the-review).
- **The ferret refusal is an honest-client guard, and the export's printout is the check.** "A ferret may
  only list" reads who is asking from the session header `fy` sends from inside a ferret. A ferret holds
  the same admin token and runs as the same user, so it can send raw HTTP without that header, or write
  `state/registry/` itself. Either way a program running as the owner on the publisher can change what
  the **next export signs**. `fy registry export` therefore prints every item it will sign (name, version,
  digest) and asks first, and refuses to write a file that differs from what it printed; read that list.
  A per-session credential would close this and is not built (the same limit as
  [secrets.md](secrets.md)).
- **A folder swapped for a link during the publisher’s read (declared as a gap).** The skill walk resolves the
  folder, checks each parent, and opens each file with `O_NOFOLLOW`; after the open it checks the file is
  a regular file with one link. What is not closed is the instant between the parent check and the open:
  a folder replaced by a link in that instant is followed for that one read. The attacker must already be
  the same user on the publisher, and the content is shown in the preview and bound by its digest.
- **A damaged shared copy is healed only when something writes it again.** A blob's name is the digest of its
  text, so writing one replaces a file that holds other text (atomically, 0600). The upgrade and a new
  version write the shared copies they need, so a damaged one is repaired then. A copy no write touches stays
  damaged until it is needed: every read checks it against its `contentDigest` and answers `store_damaged`,
  so nothing wrong is served. Restore the file from a backup in the meantime.
- **One damaged version 1 blob stops the upgrade for every registry** (it fails closed rather than
  upgrade some). Nothing is written, and the daemon keeps answering `store_damaged` for registries until
  the file is restored or the previous version is installed.
- **Going back loses changes and can reuse revisions** ([Storage](#upgrading-from-version-1)). Orphaned
  items (a deleted registry's, or the old per-registry blobs) are kept; nothing collects them yet.
- **Retiring hides a version, it does not recall one.** A retired version stays in the store and in anything already
  installed from it, and a member who already holds its bytes keeps them. It stops being offered by the list and
  the item route. The owner's app shows retired versions (3d-4); nothing installs from the version list yet (3d-3).
- Public registries and member sharing are built. Public guests read one registry online; code plugins stay members only.

## What is built

Public registry owner controls, guest sessions, filtered signed reads, public links and CLI verbs are built. See [Public registries](#public-registries).

| Phase                                                                                                        | State                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0. The contract**: items, manifests, files, canonical JSON, signing and checking, the review, the warnings | **Built.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **1. Signed registry files**: make registries, export a file, install it on another machine with the review  | **Built**: the publisher side (`fy registry`, the owner routes, the `sharing` capability), the installer side (`fy registry install`, the install routes, a passkey per install), and the app screens (Add to registry, Sharing › My registries, Install from a file). The next phase is 2 (members, live), once decided.                                                                                                                                                                                                                                                                                                                                                                                |
| **2. Members, live**: shares and codes, joining, member passkeys, the member route table, revoke             | **2a contract written** ([Members](#members-phase-2), relay-protocol §14 "Member sessions"). **2b-1 built**: shares, members, the owner routes and `fy registry share` / `fy member` ([Built in 2b-1](#built-in-2b-1-shares-and-members-on-the-publisher)). **2b-2 built**: relay `join`/`member` records, the member route table, member passkeys, closing sessions on revoke ([Built in 2b-2](#built-in-2b-2-join-and-member-sessions-on-the-publisher)). **2c built**: the app for owners and members ([Built in 2c](#built-in-2c-the-app-for-members)). **2d built**: the end-to-end test of join, passkey, install, join again and revoke in Chromium (`tests/e2e/registries-members.e2e.test.ts`). |
| **4. Public registries**: guest sessions, owner controls, signed reads, public links and CLI                 | **Built.** Anyone can read and install one public registry. Code plugins stay members only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 3, 5–7. The offline library, revoke clean-up, hosted artifacts, passkey-locked ones                          | Designed ([design/catalogs.md](design/catalogs.md) §6), not started. **Download links (3f)**: the daemon side is built ([The daemon](#the-daemon-3f-4)), the Worker is bound behind the hosted relay and the owner app makes and manages links; download opening and installation remain unbuilt.                                                                                                                                                                                                                                                                                                                                                                                                        |

**Tools (REG-W4c).** A tool package's expiry rule, time-left command and self-maintaining flag are read by Tools once a minute through
its one run path; the sign-in list and the evening list read the answer. The contract is [Time left on a tool's sign-in](secrets.md#time-left-on-a-tools-sign-in-reg-w4c).

### Find pagination while lists change

Find cursors are issued for one search and visibility scope. Each page checks that
scope again. Pages read the latest committed lists; they do not freeze a result
set. If a list replacement moves an item across the page boundary, that item may
be skipped or appear twice. The Find screen drops repeated item ids. Expired,
malformed or unissued cursors return `400 invalid_cursor`; start at the first page.

A public list may provide `active()` to follow its configuration. An absent
method means on; false or a throw means off. Each query hides inactive rows and
list chips immediately, before disk cleanup. Source membership is checked every
minute so a list that turns on is read without waiting for the hourly refresh.

## Public download reviews

Registry alone holds the guarded public HTTPS reader. A public list's optional exact-version reader supplies an
address and a pure parser; Registry downloads at most 2 MiB in 20 seconds, restricted to the compiled-in list
owner's exact declared hosts on the first address and every redirect, before DNS. A missing or switched-off
source refuses. **Declared gap: lists from added plugins cannot supply download reviews yet.** Their owner is
absent from the kernel's compiled-in inventory; this does not grant a plugin-host network capability.

Public downloads enter the ordinary caller-bound, expiring review and install transaction. Applying a live
review uses its held bytes without downloading again. Removing an install needs no network; a failed update
read changes nothing. Public origins keep their exact source, immutable revision and digest, with no invented
publisher. A pasted GitHub branch or tag is resolved once when opened; the review and installation retain that
full commit even if the name moves later. GitHub skills contain the complete bounded folder, and the review
names executable files. A branch with a slash needs an address at a commit when its folder cannot be resolved.
A general HTTPS address must contain one SKILL.md or a supported signed export, never a guessed page.
A signed export is checked in full and retains its registry provenance; its address is shown as “Fetched from”
only in the review. A damaged signature never falls back to unsigned content.

Code plugins and trusted-source-only parts cannot enter through a public address, even in a valid signed export;
use a registry you joined. A public MCP item is one exact ordinary server setup. It is stored switched off, with
no runtime or profile chosen; a later update preserves where the person already turned it on. Suggestions are
review text, never silently filled values, and secret placeholders still require the person's explicit mapping.

Declared gap: a container's exact image tag can still be replaced by its owner after review. The review says,
“The owner of this container can change what this version holds later.” The tag is not an immutable image digest.

## Code plugin source folders

The `plugin` part provider belongs to Plugin Host. Installing a signed plugin writes its reviewed
source folder and leaves it waiting for the existing plugin approval. Publishing and installation do
not grant runtime approval: each version still needs the owner's separate plugin passkey. Updates
retain the running approved copy. Uninstall stops the plugin and forgets its approval through Plugin
Host's ordinary removal path. Public sources remain refused. The part plan carries an optional
`replaceEdited: true` only when the owner chose that option in the held review, and forwards the same
choice at apply; other part providers may ignore it. Plugin Host's full format and crash-recovery
limits are in [Code plugins](code-plugins.md#signed-registry-installation).

## Publish an approved code plugin

Settings › Plugins offers Add to registry for an added plugin, and `fy registry add <registry> --plugin <id>`
uses the same review. Plugin Host reads its immutable approved source copy through the existing part-provider
contract; Registry imports no Plugin Host code. An unapproved plugin, a folder edited since approval, a built-in
plugin, or a registry-installed plugin is refused. Plugin Host records its publisher, item, version and digest
before downloaded source becomes visible, including after an interrupted install. Editing it does not make it
locally authored: “This plugin came from <publisher>. You can only publish plugins you made.”

Every carried text file is shown in full. Accepted image/font files include their byte count, SHA-256 and exact
base64. Private top-level state, settings, config and secrets, all dotfiles and dependencies are left out with
named reasons. Known credential shapes refuse by file name; personal paths and suspect words carry file/line
warnings. The recipient's exact payload and manifest parser checks the source before a preview is offered.
Static and literal imports are parsed without running code; an import outside the carried files or Bun/Node's
builtins is refused with “Bundle it first”. A plugin's declared runtime code loading keeps the ordinary approval
warning; static import inspection cannot promise which code arbitrary runtime expressions will load.

Adding the same plugin name publishes its next immutable version; unchanged approved bytes write nothing.
Every confirmation re-reads the approved source and binds it to the reviewed digest. Publishing and exporting
an item holding a plugin require a fresh `publish-code` passkey proof, including the machine's own CLI. It is bound to a held review id,
which covers that operation and its reviewed digest. Unanswered reviews last two minutes, are bounded,
and are discarded after a successful confirmation. Partial exports sign only the selected entries.
An export confirmation covers every selected item and whether the manifest is full or partial.
A ferret may prepare a preview but cannot publish or export with any proof.
Declared runtime loading stays eligible; both reviews say, “This plugin loads code while it runs. Ferretry cannot
check whether everything it needs is inside.” Code plugins leave as signed registry files,
never as public download links, and installation still requires its own passkey and the separate plugin approval.
