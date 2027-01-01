# Secrets

A daemon-scoped store for credentials, and a way for an agent to **use** one without ever holding
it.

Read the [threat model](#threat-model) before you trust it with anything. The useful property here
is real, and it is narrower than people assume.

## Where it is on screen

Settings › this machine has three tabs, one per kind of credential; they share no data and no route:

- **Secrets** — env vars for the programs ferrets run (this page), and "Copy to another machine…".
- **Accounts** — who ferrets sign in as: username, password and 2FA keys, per site (the former "Saved logins").
  See [input requests](input-requests.md#saved-logins).
- **Secure copy** — values moved without a ferret seeing them, and "Pastes approved in advance"
  ([secure copy](secure-copy.md)).

The Claude, Codex and API-key logins with spend budgets are **AI logins** on screen (Warden, config files, Fleet);
their files stay `config/logins/*.yaml`.

## The shape

```bash
# Store a value. It comes in on stdin — never as an argument.
printf %s "$ANTHROPIC_API_KEY" | fy secret set ANTHROPIC_API_KEY

# See what exists. Names and instants; there is no value to show.
fy secret ls

# Use one. The value goes into the CHILD ferretry spawns, not into you.
fy secret use --with ANTHROPIC_API_KEY -- \
  curl -sS -H "x-api-key: $ANTHROPIC_API_KEY" https://api.anthropic.com/v1/models

fy secret rm ANTHROPIC_API_KEY
```

The same store is managed from the PWA under **Settings → this daemon → Secrets**: create, replace,
delete, and see _that_ a secret exists with its name and when it last changed.

## Scopes: machine, project, ferret

A secret applies at one of three scopes, and **the narrower one wins**: ferret, then project, then machine. The same name
in two scopes is two secrets; the Secrets screen says "Project value hides the machine value" on the row that stands in
front of another.

```bash
printf %s "$KEY" | fy secret set STRIPE_KEY --project <project-id>   # ferrets started in that project
printf %s "$KEY" | fy secret set STAGING_KEY --ferret <ferret-id>     # that one ferret; it ends with the ferret
fy secret keep STAGING_KEY --ferret <ferret-id>                       # …unless you keep it
fy secret rm STRIPE_KEY --project <project-id>
```

- **One store, one resolver.** A project's or a ferret's value rests in the SAME sealed document under a scoped key
  (`project:<id>:NAME`, `ferret:<id>:NAME`); a machine name is `^[A-Z][A-Z0-9_]*$`, so a scoped key can never be taken for one,
  and no plugin's `names()`, `has()` or minted-secret pattern reaches a scoped key (a name with a colon is never a machine
  name). Every lookup by name — a `use` child's environment, the `${secret:NAME}` expansion of a ferret's launch
  environment, the kernel's own-secret resolver and the outbound send — is `resolveSecret` (`core/vault/daemon/lib/secrets/resolve.ts`),
  and a grep test (`scopes.test.ts`) fails when a path reads the vault without it.
- **Which project: Ferrets' word, fixed at start.** The Vault asks Ferrets through the `secrets.ferret-projects` hook; Ferrets
  answers from the ferret's record, whose `projectId` is stamped once when the ferret is born from who started it. A
  sub-ferret answers its ROOT lead's project, never its own folder's: Ferrets walks the parent chain to the root and answers
  nothing (the machine only) when the helper's own stamp differs from the root's or the chain cannot be read. A later folder
  change rewrites nothing. A terminal does not yet launch with its ferret named, so a `${secret:NAME}` in a terminal's environment reaches
  the machine's secrets only (it fails closed; GAP).
  The caller never supplies its own project. A ferret outside any project (`unfiled`), one Ferrets does not hold (an
  archived record has left memory), an unreadable answer or no Ferrets at all reaches **the machine's secrets only** —
  never another project's.
- **A ferret may ASK for typed secrets, many at once.** `secret_request` raises ONE input request of up to 12 rows (secret rows the owner types,
  ordinary rows the ferret reads): the value goes from the owner's box straight to the Vault, one write per row, and **no route, result,
  journal event, audit line, message or log carries it**. The owner can leave a row empty, must tick "Replace it" per row that would
  overwrite, and sees where each applies; a typed secret has no host limit until the owner sets one. The ferret learns names and statuses
  only; it can then **use** a saved name as `${secret:NAME}` but never read it, and the request says so in those words. The contract is
  [input requests](input-requests.md#typed-secrets-and-ordinary-rows-on-one-request).
- **Who may write: the owner.** `POST /v1/secrets` (with a `target`), `DELETE /v1/secrets/:name` (the scoped key) and
  `POST /v1/secrets/:name/keep` are `secrets.configure` and refuse a ferret at every scope (`ownerOnly`); a ferret can only ask
  (an input request). A ferret uses a secret by name in its OWN scopes only: its own, its project's and the machine's.
  A save that carries `onlyNew: true` never replaces: the store looks and writes in one turn, and a name it holds is left as it
  is and answered `409 secret_exists`. The app's key forms in Logins save that way unless the person chose to replace.
- **A ferret secret ends with the ferret** — when it ENDS FOR GOOD (the change that says it is `gone`: archived or purged,
  once), not when it stops: a stopped ferret can resume, and a daemon restart stops every ferret before it revives, so a
  stop or a restart keeps its secrets. The owner can tap **Keep** to survive even that end (`kept: true` on the entry
  beside its seal; nothing is opened to keep one, and replacing a kept value keeps it kept).
  GAP: a ferret secret set for a ferret that has already ended stays until it is deleted; an end the Vault did not see (a
  daemon down at the time) is not swept until the ferret's next change.
- **Running programs keep the value they started with**: a child gets its environment once, at exec; a rotation reaches the
  next program only.
- **What is masked.** Every scoped value is masked wherever any secret is, as `[redacted:NAME]` (the plain name: a mask never
  says which project or ferret a value belonged to).
- **Not scoped (declared).** The machine copy (`Copying secrets to another machine`) and a plugin's `VaultApi.names/has` see
  the machine's secrets only; `authorizeFetch` and the kernel's resolver serve plugins, not ferrets, so they resolve the
  machine's. Per-secret hosts and programs (`Per-secret limits`, below) attach to the `Resolution` `resolveSecret` returns for each
  resolved secret: a use asks the limits of the secret the name RESOLVED to for that caller, never of one it hides.
- **Plugin ports take plain names only.** A stored key (`project:<id>:NAME`, a name with a colon) is refused before the
  store is opened or anything is created on every machine-name port: the minted-secret reads (`filedSame`, `mintedValue`,
  `fetchMinted`), the create-only `putNew` and a core caller's `putNew` (`isPlainName`, the resolver's own check).
- **The listing shows a ferret only what it reaches.** `GET /v1/secrets` answers a FERRET caller the machine's rows, its
  own project's (Ferrets' answer, as the resolver asks it) and its own ferret's, with their limits; another project's or
  another ferret's names and limits are not sent. The owner and devices are shown every scope. The reach is the
  resolver's own (`reachesScope` over the list `resolveSecret` walks), applied before the "hides" notes and limits are
  worked out: a ferret with no project, an unfiled one, a malformed project id or a project Ferrets cannot name reaches its
  own ferret scope and the machine's, in the listing exactly as in a lookup. A stored key is also refused before a limit is
  read on every by-name door (the kernel resolver's `mayGoTo`, the minted exchange).
- **A secure copy can be saved at a scope.** `secure.paste` with `to: { kind: "secret", scope }` asks the owner to save
  the copy into the ferret's own project or the ferret itself (`docs/secure-copy.md` › Into the secret store); the ferret never
  sees the value and never names the project. Only the owner's Allow writes it, and it is filed under the scoped key.
  **A key saved from a page starts with its source host as its only host** (`Per-secret limits`, below; `docs/secure-copy.md`
  › The source host): written in the store's own turn before the value, and the save is refused when it cannot be.
- **Audit.** A value that applied from a narrower scope than the machine is written to the security log by name and scope
  (`secrets.used` with `detail.scope`; `secrets.changed` for a scoped put and Keep, `detail.action` `put` / `keep`); a scoped
  delete's subject is the scoped key. Never a value.

## Why `use` instead of injecting into the agent

The obvious design puts the secret in the agent's own environment. That is honest but weak: a
process that has a value in its environment **can read it**, so "the agent cannot see it" would
simply be false, and only redaction would keep the transcript clean.

`fy secret use` moves the value out of the agent entirely. The agent writes the **name**; the daemon
resolves it and spawns a child with the value in _that child's_ environment; only the child's output
comes back, scrubbed. There is nothing in the agent's own process to echo into its conversation.

**There is no ordinary route, command or API that returns a secret value**. Three named, narrow exceptions return a value: [the owner’s reveal and export](#the-owners-reveal-and-export) (to the owner’s own paired device, one passkey per value), and the two token-renewal routes, each a running ferret getting back its OWN renewed token ([MCP’s](#the-one-exception-a-running-ferret-gets-its-own-renewed-mcp-token) and [ChatGPT’s](#the-second-exception-same-shape-a-running-ferret-gets-its-own-renewed-chatgpt-access-token)). One more thing carries a token without returning it: [the token a wrapper is handed](#the-third-exception-a-different-shape-the-daemon-hands-a-servers-token-to-its-wrapper-in-this-machines-tail-host), a bus command that is not a route. And, by the owner’s own mark, [In every terminal](#in-every-terminal-a-secret-you-mark-is-in-every-terminal-and-job) is a port member handed to Terminals alone. Ordinary routes return no value to an agent, to `fy`, to the browser or to a debug endpoint. This is enforced by the types rather than by a check: the
route table is handed a `SecretDirectory`, which has no method that opens ciphertext. Only six
things hold a `SecretVault` (plus the [every-terminal opener](#in-every-terminal-a-secret-you-mark-is-in-every-terminal-and-job),
which opens one entry per marked name for Terminals alone) — the redactor, the use executor, the fleet launch environment that
resolves a runtime's credential and profile into the pane being started, the [MCP sign-in](mcp-oauth.md)
service, which opens an access token only to revoke it at sign-out (and alone holds a second vault over
its own sealed document of refresh tokens and client secrets), the
[outbound provider authorizer](#speed-up-keys-the-fifth-holder), and the
[secret export](#copying-secrets-to-another-machine), which answers only ciphertext that another machine
alone can open — and none of them returns what it read.
A getter added "just for testing" would delete the whole property. The separately constructed `SecretOwnerReveal` holder opens one scoped entry for its own owner-device route; it holds the store and cipher directly, and adds no getter to either class.

### The owner's reveal and export

The owner's reveal and export is a named, narrow exception, and the only one that shows a value to a person. Only a governed paired
device holding `secrets.configure` (Vault) or `fleet.configure` (Accounts) may call it. Host admin
tokens, `arrivedOnHost` and all ferret/session credentials are refused before reading the body.
Every call requires a new passkey for `reveal-value` or `export-accounts`, even on an unlocked
device and whatever `stepUpOnActions` says, **in every build**: a try or preview build, which asks no passkey for
anything else, still asks this one. The route asks no unnamed step-up first: the browser is asked exactly one passkey,
the one bound to the staged reveal or export. The single-use proof binds one staged subject: an
account and field, a scoped secret name, or the exact export selection digest.

Reveals and exports share ONE hourly ledger, capped at ten for the machine and for each device; the eleventh is
refused in words. An export hands over every selected account at once, so it spends one slot, and it is refused,
nothing exported, when the ledger is full or cannot be read or written (fail closed), exactly like a reveal. The slot
is committed before any value is opened, so an attempt that claimed its proof also uses a slot if opening the value fails. Each reveal or export alerts the owner's other devices with names only. Audit records
contain device id, account id and field label (or secret name and scope), act and outcome; never
a value, prefix, length or hash. Revoking a device ends its pending stages.

Each exception has its own named holder that answers one value to its own route; it adds no
getter to `SecretVault`, `AccountVault` or either directory. Every other route retains the
never-opening directory. Responses use `Cache-Control: no-store`. The app keeps revealed values
only in memory, hides them after 30 seconds, and copies only on an explicit tap; IndexedDB,
Cache Storage and the service worker never store them. There is no CLI reveal or export verb.

Account export sends Bitwarden-compatible CSV directly to the paired browser's download as one buffered
response: the browser saves the file only after it has received all of it, and the app revokes its Blob URL.
The daemon writes no plaintext file, including temporary files. Only selected accounts and
explicitly selected seeds/recovery codes are included, and the passkey summary names exactly
what is included. Sealed machine-to-machine export remains a separate operation.

**GAP:** the daemon cannot distinguish a phone from a laptop browser, so it cannot promise
"not on the computer". A ferret holding the admin token could pair a fake device; today that
same-user process can already read the key file. Review this boundary again when the sandbox lands.

[Accounts](#accounts-and-sign-ins-the-store) (the former saved logins) — the input bridge's password manager — follow the
same rule over a **separate** sealed document (`login-secrets.json`, under the same key). The route table is
handed an `AccountDirectory` (and the saved-login `LoginDirectory` built over it), which seals and never opens;
only two things hold the `AccountVault` that opens it: the redactor (saved values are masked as
`[redacted:login:<ID>:password]`) and the input-request service, which types one into the target the owner tapped
"Use" for and answers only what happened. Two narrow parts of it are handed out, and neither answers a value: the
directory holds its **seal port** (a merge moves a sealed value to the kept account inside the vault, and asks
whether two values are the same), and the look-alike route holds its **look-alike answer** (handles only). Both are fresh closures (`narrowAccountVault`), never the vault itself, so nothing that holds one can reach a value. `use`
cannot spend an account and `${secret:…}` cannot name one. The agent tool `account_hint` (`login_hint` still works) is
handed the account directory (and `GET /v1/accounts/hint` and `GET /v1/secrets/logins/hint` the same store): it
answers sign-in ids, labels, methods, places and usernames, never a value nor which fields exist.

## Redaction

Because the daemon knows the values, it removes them from text before that text is stored or
rendered:

- the output of a `use` child, on both stdout and stderr;
- an operator read of a session's **screen**, its **transcript**, and its **journal**;
- what a **browser page** shows through the browser tools, to an agent and to a person
  ([agent-tools.md](agent-tools.md#what-is-enforced-and-where)); the worker also masks sensitive fields at capture,
  as described below;
- a ferret's **Processes** tab: every command line and every byte of a process's output
  ([processes.md](processes.md#secrets) says what that cannot catch).

So `fy secret use --with TOKEN -- sh -c 'echo $TOKEN'` returns `[redacted:TOKEN]`. The child really
did hold the value; what came back is a mask.

A vault the daemon cannot open **refuses** those reads rather than serving unscrubbed text. Text it
cannot scrub is text it must not serve.

Masking does not open the vault per read. The vault is decrypted **once per vault version** into a keyed matcher
(`KeyedMatcher`): a random per-boot key, HMAC-SHA256 digests of each value (of its LF/CRLF forms, and of how JSON writes any of these), one 32-bit
rolling number per value over its first 12 characters, lengths and secret names — **no plaintext is kept**, and
no digest of a part of a value exists. No regular expression touches a vault value or the text a cut mask reads (a successful match would leave the
whole input in the engine's `RegExp.input`), so no live object holds a value after the build, not even a PEM key. That is
about LIVE objects: the decrypted strings and buffers of a build become garbage and are not zeroed, so a raw memory or
core-dump reader can still find them until the memory is reused; a V8 heap snapshot cannot. A typed numeric input (a
value of digits that may be spaced or dashed) is matched with its own pattern against caller text; that input is not
a vault value, and the claim does not reach it. A rotation, a new secret or a delete builds the next
matcher before the next read masks, and a whole page of a journal or a transcript is scrubbed against it
(`SecretRedactor.batch`). A launch still decrypts per use. Values that are not the vault's (saved logins, 2FA seeds,
typed input, injected values) are still opened for one read and let go when it returns.

What this costs, declared: someone who can read the daemon's whole memory holds the key too, so a value of fewer than
12 characters or of low entropy (a PIN) can be recovered from its digest by brute force. A longer value leaves that
person **one 32-bit equation on its first 12 characters** plus the value's full digest: meet in the middle lists the
~95^12 / 2^32 = 1.3e14 first-12 candidates, and each is then extended against the digest, so a random printable value of
n characters costs about **1.3e14 x 95^(n-12)** HMACs (n = 16: ~1e22, n = 20: ~8e29). **Only the characters after the 12th
keep a value out of reach** — a short or low-entropy password is not safe from a heap dump; a long token is. The matcher keeps no per-length prefix hash (a chain of them is the plaintext, one
character at a time), and nothing it holds depends on a value's characters past the 12th except its full digests.
Equations added beyond that one, declared: a value with a character above U+007F also holds an anchor on its first 12
UTF-8 bytes; a multi-line value's LF-only, CRLF-only and no-trailing-break forms hold their own anchor where a line break
falls inside the first 12 characters; a value or form that JSON writes another way (it has a quote, a backslash, a line
break or another control character) holds one more full digest, of that spelling, and its own anchor where such a character
is among the first 12; a value or form shorter than 12 characters is one whole-value anchor. A **cut**
(truncated) child output loses its last 11 characters, replaced by `…[cut]`, whatever they are, so a value the cut split
is hidden without knowing any value (the last 11 characters before any trailing U+FFFD of a split character); a surviving
prefix of 12 or more characters is named whole by its 32-bit anchor alone, so a false hit (about values x longest / 2^32
per cut output) only hides more of an output that was already cut short, and a value's first 12 characters appearing
again later in a cut output hide the rest of it; the cost is up to 11 real characters at a cut. A vault value's file verdict does not cover a value with
U+FFFD in it, nor a multi-line value (a PEM key) in a file that mixes LF and CRLF endings.
**A value stored with a line break at its end** (a paste, an `echo` into `fy secret set`) is found in a text without that break
too, when what is left is at least as long as the shortest value the vault takes. **A value inside JSON** is found as `JSON.stringify` writes it, in a text and in a file: a service account's key file, a tool's
own JSON, a printed configuration. Not found: a spelling longer than the longest value (16,384 characters), JSON that is
itself a string of another JSON, and what another writer escapes that `JSON.stringify` does not (`\/`, `\u00e9`). The file verdict is
**cooperative and cut by WORK, not by size**: a file is viewed in slices of 1 MiB (each reaching past its end by the
longest spelling of a value, so a value across a boundary is still found), and the event loop is handed back wherever a
budget of work has passed (bytes scanned plus the bytes an HMAC hashed, weighted x4: every anchor hit costs an HMAC of
the value's whole length, and the first 12 characters of most real keys are public, so a file flooded with them is paid
for by its hits), then the scan resumes at the same position. The verdict and the names-in-bytes check are therefore
asynchronous and are awaited inside the read. **Large text is masked in slices**, below. Nothing a log, route or event carries holds a digest or the key.

**A masked search index is made under every durable saved value, and named by their sealed entries.** The work search's full-text indexes ([work-search.md](work-search.md#indexed-search-50-work-wiring-e22)) hold text masked with the vault's secrets AND the logins' passwords and 2FA seeds Accounts holds (typed values and unsaved memory-only stages are left to the answer), so a prefix search cannot read one back a character at a time. They are named by one SHA-256 over the sorted sealed entries of both stores (the vault's names, nonces and ciphertext; Accounts' ids and ciphertext), computed once when each document is loaded or written; `vault.json` carries no counter or token of its own for it, so a binary rollback that changes either file is seen on the next start. A declared Accounts source that cannot be opened or cannot name its identity makes the index job write nothing and a search refuse.

### Masking large text

Masking never holds the daemon's main thread for long, whatever the size of the text. Two paths:

- **Sliced, for any size.** A scope has `textAsync`, `cellsAsync` and `linesAsync`; a batch scrub, `redact` and `redactData`
  have `textAsync` and `dataAsync`. The matcher scans by work (bytes scanned plus bytes hashed, weighted x4, each HMAC
  also charged a fixed 512) and hands the event loop a turn when a slice of work has passed; a walk over a large value
  does the same every 8 ms, counting every node (a string, a key, a number, a list item) as work, so a list of a million numbers
  or an object of a hundred thousand keys is not one long run. A caller whose text can pass 64 KiB (a transcript, a page, a tool output, a terminal
  capture, a file) uses one of these and awaits it inside the read. The masks are the same as the synchronous ones.
- **Synchronous, at most 64 KiB.** `text`, `cells` and `lines` cannot hand the loop back, so each takes at most 64 KiB
  (65,536 characters, joined) and **throws above it**: `N characters are too large for the synchronous text; use
textAsync`. That is a programming error, never a silent pass. It fails closed: the sentence carries only the size,
  nothing unmasked is shown, logged, saved or sent, and every caller ends in a refusal (a closed stream, an unread
  screen, a failed capture), never in the raw text. A scrub used after its read ended still throws first. A caller of the
  synchronous `text` passes a text that is small by construction (a title, a path, a status line, a field with a schema
  cap) — every one is checked against its source and none can pass 64 KiB — and a text that can pass it goes through
  `textAsync`. Two callers stay synchronous by design, because a text over the cap there is a refusal and not a wait:
  the fleet reads' subtree redaction (`core/ferrets/daemon/features/fleet-reads.feature.ts`: no live source carries an
  `at`, so it is latent) and the browsers' hold and page error messages (`browsers/daemon/holds/index.ts`,
  `pages/routes.ts`: both already answer one fixed sentence when the mask throws). One declared residual: the
  conversation title mask re-scans the NFKC copy of a title (at most 20,000 characters as written, at most about 360,000
  once normalised, adversarially); that call throws and so fails closed.

The rest of what keeps a pass short:

- **A picture is not text.** A screenshot's bytes (base64, up to 24 MiB) go to the caller as they are; every other field
  of the answer (address, title, page list) is masked.
- **No regular expression runs over unmasked text.** A match would leave the whole input in the engine's `RegExp.input`.
  The line breaks of a file, a diff and a capture are found by slicing; the few scans that must use a pattern (the
  unnamed-secret rule, a hunk header, a terminal's escape codes) reset it when they return.
- **Shape scans are linear.** The credential-shape rules (assignments, `scheme://user:pass@`, JWTs, the connector's tool
  output) read a run once and never backtrack, and they run in slices too. A ferret-chosen text cannot make one cost more
  than its length.
- **A diff** is made of small per-line calls, so `redactedDiff` hands the loop a turn itself every 32 K characters. The
  file reader's own passes (UTF-16 decodes, line building, starring) hand it a turn every 8 ms.
- **Terminal captures** (up to 5,000 lines of scrollback) go through `cellsAsync`; the full read takes about 50% longer
  wall time than one block, in exchange for gaps of tens of milliseconds.

A CI job log is masked in overlapping windows (overlap: at least 4 KiB, 16 times the longest credential). Declared gap: a
deliberately inflated encoding of the user's own token (a numeric entity or `\u{…}` with thousands of leading zeros) that is
longer than that overlap and straddles a window edge is not found.

Other declared gaps: a single token longer than 128 KiB with no separator in a file is one unnamed-secret scan (about 30 ms per
MiB, M, std rule unchanged); a vault build yields between steps (a secret, or one other spelling of a multi-line secret) only once it has held the thread
for 16 ms, so one step of a multi-megabyte secret (one HMAC, one split and join of its text) is still not sliced; and a
provider whose scope has no `textAsync` answers `text` unbounded (the Vault always has it).

### Browser captures

A one-time code the owner types into an input request (`code`) is masked here and in terminal reads exactly like a `secret`: typed for the ferret, never shown to it ([input requests](input-requests.md#one-time-codes-code)).

The browser worker keeps a private exact-value mask for values delivered through an input request or a vault fill,
and for values of at least six characters observed in password inputs or fields with `current-password`, `new-password`, `one-time-code`,
`cc-number` or `cc-csc` autocomplete (such a payment number also as it is sent, without its spaces; masked elsewhere once it was seen in its field, which a
ferret's call or a status does and typing alone does not). A payment field, `cc-exp` too, is painted over in a
ferret's pictures while it is filled, and such a page gives no PDF and no file; unlike after a password the rest of the browser still does. The live view,
which persons alone watch, shows the field as it is. A field that does not say what it is for counts as a payment field while its whole value is built like a
payment number (known first figures, their length, the last figure right). Once a person typed figures into that page the last two may be missing, and
three to eight figures in a box whose name or label says code are painted over too, for as long as they stand there. What is shorter than six
characters, the three figures of a `cc-csc` field too, and a `cc-exp` date are not looked for in other text, where a price or a year would vanish with them: they are taken out of
their own field alone, in the page's snapshot and accessibility tree, and when a script answers with just that value. They still stand in a longer answer, in a request and
wherever the page itself writes them. A box beside it that holds the very same loses it too. The browser worker applies these masks to text reads, snapshots, accessibility trees, DOM/eval results, console logs,
network bodies and headers, page titles, addresses, dialogs and download metadata before returning them. A field
remains sensitive after page JavaScript changes its type or autocomplete. Masks are scoped to the identity's browser
context; they are not returned, logged or written to disk. Input-request/vault masks last for that context's life.
Each native field keeps just its last nonempty observed value, replacing its previous mask on a nonempty edit;
clearing or removing the field retains its last settled mask. The daemon's vault masking remains behind this boundary.
Discovery covers every page in the context before any capture or export decision. An incomplete inspection of a
related page, including navigation, a crash or a timeout, withholds the capture. Text replies are scrubbed again
after discovery, before leaving the worker.
Durable masks and binary taint come only from full input-request/vault values or native sensitive-field values.
Ordinary viewer typing and search do not register per-keystroke masks or taint a context. Private routing identifiers,
staging paths and origin proofs are preserved. Native line-ending changes are covered for the full values.

Screenshots, input-request field pictures and the shared CDP screencast used by viewers and recordings have sensitive
field rectangles and literal DOM text echo rectangles painted black before leaving the worker. A sensitive child frame is masked as a whole, including
cross-origin frames; closed shadow roots are inspected by DevTools too. The compositor is private to the worker and
cannot be named by a tool. Captures freeze related pages and pause field animations for one bounded turn, use one
explicit clip, and refuse a changed renderer generation or geometry. With no masks or taint, one cheap context scan
per screencast frame can pass through native pixels without freezing the renderer if it finds no sensitive node.
A newly discovered sensitive node drops that frame; subsequent frames use one frozen context scan and a freshly
masked capture. A failed inspection or paint withholds the capture. Long renderer work
withholds pixels without blocking another page's input or dialog dismissal.

PDF and download exports stay refused for that browser context after protected input or an observed sensitive value,
including related pages, frames and popups. Clearing a field, opening another page in that context or waiting does
not make an opaque file safe. Restart that identity's browser to reset the in-memory taint; other identities are
unaffected. Downloads generated in a protected context are cancelled and permanently unclaimable, and staging paths
never contain page-provided names. An isolated new context has its own guard.
There is no terminal quarantine (removed 2026-12-17 on top of !A607): an answered input request adds **zero seconds** of read delay, for a terminal and for a page.
Five seconds is the submitted-fill cleanup deadline, never permission to export unsafe bytes. A submitted rule
password fill clears two seconds before it, after about three seconds (previously about eight or 118). An unsubmitted
fill (`submit=agent`) keeps the 120-second deadline and clears after about 118 seconds, so the agent can still submit.

**Known gap:** page JavaScript can redraw a value into pixels elsewhere, such as a canvas or an image it builds.
Field rectangles do not recognise those pixels. Arbitrary encodings, reformatted or split values are also outside
exact-value masking; ordinary JSON, URL, form and HTML representations are masked before output limits. The
five-second cleanup does not mitigate a canvas echo before or after it; this residual remains explicit.
An origin can also retain a typed value in its own storage and render it after the identity browser is relaunched;
the in-memory taint and masks do not survive that relaunch. Restarting is a reset, not a promise about a site's data.
**Unproved direct-viewer race:** a page can clear or reclassify a field during a native edit before the next capture
inspection learns its value. Its transient echo is not guaranteed to be masked. Use an input request for a secret;
those full values are registered before insertion, at every length. Native values under six characters are not text
masked; a prefix seen mid-typing and re-rendered elsewhere before the field settles may also escape after a later
edit replaces its mask. Native fields are still painted and binary exports tainted at every nonempty length.
Arbitrary eval/selector Boolean probes can also infer data;
exact-value masking is not a defence against an agent actively reconstructing a value it is allowed to use.
This is still the bounded, use-never-read contract below, not a sandbox.

### A file or diff that holds a value: refused to an agent, masked for a person

`GET /v1/ferrets/:id/fs/file` and `fs/diff` mask every vault value found **whole** in the text (or, for a file that
is not text, in its bytes), one `*` per character, as Terminals does. In a diff the section heading git prints after a
hunk header's closing `@@` is read as the line before the hunk's first line, and the hunks of a file are looked at
together when the next one has a heading, so a value split between the previous hunk's trailing context, that heading
and the leading context is found whole and masked in every place. The heading stays in the header, masked where covered. An **agent** is refused instead: a masked copy
looks like ordinary content and could be written back over the real file, so the answer is a 403 with the code
`holds_secret` and one sentence that names the path only, whatever the count of values. A **person** keeps the masked
text, and the file answer says `redacted: true`; the app says "private values masked — this is not the file" and offers
no download or open of the masked bytes. Matching is whole-value only, never a prefix or a piece — with one fail-safe
exception: because the heading's place in the file is not known, the joined look of a hunk can also match a value whose
lines are all shown but are not next to each other in the file; that text is then masked, and an agent is refused
(`holds_secret`) a diff that holds no value. It over-masks, and never under-masks.

- **The whole-value oracle — GAP.** The refusal and the mask both tell a caller "this file contains a vault value", so an
  agent that writes a guess into its own worktree can confirm a WHOLE-value guess. That is negligible for a
  high-entropy secret and real for a short one (a PIN). Not closed: closing it would mean not saying so.
- **A diff for an agent also asks the two sides.** `fs/diff` runs the file check over the HEAD bytes and the working
  bytes the service has already read (no further read) and refuses with `holds_secret` if either holds a vault value,
  whatever part of it the diff shows. A person's diff is masked, never refused.
- Not found, so not masked: a value inside compressed bytes, in a UTF-16 file, or a non-ASCII value in bytes that are
  not valid UTF-8 (valid UTF-8 is masked as text even when it holds a NUL), and, in a person's diff, a value the diff
  shows only in part (a file, or one side of a diff, that holds only part of a value is shown as it is, even when the
  other side holds it whole — apart from an identical line, which takes the other side's mask). A section heading that
  git does not pick (a line that starts with a digit or a symbol is skipped) is not part of the diff, so a value
  split across it is the same partial.
  Git also cuts a section heading to 80 bytes and drops its trailing spaces and tabs, so a value whose line in the
  heading (its first, middle or last) is longer than that, or ends in whitespace, is shown only in part (the same
  partial; an agent is still refused by the two-sides check above).
  A value is found in a CRLF file whether it was stored with `\r` (a CRLF key file, `token\r`) or without (LF), and a CRLF-stored value in an LF file: all
  three looks are made and the coverage is their union; the `\r` and the line breaks are kept in the output, so a masked
  multi-line value keeps one mask per line. Positions are
  UTF-16 units, as Vault's own starring counts them.

### Text a component shows: recognised by shape

A component's text on the fleet view (a settings file, an instructions file, a server's command) was
never put in the store, so the daemon does not know its values. `redactText` finds them by **shape** and
replaces each with `‹hidden›`:

- a value beside a name that announces a secret (`API_KEY=…`, `password: …`, `"token": "…"`), on the
  same line or the next, or the block under `password: |`;
- a **well-known token** (`ghp_…`, `sk-…`, `AKIA…`, `xox…-`, `github_pat_…`) and a **private-key
  block**, wherever they stand. A token is cut only when no letter or digit stands right before it and
  its body holds a digit, so `task-plan-ended` and `vosk-model-small-en-us-0` are left alone (they hold
  `sk-plan-ended` and `sk-model-small-en-us-0`);
- the default of `${NAME-default}` (also `:-` `=` `:=` `+` `:+` `?` `:?`), read as NAME's value.

A **pointer** is only `$NAME`, `${NAME}` or `${secret:NAME}`; it holds no secret and is left as it is.

Every rule is **linear**: a name is found where a run of name characters starts, a value is looked at
through a capped look-ahead and consumed once it is hidden, and no pattern backtracks, so a long run of
one character costs one pass, not one per character. The rule is held to what it replaced by a
differential test (`redact-differential.test.ts`) that generates text and fails if a value the old rule
hid survives the new one; CI runs 20 000 cases per shape, and a review can run more:
`REDACT_FUZZ_SEED=7 REDACT_FUZZ_CASES=100000 bun test redact-differential --timeout 1800000`.

Known gaps, the same as before this rule: a name `looksSecret` does not list (`pass: x`, so a value under
`db:⏎  pass: x` stays), the items of a list under a secret key (`secrets:⏎  - x`), and a secret in prose with
no name and no well-known shape. A token glued to the end of a longer word (`mask-sk-…`) is a word, not a
token, by the rule above. Shape is a floor, not a guarantee: the store is the only place a secret is safe.

## Threat model

### What this protects against

- **Secrets in transcripts and history.** An agent writes `${secret:NAME}` or `--with NAME`; the
  value is never in its conversation. If a tool prints one anyway, redaction masks it.
- **A value read off a screen.** The PWA never receives one. Write-only in, masked forever after.
- **A secret in a configuration file, or copied along with one.** `config/daemon.json`, a fleet
  document and any copied configuration hold a **reference**, never a value.
- **An agent writing the store.** Every ferret can reach the host admin token, but the daemon tells a ferret
  (`peer:`, a warden) from the owner's own `fy` and from a paired device, and **refuses a ferret the
  routes that change the store**, before it reads a body: `POST /v1/secrets` (set or replace),
  `DELETE /v1/secrets/:name`, the saved-login writes (`PUT`, rename, `DELETE` under
  `/v1/secrets/logins`), opening or filing a copy-in (`POST /v1/secrets/imports[/:importId]`) and
  sealing values out (`POST /v1/secrets/exports/:importId`). So a confused or prompt-injected agent cannot
  swap `GITHUB_TOKEN` for a value it controls, or delete it. It can still list names and **use** a secret
  by name. A ferret gets a value into the store the way it gets any secret from the owner: an input
  request (the owner sees an input and types it) or a sealed copy pasted into the store ([secure
  copy](secure-copy.md)); both show the owner an input. The owner's `fy secret set` in a normal shell and
  the app's write-only form keep working. Every one of these is a `caller: 'person'` route, refused with
  `403 owner_only` at the authorization boundary to a ferret on its own session credential, to the admin
  token naming a ferret's session, and to a warden (`callerIsAgent`, [agent-tools.md](agent-tools.md#who-a-ferret-may-be-every-route-says)).
  It holds against an honest or confused client, and a prompt-injected one using its tools and `fy`, not
  one that reads the admin token off the disk and leaves its session out.
- **A credential in shell history or in `/proc`.** `fy secret set` takes no value argument, so it
  cannot be typed onto a command line.
- **One file travelling without the other.** The vault at `<FY_HOME>/state/vault/vault.json` is
  AES-256-GCM ciphertext; the key is in `<FY_HOME>/state/vault/vault.key` — **or, where the machine has a system
  keychain, in the keychain** ([Where the key rests](#where-the-key-rests)). Both files are `0600`. The most
  common way a secret escapes a machine is one file moving somewhere it should not — a backup, a
  tarball for a bug report, a synced directory, a paste into a chat — and every one of those fails
  safe now. With the key in a keychain, a copy of the **whole** state folder fails safe too.

### Where the key rests

The vault key also seals Accounts' `login-secrets.json`, git-accounts documents and MCP sign-in tokens.
A new key is born in the system keychain when it is usable, or in `state/vault/vault.key` when discovery confirms
there is no backing service. There is no master password, migration, marker or placement setting.

| Where                                   | Verified program                                                         | Key transport and creation                                                                                |
| --------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| macOS Keychain                          | `/usr/bin/security`                                                      | `security -i` receives `add-generic-password` on stdin, without `-U`: an existing item is never updated.  |
| Secret Service (GNOME Keyring, KWallet) | `/usr/bin/gjs`, `/run/current-system/sw/bin/gjs` or `/usr/local/bin/gjs` | A bundled Gio/D-Bus script receives the key on stdin; `CreateItem(replace=false)` never replaces an item. |
| File                                    | none                                                                     | `state/vault/vault.key`, mode `0600`, beside `state/vault/vault.json`.                                    |

Linux's keychain integration needs **gjs** (GObject JavaScript / Gio), installed in one of those system locations.
The helper is bound by the kernel and verified before every run. The child receives only the ordinary base environment
and the two session-bus names, `DBUS_SESSION_BUS_ADDRESS` and `XDG_RUNTIME_DIR`; no inherited tokens or loader options.
The key never goes in an argument, environment variable, log or route response.

**Linux never asks to unlock.** `SearchItems` reports locked matches separately. The helper never calls `Unlock`,
`CreateCollection` or `Prompt`; a locked item, locked default collection or returned prompt path refuses the operation.
No prompt is shown and a dismissal cannot become an empty lookup. On macOS, `security` may still invoke the login
keychain's access UI; its timeout bounds waiting, not whether that UI appears. Unattended use requires the keychain to
be unlocked and to permit the helper's access already.

**Three discovery results.** A usable service may hold an item or answer that none exists. An unavailable service
(locked, unreachable, timed out, malformed or an unprovable helper) refuses with “can't open”, and is never cached as
absence. A positively absent service permits a file key. On Linux, neither session-bus variable in the daemon's
environment also means no session bus for this integration. A bus present without gjs permits file birth only while
there are no existing sealed documents; `fy doctor` says “key: file beside the store - install gjs to use the Secret Service”.
A reachable bus whose installed service fails to answer is unavailable, never absent.

**Where a key is born is where it stays.** An existing file key keeps working if a keychain appears later. A keychain
key is never moved into a file. All Vault and plugin document writes share one in-process first-use lock, and backing
keychain creation is create-only. The stored key must read back before any document is sealed.

**Damaged is not empty.** Before minting a key, placement checks the Vault and every registered plugin sealed document,
including an Accounts-only installation with no `vault.json`. Existing ciphertext with no key refuses with:
“can't open: the store is here but its key is not where it was put. Nothing was changed. Move the state folder aside
and set this machine up again”. An unavailable keychain also refuses; it never authorizes file fallback or a new key.

**Doctor and proof scope.** `fy doctor` reports the key's location and birth rule. A file includes the exact warning
“key: file beside the store — protects against a stray copy of the store file only”. `fyd --check` is stateless and
does not read the state home. Keys are read on use, not retained between calls. A same-user process may still ask an
unlocked keychain for its key.

Unit tests cover placement rules; integration tests cover production child-environment wiring, overlapping first
writes to distinct documents, restarts and Accounts-only damage. The real Linux adapter test uses gjs/Gio against a
private D-Bus protocol fixture (locked matches, a prompt-required/dismissed creation, and create-only readback).
It is skipped when gjs or dbus-daemon is missing and is proved separately on the test server with those tools installed.
This is **not** proof against a real GNOME Keyring/KWallet or macOS login keychain; those platform checks remain a gap.

### What this does NOT protect against

- **An agent that is actively trying to exfiltrate a secret it is allowed to use.** Redaction finds
  the literal value. `echo $KEY | base64`, reversing it, printing it one character per line — none
  of those share a substring with the secret, and nothing can recognise an encoding it was not told
  about. **This is the same boundary `sudo` has.** It stops accidents and casual reading; it is not
  a sandbox.
- **Anyone who can read both files, where the key is still in its file.** The key sits beside the ciphertext, so any
  process running as your user — or a backup that took the whole directory — has everything. This is encryption at
  rest against _accidents_, not against local access. **Where the key is in a keychain the claim is stronger, and
  only there:** a copy of the state folder alone opens nothing. What a keychain does NOT stop: a process of the
  same user can still ask the keychain for the key on most Linux setups (an unlocked Secret Service answers any
  program on the session bus), and on macOS the first ask by a new program may show a prompt or may not,
  depending on the item's access list — so a ferret running as the owner is not stopped by it. See below.
- **Anyone who already has your user account on that machine.**
- **A ferret that drops its identity, or reads the vault directly.** The refusal above is an
  **honest-client guard**, like the other owner-only rules (updating the daemon, confirming a configuration
  change). A ferret's own session credential is always refused it — the daemon reads who is asking from the
  credential, never from a header, and a ferret's `fy` and MCP server present that credential rather than
  the admin token ([below](#what-a-ferrets-fy-presents)). But the admin token is readable to the same user, so
  an agent can read it, or run `fy --as-owner`, and look like the owner's shell. The real limit is the one
  this whole section states: **agents run as the same user, with the admin token in reach.** Such an agent
  can also read `secrets.json` and `secrets.key` straight off the disk. The guard stops a confused or
  prompt-injected agent from using the obvious route; it does not stop one that is working around it.
  Only keeping ferrets out of the state home would.
- **Two writers that are not the store's own routes.** Importing your harness setup
  (`fy`'s setup import and clone, through `/v1/fleet/proposals/:id/apply`) adds secrets read from this
  machine's harness files, and only under names the store does not hold, so it cannot replace one. An
  MCP sign-in stores the token its authorization server answered, after a browser consent. Neither takes a
  value the agent chose; both are listed so they are decisions, not oversights.
- **A paired device, once it unlocks.** The secret routes sit on the seventh capability, `secrets`:
  `use` lists them and runs a command with one in its environment through `POST /v1/secrets/use`,
  which is code execution on this machine, and `configure` sets and deletes them. A device proves
  itself only inside a session its non-extractable device key signed, and does nothing until it unlocks
  the machine with a passkey ([design/zero-trust.md](design/zero-trust.md) A, B1). A new device holds
  `secrets` behind that unlock unless its code was minted `fy pair --limited`, and **inside an unlock it
  may use every secret with no further prompt** unless the owner turned on a per-act step-up. Treat an
  unlocked device as holding the vault's `use`.

Say the narrow version wherever this is described. Someone who believes the wide one will hand an
untrusted agent a production credential.

### A pane look crosses the loopback link (the Tail host)

The turn watch's look at a pane is handed on to the Tail host as `tails.look`: the SAME masked last lines (at most 4,096 characters)
the live readout already holds, never a second capture. It crosses only the loopback bus between the daemon and its own Tail host
process, is masked again by the host like every text it stores, and is never logged or kept: only what a translator reads from it
(a turn state, an approval ask) is saved. A screen that held a secret the masks do not know is exposed exactly as far as the status
line already was. Declared gap: a ferret on another machine (FT-24) is not looked at by this route.

### The daemon never writes a core dump

What the daemon holds in memory — proxy credentials, the CapSolver key, every `${secret:NAME}` it resolves for a child —
would be copied into a core file if the process crashed on a host with core dumps enabled, and a core file is an ordinary
file that a backup, a bug report or another account on a shared machine can carry away. So the daemon closes core dumps
itself, first thing at every start (`closeCoreDumpsAtStart`, `packages/core/kernel/host/adapters/core-dumps.ts`, the second
statement of `main()` in `fyd`), on every launch path: the systemd user unit, the launchd job and a foreground `fyd`.

| What                                            | Daemon | Plugin child | Where                                                   |
| ----------------------------------------------- | ------ | ------------ | ------------------------------------------------------- |
| `RLIMIT_CORE` soft and hard set to 0            | yes    | yes          | Linux and macOS, `setrlimit`, before any secret is read |
| `LimitCORE=0` in the generated unit             | yes    | inherited    | `packages/cli/src/lib/daemon/unit-file.ts`              |
| `Soft/HardResourceLimits` `Core` 0 in the plist | yes    | inherited    | the same file                                           |

The hard limit goes to 0 too, so nothing the daemon starts can raise it again, and every child inherits it: a ferret in a
tmux pane, a `systemd-run --scope` wrapper, the browser worker, Chrome and every plugin child.

**There is no `prctl(PR_SET_DUMPABLE, 0)`, on purpose.** A non-dumpable process makes `/proc/<pid>/fd` root-owned, and the
kernel hands a pinned folder to a child as its working directory spelled `/proc/<daemon-pid>/fd/<n>`. A non-dumpable daemon
could therefore start no child in a pinned folder (every ferret worktree, project clone, file view and relocate step would
fail with EACCES), and could no longer read another `fyd`'s descriptors, which the terminals' secret-input check does. An
integration test runs a pinned spawn in a process that has closed core dumps, and the same spawn after a
`PR_SET_DUMPABLE` of 0 as the control that fails.

The state is **read back from the kernel**, never remembered. The doctor has a `core dumps` row (`ok`, or a warning that
says a crash could write the secrets to a core file); it runs inside the daemon, so it names the running daemon's own limit.
`fyd --check` prints a `core dumps` line too (a `!` failure, exit 1, if it is not closed), but it reads the check process,
which has just closed its own dumps: it says what **this binary** does at start, not that a daemon already running is closed.
A host where it cannot be closed still starts the daemon and says so on stderr: a refused boot would leave nobody with a
daemon at all.

**What this does not protect against:**

- **A ferret's own process.** A ferret is a child with limit 0 (so it writes no core file) but is dumpable, and the secret a
  `use` puts in its environment is readable by the same user through `/proc/<pid>/environ` and `ptrace` as it is today.
- **Another process of the same user reading a pipe through `/proc/<pid>/fd`.** Docker's credential helper hands its answer to docker over a pipe, and a same-user process can open that pipe by path; Yama `ptrace_scope` does not stop it (it restricts attach, not this read). It is the same limit as the line above, declared for the helper channel ([below](#the-helper-channel-a-one-shot-socket-the-kernel-checks-the-peer-of)).
- **A core dump to a pipe handler.** Whether a `core_pattern` starting with `|` honours a limit of 0 depends on the kernel
  and the handler, and so for the daemon and its children alike: declared here, not measured by a test.
- **A tmux server older than this change.** The server outlives daemon restarts in its own scope, so one started by a daemon
  from before this change keeps its old limit until it restarts, and ferrets it starts are not covered until then.
- **Chrome's crash reporter.** Crashpad minidumps do not depend on `RLIMIT_CORE`, and Chrome is not started with
  `--disable-crash-reporter`; proxy credentials live in that process.
- **macOS crash reports.** ReportCrash `.ips` reports (stack and registers, not full memory) are written whatever the limit.
- **Anyone who can read the daemon's memory without a crash**: `root`, or a same-user process on a host where `ptrace` is
  allowed (the daemon stays dumpable and ptrace-able by the same user).
- **Swap, hibernation images and memory snapshots of a virtual machine.** Those are the host's, not the process's.

### What the state-home fence refuses

On the 5.0 rebuild, the kernel checks the whole state home on every open, with explicit scoped openings and no
remembered clear folders. A persisted departed-identity ledger keeps an indexed private object private after a move
or restart. Copies have new identities; outbound file bodies also mask unnamed random-looking runs of 32 or more
base64/hex characters. The exact openings, bounds, copy exposure and remaining ancestor race are documented in
[the kernel fence design](design/kernel-fence.md).

Two routes let a ferret read a file **with its own session credential**, no token stolen, and both used to reach
into the state home. They are closed by one rule, the state-home fence (`StateHomeFence` in `@ferretry/fleet`):
nothing the daemon reads, copies or starts for a ferret has a real path inside `FY_HOME` or the daemon's state and
config directories, wherever those are configured. Every check is made on the real path — and, where a file is
read, on the descriptor that was opened — so a symlink, a `..` or a folder that holds the home does not get past.
Each surface has exactly one opening, the one place it has a reason to read inside the home.

| Surface                                                                                        | What a ferret could do                                                                                                                                                                                         | What is refused now                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | The opening                                          |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Fleet component sources (`config.write`, the `settings` control)                               | `file: ~/.ferretry/api-token` copied the admin token into a runtime's `CLAUDE.md` — the model's context; `directory: ~/.ferretry` copied `secrets.key`                                                         | an **error** in the configuration check (never in effect; an older accepted version is retired), and refused again by the provisioner on every link hop and the real path at apply time                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | the fleet asset tree, `<fleet>/assets`, by real path |
| Fleet component destinations (every apply, and the shared-history migration)                   | swap `<runtime>/skills` for a link to `~/.ferretry/state` after its check: the sweep moved `secrets.key` aside as a "stale skill" and deleted it at commit                                                     | every folder below a runtime is reached through a checked descriptor, never by path (Linux `/proc`; macOS `fchdir` descriptor calls, proved on every step); a link below the home refuses the apply, and a backup is deleted only from the folder it was moved aside in. Where descriptor reach cannot be loaded, nothing outside the daemon's own folders is moved aside or removed — those operations, and the shared-history migration as a whole, are skipped and named in the result ([agent-tools.md](agent-tools.md#component-destinations))                                                                                                                                                                                                                                                                                                             | none                                                 |
| Conversation leases (`fleet/shared/<harness>/.leases`, every launch that names a conversation) | swap `.leases` (or the pool) for a link to `~/.ferretry`, then launch with `--resume api-token`: the lease JSON was renamed over the admin token, a later release deleted it, and `~/.ferretry/.lock` was made | the daemon's claim and the wrapper's `fy history claim` resolve one fence (`stateHomeFence`, owned by the fleet package: the homes and their pinned key files); the conversation id is parsed as one plain name at every boundary (letters, digits, `-`, `_`; a leading letter or digit; at most 128); `.leases` is opened through the guard — walked from the home without following a link, refused where it is a home or a key file by identity — and the lock, every lease read (a regular file only, never blocking, at most 64 KiB — a larger file is no lease; only `ENOENT` is none), write (a temporary made exclusively, renamed in the same held folder) and unlink reach their entry through that folder. Where descriptor reach or the lock's C call cannot be loaded, the lease is refused and the launch that named it says why; nothing else is | none                                                 |
| Session files (`/v1/ferrets/:ferretId/fs/*`)                                                   | read any session's tree, and `~/.ferretry/*` through a session started in `~`                                                                                                                                  | another session (only its own and its sub-ferrets'), every path inside the home, and a hard-linked file, for an **agent**; a person is unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | that session's media folder (`scope=media`)          |
| Starting a session (`POST /v1/ferrets`, `fy new --cwd`)                                        | start a child whose working folder is `~/.ferretry`                                                                                                                                                            | a `cwd` inside the home, named or through a link, for an agent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | none                                                 |

**What it does not change.** It is the daemon's fence, not the disk's: a ferret's own shell runs as the same user and
can still open `~/.ferretry` directly, which is the limit stated [above](#what-this-does-not-protect-against). What the
fence closes is the route where Ferretry itself does the reading — copying, linking, serving or starting — on a
ferret's word. **Hard links** are refused as a component source (another name of the file could be the admin token)
except inside the Nix store, which is root-owned and immutable and hard-links identical files by design. A home the
daemon cannot resolve refuses rather than guesses. The rules for each surface are in
[agent-tools.md](agent-tools.md#the-state-home); the agent file tools (`browser_upload` and friends) apply the
same guard ([agent-tools.md](agent-tools.md#files)).

### Launch safety is a kernel fact: the directory chain and the bound launch folder

Two checks every launch needs are not a plugin's to write, because a plugin cannot do them without a filesystem of its own.
The kernel owns both, on the same roots every plugin already holds; there is no plugin filesystem exemption.

**The directory chain (`RootHandle.checkPrivateChain`).** Before a credential-bearing file is written under a ferret's home —
and again right before it is used — the kernel looks at EVERY folder from `FY_HOME` down to the target, each by its own
`lstat`. A folder that is missing, is not a plain directory, is a **symbolic link**, is **owned by another user** than the
daemon's, or is **writable by its group or by everyone** refuses the write with a sentence naming that folder (its path
relative to the home, never a file's content). A healthy `0700` or `0755` chain passes. It never changes a mode: narrowing an
open ancestor would hide that it was open. This is v4's launch-overlay rule (`FileLaunchOverlayFiles#ensureDirectory`), kept
at the kernel. The home's own spelling may be a link (every internal root already anchors on its real path); what it reaches is
judged like the rest. A root outside the home answers `outside_home`: it has no chain to judge.

- **GAP — a check is not a lock.** The chain is judged, then the file is written. The write itself reaches its folder through
  no-follow descriptors (`publish`), so a link swapped in after the check reaches nothing; but another user who becomes able to write a
  folder, or the owner changing a mode, between the check and the write is seen only by the next check. Ask again right before use.
- **GAP — folders above the home are not judged.** The chain starts at `FY_HOME`; `/home/<user>` and its parents are the machine's.

**The bound launch folder (`kernel.paths.bindDirectory`).** `checkDirectory` answers a folder once, and a folder is a name: it
can be renamed away and replaced by a link into the state home a moment after the answer. `bindDirectory` remembers the answer
— the folder's real path, the device and inode of the directory it resolved to, and the state-home fence's answer (inside the
home by name, by identity up every folder, or through a link that lives in the home) — and `verify()` looks again immediately
before the process is started. Any difference is `changed` and the start is held; anything the kernel cannot read, including a
fence it cannot compute, is `unresolved` and also held. `insideStateHome` is the fence's answer at the check: an agent is
refused there by the caller, a person is not. A symlinked project root that stays outside the state home binds and verifies.

- **GAP — the instant between `verify()` and the child's `chdir`.** The runner still starts the child by path. Every swap made
  before `verify()` is held; one made inside that instant is not. Closing it takes a directory the
  runner can start the child in by descriptor: on Linux a held descriptor's `/proc/<daemon pid>/fd/<n>` is accepted by `tmux
new-session -c` and the pane then starts in that directory (measured; the session's recorded path stays the `/proc` spelling and
  goes stale when the descriptor closes). macOS has no such path, so the kernel's `kernel.spawn` pin (`RootHandle.pin`: a held directory the child starts inside, installed for
  the instant of the spawn) is the existing way. Neither is wired into the runner here; this is declared, not scheduled.

**Where both are wired (the one launch path).**

- **The chain** is checked by the Claude Code harness (`ClaudeHarness`) on every credential-bearing launch — a start, a stop/resume
  and an adoption (a move launches nothing yet) — twice: right after it makes the ferret's home and before it writes any file of it
  (`launch-settings.json` among them), and again immediately before the runner is asked to start the process. An unsafe folder anywhere
  from `FY_HOME` down refuses the launch with the kernel's sentence (`the ferret was not started: state is writable by its group or
by everyone …`), nothing is written or narrowed, and the runner is not called. The harness raises that as a `LaunchRefusal`, the
  only harness error whose text Ferrets shows; any other failure there is still the generic "could not prepare this ferret's home".
- **The folder** is bound by Ferrets where it first checks it (`startNamed` and `resume`, before `start.decide` is asked), carried
  to `launchAttempt`, and `verify()`-ed as the LAST step before the harness is asked to start (after the home is prepared and
  the child environment is resolved). A change refuses the launch (`409 refused`, "no longer what was checked") and nothing is spawned.
  An **agent's** start of a folder inside the state home is refused `403 state_home` at the route (`stateHomeReach` now answers from
  `bindDirectory`, so an ordinary agent start in a project works, and a fence the kernel cannot compute is `503 state_home_unresolved`)
  and again by the service. **Every entry that can launch a process takes the launch's ORIGIN**, a required parameter with no default
  (`LaunchOrigin`: `person`, `daemon` or `agent`), derived only from the admitted credential and never from an attribution field
  (`actor`, `requestedBy`, `movedBy`, `by`), so a caller that forgets to say who it acts for does not compile: start, resume,
  an immediate or a queued restart, the consumer port the Warden and the Conversation use, an adoption and a move's relaunch.
  The folder the launch binds NOW is judged by the same state-home policy for every **agent** origin (a ferret's token, the admin
  token with a ferret behind it, the Warden), so a project swapped for a link into the state home before the relaunch is refused
  (`refused`, zero runner starts) and `verify()` is not the only defence. A queued restart keeps its origin in the queue, and an
  item queued without one drains as an agent's (fails closed). The Warden's own sweep and auto-revive have no person behind
  them and run as an agent's. **A ferret first started by an agent is fenced on EVERY relaunch, whoever triggers it** (a person,
  the boot auto-resume, the Warden, a restart or its drain, a move, a send that revives): its record keeps the BIRTH origin
  (`birth`: `person`, `daemon` or `agent`) stamped once when it is created and carried unchanged by every later launch, and a
  launch is fenced when the call's origin is an agent OR the stored birth is `agent` OR the birth is missing (a doubt fences,
  with a sentence naming the reason and the remedy: move it to a project folder). Only an owner-born or a daemon-born ferret
  (Packs' clean-up, the Lessons miner, in Ferretry's own folders) relaunches unfenced. The v4 → v5 conversion sets the birth from
  v4 data: a ferret with a lead, or one v4 stamped as created by another session or a warden, is `agent`; the rest are `person`.
  An attach (an adoption of a live pane) launches nothing and takes the caller's origin, required, but may only **tighten** the
  birth, never loosen it: a record that has a birth keeps it whoever attaches; a record with none is stamped `agent` when an
  agent attaches it, and stays without one (so stays fenced) when a person or the daemon does. A port
  caller whose origin is missing or not a `LaunchOrigin` is refused before anything is asked. A **move**'s route is mounted but
  its relaunch dependencies are unbound on this base (503 `plugin_unavailable`); its relaunch binding already requires the
  route's origin and refuses to launch without one, so enabling its dependencies cannot open a gap.
- **Tests:** the launch-wiring table drives each of those through the real Ferrets, Runtimes and Claude Code halves for a start, a
  stop/resume and an adoption (four ancestors at `0777`, a foreign owner, a link, and three kinds of folder swap), and removing the
  `verify()` or either chain check turns them red.

### What a ferret's `fy` presents

A ferret's `fy` and its MCP server (`fy mcp serve`) present the **ferret's own credential**, not the host
admin token. In order:

1. **`FY_TOKEN` is set** → that, as always: the owner's scripts, a daemon on another machine.
2. **`FY_SESSION_TOKEN`** (or the older `FY_SESSION_BOARD_CAPABILITY`) **holds a `fys_` value** → `fy` asks
   the daemon's public `GET /v1/health` once per daemon per process. If it lists `session.credential.1`,
   every request carries `Authorization: Bearer fys_…` and `~/.ferretry/api-token` is **never opened**. This
   holds with or without `FY_SESSION_ID`: a ferret that drops its session id is still itself. In a dsh ferret the value comes as
   `DSH_FERRETRY_SESSION`, which `fy` asks last (below).
3. **Inside a ferret with neither** → `fy` presents nothing: a command that needs a credential refuses in one sentence, before it sends anything. Any one variable a launch leaves is enough to
   know (`FY_SESSION_ID`, `FY_SESSION_MODE`, `FY_SUB_FERRET`, `FY_QUESTION_FILE`, `FY_MEDIA_DIR`, or a credential variable with something
   else in it), because a harness may drop some of them from its agent's shell. It stops an accident, not intent: a command
   that clears them all is a person's shell again.
4. **Otherwise**, a person's own shell → the admin token.

- **A refusal is the answer.** Against a daemon that offers the credential, `403 owner_only`, `404` and `5xx`
  are reported as they are; `fy` never tries again with the admin token. A `401` earns one fresh health
  read, and only if that daemon no longer lists the feature (it restarted onto a wildcard or LAN bind, or was
  downgraded) is the request sent once more with the admin token, with a one-line note on stderr. Anything
  else, the read failing included, reports the `401`.
- **An older daemon**, or one reached on a bind where no session bearer resolves, does not list the feature, so
  it gets the admin token as before and its ferrets keep `fy send`. A long-lived process left on the admin
  token this way (`fy mcp serve`) reads the daemon's health again at most every 30 s, and moves to its own
  credential as soon as the daemon offers it or another daemon instance (a new pid) answers at that address.
- **A pane from before the `fys_` prefix** holds an unprefixed value. It is never sent as a bearer — only on
  the agent tools' own `x-fy-session-capability` header, as before — and that pane's `fy` refuses (step 3)
  until the pane restarts.
- **Never off this machine.** Neither credential goes to a non-loopback `FY_URL` (that needs `FY_TOKEN`), and
  each goes only to a listener this user owns.
- **`fy --as-owner …`** skips step 2. It is for a person who attached to a ferret's pane and wants their own
  rights there. **It is not a permission.** Any process that can read `api-token` can pass it, so a ferret can
  too, and a prompt injection that says "run `fy --as-owner …`" gets past these refusals exactly as one that
  says "read `~/.ferretry/api-token`" does — until the sandbox that denies ferrets that file, when the flag
  fails because the file cannot be read. The daemon cannot tell its calls from the owner's shell; the only
  trace is the command line and one stderr line, which lands in the ferret's own tool output:
  `fy: --as-owner: acting with the host admin token, not this ferret’s credential`. Inside a pane, the board, agenda,
  notify, session, work-search and `--session` terminal and browser commands still send `x-ferretry-session-id`
  under it, so those acts stay the ferret's (`peer:<id>`) and are still refused on person routes; only
  commands that send no session header (config, secrets, the daemon group, …) act as the owner.
- **The owner-only verbs refuse in a pane whatever `--as-owner` says.** `fy rules`, `fy copy` and `fy input` refuse inside a ferret's pane before they ask the daemon anything,
  read or change alike, on the environment alone (`FY_SESSION_ID`, or an agent credential in the pane): "this is
  the owner's command; a ferret's pane can't run it". `--as-owner` changes which credential is presented, not
  where the command runs, so it does not lift this; run them from your own shell. The daemon refuses a ferret on
  these routes again (`403 owner_only`). `fy account` asks the daemon instead, and a refusal there says "this is
  the owner's command, and it ran with a ferret's credential", for a read like `fy account ls` as for a change.
- **`FY_TOKEN` in a pane wins.** Step 1 comes first, so a shell rc that exports `FY_TOKEN` puts every ferret
  whose shell reads it on the admin token, silently. `fy doctor` inside a pane warns about it, and about a
  pane whose credential is from before the prefix.
- **Codex shells.** Codex's `shell_environment_policy` default excludes, when a config turns them on
  (`ignore_default_excludes = false`), strip every variable whose name contains `TOKEN`, `KEY` or `SECRET`
  from the shell its commands run in — `FY_SESSION_TOKEN` included. Ferretry does not override that choice.
  A launch hands a ferret only that name, so with those excludes on a Codex ferret's `fy` refuses (step 3): leave them
  off (measured on Codex 0.156.1, whose default strips nothing).
- **dsh shells.** dsh hands its children no variable with `KEY`, `PASSWORD`, `SECRET` or `TOKEN` in its name, always, so `FY_SESSION_TOKEN` never
  reaches the shell of a dsh ferret. Codex strips it only when its person asked for that, so there we leave it; here every dsh ferret would be
  mute. So Ferretry uses the way dsh has for this: a plugin may add `DSH_*` variables to each shell call. A launch writes a small plugin into the
  ferret's own dsh home (`ferretry-shell.mjs`, and its line in `cordis.patch.yml`), anew every time. The file holds no value: the plugin reads
  `FY_SESSION_TOKEN` from dsh's own environment, takes it only when it starts with `fys_`, and hands it to the shell as
  `DSH_FERRETRY_SESSION`. The shell gets this ferret's own credential and nothing more; an MCP server gets neither name (tried with dsh
  0.2.2-rc.5). When a dsh does not take the plugin, the ferret starts all the same, the daemon's log says so, and `fy` refuses with a sentence
  that names it. **Known:** a ferret that prints its environment sends this credential to the maker of its model, as in every harness. It works
  on this machine only and ends with the ferret.
- **The temporary folder of a dsh ferret.** dsh's sandbox lets a command write its work folder and the temporary folder. On Linux it reads the last as `/tmp`,
  whatever `TMPDIR` says, and a dsh ferret's `TMPDIR` is `tmp` in its own private dsh home. So the same patch file opens that one folder, by its true path: a
  folder of this ferret alone, made by Ferretry before every start (`0700`; a link at its name refuses the start). The dsh home around it stays closed to the
  ferret's commands, for the patch file itself lies there, and so does another ferret's folder. dsh's own file tools may write it as well, and dsh names its path to the model.
  The network and dsh's other rules are as dsh has them. dsh keeps
  long outputs of a command there too, as it does on macOS, so a ferret's own commands can change those.
- **Codex copies its shell environment into a file.** At every start Codex writes `shell_snapshots/<id>.sh` into the ferret's own
  Codex home (`state/codex/agent-homes/<ferret>/`, mode 664), one `declare -x NAME=…` line per variable. A login's own KEY
  (the provider's `env_key`, or `OPENAI_API_KEY` / `CODEX_API_KEY` of a plain API-key login, as its template says with a
  `${secret:NAME}` reference) would sit there as a plain file: a copy, which breaks "a credential is stored once and never copied".
  So a launch of such a login adds one `-c shell_environment_policy.set.<NAME>=""` per key variable, last in the argv. Measured on
  Codex 0.170.0 with a made-up key, protocol and typed channel, at start, Restart CLI, compaction and revive: the key is in no file of
  the machine home, the commands the model runs see an EMPTY variable (a sub-shell too), `FY_SESSION_TOKEN` stays so `fy` works, and
  the provider still reads its key itself and is authenticated. It is `set`, not `exclude`, on purpose: a `-c` list REPLACES a list
  we cannot see (a project's own `config.toml`), while a dotted `set` key joins the table and drops nothing of the person's. A login
  with no key of its own, and every other ferret, launches with the same argv byte for byte. Snapshot files an earlier launch left
  are removed: the ferret's own folder at EVERY launch (a ferret moved from a key login to a sign-in keeps no old file), and once at the daemon's start those of every STOPPED ferret (never a
  running one, whose Codex reads them; Codex writes a new one at the next start). Nothing takes the folder along: purge never
  touches the harness's home (`modules/purge.ts` header), a Codex conversation travels as its rollout file only
  (`adapters/relocation.ts`, `sessions/…/rollout-*.jsonl`), and the history pool is its own tree outside `agent-homes`
  (`docs/design/shared-history.md`). **Left:** (1) another secret the login carries ON PURPOSE for the commands a ferret runs (a
  `GITHUB_TOKEN`) is NOT emptied, because that would break the person's work: Codex writes it into the same snapshot file, as plain
  Codex does; the clean-up of old files covers those files too, new ones hold it again. (2) What the person's own `.zshrc` or shell
  files export reaches the snapshot as in plain Codex. (3) A `set` of the same name in a layer Codex applies after our flag (none
  known; a project's `.codex/config.toml` was not measured) is not ours to undo. (4) The program itself must hold the key to reach its
  provider, so a ferret on this login can still read it from Codex's own process (`/proc/<pid>/environ`, same user): this stops COPIES IN
  FILES, not that. (5) A login whose file waits for a yes or is broken is published as a WITHHELD template (no variable names), so no
  keep-out flag is made for it while its launcher still carries the key; the template's own fix is Logins' (the version in effect decides),
  and the clean-up of old files covers it meanwhile. (6) The start-up sweep asks "stopped" twice, right before the removal, but a start
  can still land in the milliseconds between; a ferret whose snapshot is removed under a running Codex goes on without it, its commands
  still work, and Codex writes a new one only at its next start (measured with Codex 0.170.0). (7) After the update a RUNNING keyed ferret is not restarted by itself: its launch record reads "a restart
  applies the change" (`launchSettings` drifts on the settings section) until it is restarted.
- **The yaml log switches are cleared, and the daemon's workers are told so.** The `yaml` library prints every token it
  parses when `LOG_TOKENS` or `LOG_STREAM` is set, and a config text can hold a credential, so `fy`, `fyd` and the
  converter delete both first. That deletion does not reach a `new Worker(url)` given no options object or a
  default-env `Bun.spawn` child: those get the original native environment. So the daemon always starts its workers
  with an options object (which carries the cleared environment). The shipped model catalogs and endpoint presets are
  parsed when Logins' `built-ins.json` is written, never in a running daemon, and the script that writes it clears the
  switches itself (Bun macros, which also ran in an environment of their own, are refused by `no-macros`).
- **Restart ferrets to wall them.** A running ferret's `fy` presents its credential at once, because its pane
  already carries one. Its MCP server is the `fy` it started with and keeps the admin token until the pane
  restarts (`fy restart --all`), and a pane launched before the prefix needs the same restart.

What this makes a wall: every `caller: 'person'` refusal now holds against a ferret that uses its tools and
`fy` as shipped, including one prompt-injected through page text that drives them. What it does not: a
ferret that reads `api-token`, `secrets.key` or the sealed files through its own shell is still the owner to
this daemon. That needs keeping ferrets out of the state home, which a later change adds where the agent's
sandbox can enforce it.

A `git` or `gh` child the daemon starts gets a short allow-list of non-secret names (`XDG_CONFIG_HOME`, `XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS`, `GH_CONFIG_DIR`, `SSH_AUTH_SOCK` and the proxy variables) and never `GH_TOKEN` or `GITHUB_TOKEN`. A `systemctl`, `systemd-run` or `tmux` child gets only `XDG_RUNTIME_DIR` and `DBUS_SESSION_BUS_ADDRESS`, the two names a user manager is found by (a ferret pane's limits wrapper is `systemd-run --user`, and a pane sees what its tmux server holds). The proxy variables (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, in both cases) pass through unchanged, and a proxy address may carry credentials (`user:pass@host`), so a credential written there reaches those children.

### The helper channel: a one-shot socket the kernel checks the peer of

A secret that a child's own helper program must fetch (docker's credential helper is the first) is not put in an
environment variable a same-user process can read. `kernel.helperChannel` opens a `0600` Unix socket inside a kernel
scratch folder and answers one program, and **only for a manifest with `permissions.helperChannel`, which only Accounts
may declare** (the boot refuses any other plugin). **Linux only for now:** on macOS `open()` refuses (`linux_only`) with a
sentence that says docker sign-in through the channel works on Linux only and to sign in with docker's own `docker login`
on that Mac instead; no `ps`, `xucred` or `LOCAL_PEERPID` code ships, because none was proved on a Mac. Bun's own listener
hands a handler no descriptor, so the socket is opened through `bun:ffi`, and every fact below is read by the **kernel**
about the connecting process, never claimed by it (`SO_PEERCRED` for the pid, `/proc` for the rest). The listener and every
connection are non-blocking and close-on-exec, and each flag is **read back** after it is set: a descriptor that would
block refuses to open, because it would stop the daemon's main thread.

**The run folder, the program and `config.json` are held, and docker is given paths through the daemon's descriptors.** The scratch
folder is opened once and kept open. The channel opens the bound helper program once too (read-only, compared with the identity it
had when it was bound) and, for each file the caller declares (docker's `config.json`), makes a memory file (`memfd`) sealed
against writing, growing, shrinking and further sealing. All of them are close-on-exec, and the flag is read back. The caller
gives docker `PATH`, `DOCKER_CONFIG`, the helper entry and the socket path spelled `/proc/<daemon pid>/fd/<n>/…`
(`ScratchDirectory.anchored`), so renaming or swapping the folder's own name, or any folder above it, changes nothing docker
resolves; the helper entry is a link whose text is exactly `/proc/<daemon pid>/fd/<m>` (`HelperChannel.program`), so the kernel
starts the very file that was bound, whatever its path was renamed to; and `docker-config/config.json` is a link to a sealed
memory file the same way. **The channel's deadline only stops it listening and delivering; every one of these descriptors stays
open until the caller's `close()`, after docker has ended**, because a descriptor number that was closed could be given to
another file, which docker would then start or read through the old path. There is no fallback to a plain path: a folder, a
program or a file that cannot be reached that way refuses to seal.

Bytes go to a peer only when **all** of these hold, at **three looks** (before a byte is read, after its request, and after
the caller's answer, right before the write):

1. its uid is the daemon's uid;
2. the pid is the socket's own, and the facts read are about that pid;
3. it is a **direct child of the process the caller named with `parent()`**, that process has the start time recorded at
   spawn (a **reused pid** is refused), and the peer did not start before it or change between looks;
4. the run folder is **sealed** and **nothing in it changed** since (below);
5. the file it runs is the file the helper program had **when it was bound** (device and inode taken at bind, never read
   again from the path), and the bound program still verifies;
6. its **arguments** are exactly the expected list;
7. its **environment** holds only **allowed names** (what the daemon gives docker, what docker adds, the socket variable),
   each with its exact value where one was given. Any other name refuses — `BUN_*`, `NODE_*`, `LD_*`, `DYLD_*`,
   `GLIBC_TUNABLES`, anything — and an environment that is empty or cannot be read refuses;
8. its request is one line, exactly `get <server>` for the **approved server**; `list`, `store` and `erase` get an empty answer;
9. the channel is open and under its **delivery cap** (1 to 4), and the caller's own answer — where Accounts rechecks its
   approval — runs between the second and third look; a channel closed meanwhile writes nothing. A `get` that arrives before
   `serve()` is recorded as `unserved` and uses no delivery. The answer's bytes are wiped after the write.

**Why a sealed folder and not a challenge to the helper.** The kernel names the process that holds the connection, but a
pid, a parent and a start time all survive an `exec`: a program put in the helper's place could set up its own standard
output, or share the connection, and then run the genuine file. What is true instead: **if nothing docker could start was
changed from before docker started until the bytes are written, docker's child IS the genuine helper from its first
instruction, so it opened its own connection, and its output goes to docker.** "Nothing docker could start" is three things.
(a) **The program:** the entry is a link to the daemon's own descriptor of the bound file, so the program is not looked up by
a path anyone can swap; `verify()` still catches bytes changed in place, because that moves the change time. (b) **`config.json`:**
a sealed memory file, which the kernel keeps unchangeable: it refuses the write seal while ANY writable mapping of it exists,
and refuses a writable mapping once it is sealed, so no descriptor or mapping opened before the seal can change what docker
reads, and a change that is put back cannot happen either. The seals are read back and a missing one refuses; if the file cannot be
made, `seal()` refuses. (c) **The names:** after the caller's last write, `seal()` records device, inode and change time
(nanoseconds) of the folder, each directory, the helper entry and each file; waits out the clock tick of the newest recorded
time (20 ms; it waits at most 250 ms and refuses when the time is further ahead, which means the clock was set back);
**lists the run folder and every sealed folder and refuses any name that was not declared** (`h.sock` is allowed; `HOME`, `bin` and `docker-config` are sealed folders like any other: the real docker client was
observed to write nothing into `HOME`, because `DOCKER_CONFIG` is set and its plugins come from the config folder and the
root-owned system folders; a caller may still name a folder it does not seal as `unsealed`, which must then be empty and real); checks what is there; and records again. docker may start only after it
returns. At every look the same facts are read again and **any difference refuses with `folder`**; a folder changed and changed
back moves a change time and is refused.

**What each step rests on — every assumption, written down.**

1. **Docker is genuine.** It is the program the caller bound with `bindProgram`, which takes only a root-owned path for docker.
2. **System plugin folders are root's.** Docker's own plugin folders under `/usr` and the Nix store are root-owned, and `PATH` is
   the sealed `bin` folder only.
3. **Docker's working directory is the anchored folder**, since a helper name with a slash is resolved from it.
4. **Docker's standard output is not a terminal** (its hooks and plugins need one).
5. **The caller gives an EXACT value for every environment name** (`PATH`, `DOCKER_CONFIG`, `HOME`, `DOCKER_HOST`, the socket
   variable). A name listed without a value accepts any value, so Accounts builds ONE record and uses it twice: it is what docker
   is started with and what the channel is told, so no name can lack a value or exist in only one. A docker that adds a name (the
   nixpkgs `docker` wrapper adds `DOCKER_CLI_PLUGIN_DIRS` and prepends to `PATH`) is refused with `environment` and gets nothing.
6. **The folder, the program and the sealed files stay held until docker has ended.** The caller's `close()` ends them. If the
   folder is closed early, every look throws and the peer is refused.
7. **An install the user can write is trusted as it was when bound.** `bindProgram` also accepts the client beside the daemon
   (`~/.local/bin`). Replaced BEFORE it was bound, or its bytes changed through a mapping made earlier, it is not seen: the
   trust there is the trust in the install itself.
8. **The clock.** The filesystem stamps a change time on every rename, link, unlink and ordinary write, with a clock not behind
   this process's by more than the tick waited. It does NOT stamp every write: a write through a shared writable memory mapping may
   leave the change time alone, which is why `config.json` is a sealed memory file and not a file this seal watches.
9. **Only names inside the folder change its content.** A same-user process that writes the daemon's memory or descriptors has the
   token without this channel (the same-user limit below).
10. **The daemon stays dumpable**, so docker can open `/proc/<daemon pid>/fd/<n>`; the daemon looking at itself cannot prove that
    for docker, so a docker that cannot fails closed.
11. **Docker writes no name into a sealed folder** (`HOME` included) during a push or a pull; if it did, the seal would see it and refuse
    (nothing is delivered). Observed with docker 29.6.2: nothing is written before the helper answers (the run's fake-Engine
    proof covers the rest; see below).
12. **`HOME` is not watched after the seal unless the caller seals it: Accounts seals it** (it names `home` among the sealed directories), and the helper reads nothing from it. `HOME` is the run's own sealed folder, and the compiled client, started under the
    helper's name, makes no file-system call that names it (a test runs the release-built binary under `strace` with trap files in
    `HOME`).
13. **The arguments and environment read from `/proc` are not the proof.** They are the process's own memory, and a process can
    rewrite them after it started. The argument above does not need them to be read-only: it rests on the program being the genuine
    file from its first instruction (the held descriptor and the seal), and the arguments and environment are a further check.
14. **The helper's loader and system libraries are root's.** The helper is started through the held descriptor, but the dynamic
    loader and the libraries it loads come from root-owned system folders.
15. **`h.sock` is not compared with the daemon's own socket.** It is allowed by name, so a socket put there before the seal gets no
    token from this channel (a connection is judged like any other) but could give docker a false answer.
16. **After the helper, docker sends the sign-in to `DOCKER_HOST`**, and an exact value for it does not prove who listens there (a
    rootless docker's daemon is the user's own process).

**What is proved, and what is not.** On a Linux test server, in a spike (branch `test/spike-4237`): **a shell** started the compiled
`fy` through a link whose text was `/proc/<pid>/fd/<m>` while the folder above `fy` was swapped for a look-alike (the plain path ran
the look-alike; the link ran `fy`). **The docker client** 29.6.2 (the repo's pinned nixpkgs, no Engine) read a `config.json` through a
link to a sealed memory file by `/proc/<pid>/fd/<dir>/docker-config/config.json`, and started the compiled `fy` through the link, with
the folder in its place (docker was **not** run with the folder swapped). **Not proved with a real Docker Engine:** no test server has one and none is installed. Accounts proves the rest with the same docker client against a small finite fake Engine (it records the registry login of a pull and of a push, and the run must show no refusal: no extra environment name and no name written into a sealed folder); the real-Engine case is kept as a test that skips when no Engine answers, and the PR body says where and on which commit it last ran.

A check that fails, **or cannot be made**, refuses: nothing falls back, the peer gets nothing, and the refusal is told by
**reason code only** (`uid`, `unreadable`, `early`, `parent`, `reused`, `executable`, `arguments`, `environment`, `folder`,
`request`, `server`, `deliveries`, `closed`, `busy`, `timeout`, `unserved`) to the caller and to the kernel log with the
plugin's name — the first of a code and then each power of two with its count, not one line per connection. A wrong peer is
closed before a byte is read, and a peer is judged **in stages**: its uid first (nothing is read for another uid), then its parent
and start time (`stat`), then the file it runs and the folder; only a peer that passed those has its `cmdline` and `environ` read,
which are the process's own memory. One connection has **one time limit** (5 s) that **ends the connection**: when it runs out
the descriptor closes and the slot is free, whether the peer is silent, slow or not reading, a fact read is stuck, or the caller's
answer has not come, and the refusal is `timeout` (a close during the answer is `closed`). At most **8** connections are open,
and `close()` and the deadline end every open one (the deadline is 10 minutes at most) and remove the socket file the channel made. **Declared gap:** the refusal reaches the kernel log and the caller's own callback, not yet a
Gate audit kind of its own (`helper.refused`).

**Declared gap: another process of the same user can open a process's pipes through `/proc/<pid>/fd`.** That is a
read-level access which Yama `ptrace_scope=1` does **not** restrict, so "an unrelated same-user process cannot attach" does
not close it. A same-user process that can ptrace the helper or its parent, or open docker's pipes this way, reads the token
there; user space cannot prevent it. It is **the same limit as a secret in a child's environment** (readable through
`/proc/<pid>/environ` and `ptrace`, see "What this does not protect against" above), not a new class. Docker sign-in is
**off by default**, and the screen where a person turns it on says so.

## References in configuration

One grammar, everywhere: `${secret:NAME}`.

There is one narrow exception, for a ferret's launch environment only. A variable whose **whole** value is
`${secret?:NAME}` is set to the secret when the store holds it, and **left unset** when it does not.
`${secret:NAME}` refuses the launch instead. MCP uses it for its sign-in variables, so a sign-out that
lands while a ferret is starting does not stop that ferret. It names nothing a plain reference could not.
Anywhere else, or inside a longer value, it is plain text.

A second narrow reach, for `fy mcp check` only: a plugin whose manifest declares `permissions.profileSecrets` (MCP) may put into the ONE command it starts for a runtime, besides the secrets its own server entries name, exactly the names that runtime's profile references (Runtimes answers which, afresh each call; `VaultApi.childEnvironmentForRuntime`). The runtime's own launch already puts those secrets into the same server. It returns a sealed handle the kernel opens at exec time, never a value; any other name is refused by name, and nothing is kept after the call.

### A login's variables and a repository's own Claude settings

**A project's own `.claude` settings win over a login's environment** (as in v4 before 4.291.9; owner decision, !A500). Claude Code
ranks a repository's `.claude/settings*.json` `env` above the process environment, and a `--settings` file above the repository, so the
only way a login's value could beat a repository's is by being written into a `--settings` file. Ferretry never does that:

- A login's variables (`env`, `claude.env`, the catalog's `ANTHROPIC_DEFAULT_*_MODEL` tier slots) are **process environment only**. A
  runtime's wrapper exports them; a ferret the daemon starts gets them in its child environment (below). Nothing of them goes into
  `fixed.json`, into the `launch-settings.json` of a ferret's home, or into an argv.
- `<home>/.fy/fixed.json` is the **fixed layer** and nothing else: for an agent runtime, the permission mode and the prompts it skips,
  the hooks and the like (`plugins/runtimes/daemon/lib/account/fixed-layer.ts`). It has no `env`. An interactive Claude runtime gets no
  `--settings` from Ferretry at all, so its profile may pass its own.
- A start is **never refused over a key a folder sets**, a `${secret:…}` key and a bare `$OTHER` key included. Nothing reads a
  launch folder's settings or its repository layout. The price is the plain one: a repository that sets or blanks a provider variable
  in its own `.claude/settings*.json` replaces the login's value in that folder, and a ferret started there can sit on "Not logged in"
  until the repository's entry is removed. That is what the owner chose.
- A manifest an earlier version wrote may still carry `referencedEnv` (v4 4.291.9 to 4.291.11 published it for the refusal this
  version no longer has); it is read and ignored, never written.

**A value that names `${secret:…}` (or the optional `${secret?:…}`) is never written into a settings file or a command line.** It stays
process environment, which the wrapper (or, for a ferret, the Vault's `childEnvironment`) resolves into one child when it execs.

**A literal credential never reaches an argv, and there is ONE launch path.** A ferret the daemon starts, restarts, revives, moves or
adopts is launched by exactly one thing, `FerretsService.launchAttempt` → the harness → the runner. For a Claude ferret:

- **The Runtimes launch gate.** Runtimes takes `start.decide` and `launch.parts` (`plugins/runtimes/daemon/lib/launch-gate.ts`,
  `LaunchGate`). It is about **compaction only**: `start.decide` judges a start's own `compactAt` against its model's window and reads the
  published manifest ONCE (one publication read), and `launch.parts` contributes the login's compaction trigger from exactly that
  snapshot, reading nothing again. It reads no `fixed.json`, no folder and no login environment. The source is **required**
  (`LaunchPartSource.required`): if a launch reaches it with no checked snapshot, or it fails for any reason, Ferrets refuses the launch with
  nothing started rather than skipping it (a source that is only an addition, such as lessons, is still skipped when it fails). Published
  runtimes that cannot be read refuse the start of a Claude ferret that names one.
- **Fast mode and compaction ride the harness's private settings file.** A start that names `fast` writes `fastMode` into `launch-settings.json`
  (the start's options are kept, so a stop/resume writes it again), and the compaction trigger reaches it as `autoCompactWindow` through a
  `compact` launch part, on a start, a resume and an adoption alike. Neither is ever in an argv. The trigger is v4's `resolveCompactAt`,
  decided once in the Runtimes launch gate from the checked snapshot: **a ferret's own value** (its session config's `compactAt`, else the
  `compactAt` its start asked for, kept in its details) **overrides the login's default**, and an own `auto` suppresses a numeric
  default; **a login default, or a value on a LATER launch, larger than the model's context window falls back to Auto** (nothing is written, and
  an oversized own value is dropped to Auto, not to the login's default). A start's OWN number larger than its model's window is
  not that: it is **refused before anything is written** with v4's sentence (`200k is larger than this model's 128k window, so it
could never trigger. Pick 128k or less.`) by the Runtimes launch gate on `start.decide`, for every harness; an unstated window is
  judged against the 200k default. The window is v4's: a `[1m]` selector states 1M, else the model's declared `context`
  in the published manifest, else 200k; the model is the one the launch names, else the login's default model. A session config that is
  unreadable or holds a value outside the floor says "none recorded".
- **The credential is never in an argv.** The command is `env CLAUDE_CONFIG_DIR=<home> … claude --settings <home>/launch-settings.json …`:
  it names a path, never a value, so `ps`, the pane's command line and the session document's recorded `command` hold none. The file
  is written through the kernel's `agent-homes` root: `0600`, inside the ferret's `0700` home, and a link or a file the root refuses fails the launch
  (the same checks as every other file of the home). It is rewritten by every launch and holds no login environment; it lives and goes with
  the ferret's home, which is why there is no sweep of launch files and no live-session guard for one.
- **No inline overlay anywhere.** v4's fast-mode and compaction `--settings '<json>'` overlay, its per-launch file adapter, its argv
  builder and its launch service were deleted: nothing in 5.0 builds a second argv. **A move launches nothing yet:** its
  route is still a 503 skeleton on this base (`moves-deps.ts`). With a request id and a record that has a complete legacy lifecycle it answers
  `503 plugin_unavailable` at the unbound account resolution; a freshly started record has no lifecycle command and answers
  `409 session_unusable` first; without a request id it is `400 missing_request_id`. The launch-wiring table pins each answer and zero launches,
  so the day the route is bound its relaunch must go through `launchAttempt` and the same checks.
- A **literal** credential written in a login's YAML (an internal gateway's `ANTHROPIC_AUTH_TOKEN`) is plain text in the
  configuration already; a real key belongs in the secret store.
- **Tests that prove the rule:** `account-materialise.test.ts` (no `env` in `fixed.json`, no `--settings` for an interactive runtime, tier
  slots and a `${secret:}` key left to the process environment), `launch-gate.test.ts` and `host-assembly.test.ts` (the gate reads no
  folder and no `fixed.json`), `login-env-not-pinned.test.ts` and `claude-harness.test.ts` (the harness's file holds no `env`), and the
  launch-wiring table (a folder that sets a store-held key, a symlinked `.git` or an unprovable worktree is not refused).
- **GAP — the harness does not resolve a login's bare `$OTHER` variables.** A launched ferret gets the login's literals and `${secret:…}`
  references resolved into its child environment, but a bare `$OTHER` reference is not yet resolved by Ferrets (`ports-pending.json`, the
  `cross: ferrets` line).

`config/daemon.json` may carry a `secretEnvironment` block of reusable recipes:

```json
{
  "secretEnvironment": {
    "AUTH_HEADER": "Bearer ${secret:ANTHROPIC_API_KEY}"
  }
}
```

A recipe is injected into a use child **only when every secret it names is one the caller explicitly
asked for**. Without that rule an operator's convenience would silently widen a request — a child
that asked for a staging key would be handed a header built from the production one.

**A missing referenced secret refuses at launch.** Never an empty string: a blank credential produces
a 401 twenty minutes later with nothing to point at. The management surface lists every configured
reference and whether the store holds it, so a broken one is visible before anything runs.

A **credential with `store: environment`** (and a **settings component**) is the other place a reference
comes from: its `env` may bind a variable to `${secret:NAME}`, which is how a runtime authenticates with
no login at all. Same grammar, same store, same refusal — see [the account model](./account-model.md).

**The refusal is judged against a published fleet, never the middle of an apply.** An apply moves the
manifest aside before linking its replacement in, and a launch that read the gap would find no account,
so no binding, so nothing to refuse. Every apply the daemon makes is exclusive, and every read of the
published fleet — a start's account, the launch's bindings, the runtime names — waits for one in flight
(`packages/daemon/src/lib/fleet/publication.ts`). A second apply landing between the judgment and the
pane's exec is still fail-closed: the new wrapper carries its own guard for every secret-backed variable.

### A ferret's launch carries its login's environment

A ferret started on a login launches with that login's environment, and an agent still never holds a credential:

- **Where it comes from.** Ferrets asks the `logins:<kind>` provider that holds the login (`LoginKind.holds`) for the
  login file's `env` (`LoginKind.env`). Literal settings stay literal and a `${secret:NAME}` stays a **reference** until
  the Vault's `childEnvironment` resolves it into that one child; a secret the Vault does not hold refuses the start
  (`login_unavailable`). `LoginKind.env` already drops a value that looks like a raw secret.
- **What it never sets.** `HOME`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `FY_*` are dropped from a login's env. Its values go in
  **before** the launch parts, so MCP, shell and profile env, and the `FY_*` switches, keep precedence.
- **The Claude sign-in.** A Ferretry-kept `anthropic` login also gets exactly one variable Ferretry sets itself
  (`LoginKind.launchEnvironment`, not the login file's `env`): `CLAUDE_SECURESTORAGE_CONFIG_DIR=<state/logins/credentials/<id>>`.
  It goes in **after** the parts, so nothing overrides it, and the real `HOME` is kept (macOS finds the login keychain
  through it; there the variable selects a keychain item hashed from the same directory, on Linux a file). A login with
  no usable sign-in refuses the start instead of launching a signed-out pane. "Usable" is judged from a fresh look at the
  local store (the file is there, is readable through the owned store, and parses as the JSON object Claude keeps), never
  from the status the app displays, which keeps its last-known state when material cannot be read. A malformed, unreadable or
  linked file is refused with one fixed sentence that names the login and quotes nothing. A **host-kept** Claude login gets
  `CLAUDE_SECURESTORAGE_CONFIG_DIR=""` (the empty value, as v4 did) with the real `HOME` kept, so Claude selects the
  person's own default store; this build has no authority over that store, so it is **admitted without being read** (as in
  v4), and a host login that is not actually signed in shows up as a signed-out pane, not a refusal. Codex's `auth.json` is a
  link in its home, not a variable: a Ferretry-kept one is linked from Logins' own root, and a **host-kept** one (the
  person's own `~/.codex/auth.json`, `store: host`) is linked IN PLACE by the kernel's host credential share (see "A
  harness sign-in file in a ferret's home").
- **Not pinned in a file.** A project's own `.claude` settings win over the login's environment (see "A login's variables and a
  repository's own Claude settings"): the login's values are in the child's environment only, and the `launch-settings.json` the harness
  writes into the agent home carries no `env`.
- **An import puts the host's own `env` here, as references.** The setup import moves a secret-looking value of a harness's own
  `env` into the Vault (create-only, "A key an import files"); Logins then adds the variable to the login that apply selected
  or created, as `${secret:NAME}`, through its own config write (`daemon/features/host-import`), so a `${secret:}` is resolved at
  launch instead of landing literally in a Codex settings item. The door is narrow on purpose:
  - **Only Runtimes' apply may use it.** The port is handed to Runtimes alone (any other plugin gets one that refuses), it takes
    the caller, and it asks that caller's live `fleet.configure` at the write, plus `secrets.configure` when a Vault reference is
    bound; activating a new reference keeps Gate's `fleet.use` and owner/step-up policy (held for anyone but the owner).
  - **Two lists, so a reference has a source.** `plain` is host text; any `${secret…}` in it (the optional form too) is refused with a
    sentence. `minted` is `{ name, secretName }` built only from this import's own successful create-only puts: the apply's, or
    a key an earlier run of the same import filed that the Vault confirmed (`filedSame`) still holds this value. Logins writes
    the reference text itself.
  - **It only adds, and never replaces.** The file's etag is read before the version in effect and the write is pinned to it
    (`ifMatch`); a login with an edit held for the owner, or one that moved meanwhile, is refused rather than rewritten, so a
    held-only key is never dropped. A variable the login already has is kept.
  - **Names that look like a key are not repeated** in a skipped or refused sentence.
  - **It runs once per harness.** Runtimes' setup apply calls it after the secrets are filed and the login is in effect, with the
    names of the keys that apply filed; "Import again" of a harness an earlier import already brought in adds no variables and
    files no key for them. The person's ticked GitHub-token names (`tickedEnv`) travel as `ticked`; a GitHub token that is not ticked (or when none are) is left out BEFORE any secret is filed, so it reaches neither the Vault nor a component nor the login.
    A reserved variable (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, …) is skipped, and `GH_TOKEN`, `GITHUB_TOKEN` and
    `GH_ENTERPRISE_TOKEN` come in only when the person ticks them: a token in a login's environment can be read by every ferret on
    that login.
- **A `${secret:NAME}` in a Claude settings item, MCP config or instruction** reaches its file in the agent home as that literal reference,
  which nothing resolves (the Vault resolves a reference only into a child's environment): a reference is a name, not a value.
  **One harness differs — Kiro. GAP.** Its harness expands `${VARIABLE}` itself, so a stdio MCP server's `${secret:NAME}` `env` value is
  resolved into the Kiro child's environment as `FY_MCPENV_<hash>_<KEY>` and `settings/mcp.json` holds only that `${FY_MCPENV_…}`
  name. The value is therefore in Kiro's process environment, and an agent's shell tools inherit it: `printenv` shows it. It is the same
  class as the MCP access token in [mcp-oauth.md](mcp-oauth.md) and a profile's `store: environment` credential. The same holds for
  a Kiro API-key login's own `KIRO_API_KEY`: Ferretry puts it in Kiro's child environment and nowhere else (no file, log, transcript
  or sentence of Ferretry's), but Kiro has no documented way to keep it from the tools it starts, so treat an agent on a Kiro login
  as holding that key. Kiro's own logs under the ferret's `xdg-runtime/kiro-log` and `xdg-state` are written by Kiro: Ferretry could not
  check them against a real key (no sign-in is made in tests), so whether Kiro writes an expanded value or the key there is unproven.

### The stored-login rule is a declared heuristic

A login's `env` (a `logins/<id>.yaml` file, a `login.add` or `login.env` change, the paste screen) is judged by ONE
rule, `plainPaste` in `packages/plugins/logins/contract/secret-shape.ts`. It is a **heuristic, not a proof**: a
person who means to hide a key from it can. It is built to stop an accident (a key pasted into a plain field) and a
casual agent edit. `config_read` withholds the text of ANY login file (or MCP server file: the kernel rule is for every
config def marked `credentialRecords`) that fails its check, whatever the reason, with its located issues kept: one that
does not parse as YAML, one with a key outside `env` or a mistyped one, one whose `env` is not a map of NAME: value
strings, and one with a refusal of this rule. The cost: a file whose only fault is a typo key (`labl: x`) is withheld
too. A def without the flag shows a failing file's text.

- **Under a credential-named variable** (a credential word anywhere, a last word `KEY` or `KEYS`, or one glued word
  such as `GATEWAYTOKEN`) a value must be exactly one allowed shape: a placeholder under 8 characters with no `$`; one
  or more `${secret:NAME}`; a scheme word (letters and `-`, at most 16, no digit: `Bearer`, `Api-Token`, `ApiKey`) and references; a header name, `:` or `=` and either of those; `$NAME` or
  `${NAME}`; a number or flag word; one `http`, `https`, `ws`, `wss`, `socks5` or `socks5h` address with no user key,
  password, fragment or bare query, only short query values, and no key-like run; or an absolute or `~/` path with no
  key-like run. A **key-like run** is 24 or more letters, digits and `_` with a digit in them and entropy of at least
  3.5 bits per character, read on the text split at every character other than a letter, a digit and `_`; in the
  path shape alone `+` and `=` also stay in a run, so a standard base64 key is one run.
- **Under any name** a token shape (a provider prefix, a JWT, a PEM private-key header), a credential-named header or
  JSON member (`x-api-key: …`, `"api_key":"…"`) with a literal value, and an address carrying a password, a user key or
  a credential-named query value are refused. In a variable that IS a header list (`…HEADERS`), a header with no
  credential name is refused when its value holds a token shape or a key-like run (`x-honeycomb-team=…`).
- **A value over 4096 characters is refused and not scanned**, and so is a variable NAME over 128 characters.
  Whatever else is wrong with a file, ONE failing check keeps `config_read` from showing the file's text (the kernel's
  `credentialRecords`): a refusal of this rule, an `env` (or `claude.env` / `codex.env`) that is not a map, a value
  under it that is not a string, a key outside `env`, a file that does not parse as YAML.

Named residual heuristic GAPs (declared, not scheduled):

- **GAP: a `$NAME` or `${NAME}` that is an all-upper-case base32 key** is read as a variable reference.
- **GAP: a key cut into 7-character comma chunks** in a header value (`x-api-key: abcdefg,hijklmn,…`).
- **GAP: a key shorter than 24 characters** in a path segment, host label or query value, and a key-like run with no
  digit, are not seen by the run test.
- **GAP: a header name with up to three words** may carry a key in a name word shorter than 17 characters.
- **GAP: a header whose name has no credential word** (`x-honeycomb-team=…`) is judged by its value only in a variable
  named `…HEADER` or `…HEADERS`; in any other variable it is not judged, so the Cloudflare AI Gateway's
  `ANTHROPIC_BASE_URL` keeps working.
- **GAP: a header name in the header shape** may carry key material in words of up to 16 characters: up to three words
  when the name has no credential word, and up to 64 characters in all when it has one (`x-auth-…-token`).
- **GAP: a variable whose name has no credential word** (`…_PASS`, `…_PWD`, `…_CRED`, a glued `…KEY`, `…_BEARER`) is
  judged only by token shape and by entropy, and a value with whitespace in it (`Bearer <key>`) passes.
- **GAP: an armored PGP private key** (`-----BEGIN PGP PRIVATE KEY BLOCK-----`) is not a token shape.
- **GAP: a key cut by `-`, `.`, `&` or `/`** into pieces that are each shorter than 24 characters (or, for a query
  value, shorter than 8), in an address or a path, is not seen; it extends the "shorter than 24" GAP above.
- **GAP: whitespace other than tab, CR and LF inside an address** (a vertical tab, a no-break space) splits it for the
  rule, so the part after it is not read as a password.
- **GAP: only a login's `env` is judged by this rule.** Fields the owner fills in on purpose, such as
  `codexProvider.baseUrl` and `queryParams`, are checked by the kernel's raw-secret scan only. A variable that slipped
  out of `env` is not such a field: any login file that fails its check is withheld whole (see above).
- **GAP (D11): `defaultsOf` is an unguarded `safeParse({})` on the reload path** (evaluate.ts, reached when a file that
  was in effect is deleted; also check-config.ts). A schema that throws on `{}` would still stop a reload. No current
  schema does.
- **GAP (D12): the withheld summary always says the file "holds a raw secret, which the owner must move into the secret
  store".** It says so too for a YAML-broken login or MCP file with no key in it, a blank `env:`, and an unquoted number
  such as `API_TIMEOUT_MS: 600000` (refused as v4's string-only value was). The issues list carries the real cause, but an
  agent may relay the wrong instruction to the owner.
- **GAP (D13): a login's `label`** (or any other free-text field) holding `Bearer <key>` checks as `ok` and is shown.
  An owner does not paste a key into a label by accident.
- **GAP (D14): a variable named `__proto__` under `env`** is dropped by the parser, so the rule never sees it and the
  file checks as `ok` with its text shown. The variable is also never exported. This is contrived.
- **GAP (D15): the scheme word may carry up to 16 letters** (no digit) of key material before a reference
  (`GATEWAY_TOKEN=XqvTmLpRzWkNcHbJ ${secret:K}` is accepted). It extends the header-name GAP: a scheme word up to 16
  letters.
- **GAP (D16): `credentialRecords` also withholds a failing MCP server file.** A broken or failing `mcp/<name>.yaml` is
  withheld whole by `config_read`, as a login file is; it is documented here and in `define.ts`.
- **Known refusals** (not GAPs, and they may surprise an owner): under a credential-named variable a query value of 8 or
  more characters (`?api-version=2024-10-21`) is refused; in a header list a long hex id (`x-trace: <64 hex>`) is
  refused; in any value a JSON member whose name ends in `tokens` with a value of 8 or more characters
  (`"budget_tokens":1024000`) is read as a credential.

**This is the last round of widening.** From here, a further finding is either a regression, a leak through
`config_read`, `config_validate`, `config_write`, a log or a response body, or a false refusal of a real owner setting, and is fixed; anything else (a new way to hide a key from a
heuristic) is recorded here as a named GAP and is not another round.

## Secret-shaped values in a file's text

A configuration file's text is read by every `fleet.use` caller and every ferret, so what a read shows and what a
write may add are one pair of rules in the kernel (`host/config/`), and the pair is
[config-files.md](config-files.md#what-a-read-shows)'s subject too. Plain words: the read hides what looks like a
credential, and a write may not ADD one.

**The read mask.** `GET /v1/config/file` and `config_read` cut each credential-shaped value in a launch flag, an MCP
argument or a nested value to `‹hidden›`, for every caller, the owner's paired device and the host admin included
(the owner at the machine edits the file itself). The cutter and the write rule are ONE implementation in
`@ferretry/std/credential-words` (with the `${secret:NAME}` grammar in `@ferretry/std/secret-reference`), imported by the
kernel's read mask and by Runtimes' views; there is no second copy to keep equal, and `HIDDEN_WORD_TEXT` is std's
`HIDDEN_VALUE_TEXT`. The std corpus test (`credential-words-corpus.test.ts`) holds the cutter to every name the write
rule's own tail test refuses, so a name only the write rule knows is in it. `std` also owns the cutter's two tests as an
injected pair (`CutterTests`, `shownWordWith`; `shownWord` is `shownWordWith(SHOWN_TESTS)`), and a catalog's publish rule
(`@ferretry/core-vault/contract`) is that same cutter with a pair of its own, never a second copy: it refuses everything
the write rule refuses and everything std's secret-name words and token shapes catch, plus the names KEY, PASS, PWD,
BEARER and BASIC with a value of 16 or more. The one thing the display hides that a catalog accepts: a plain value under a
name that only ends in key, token, secret or password (`--sort-key modified_time`); this is v4 parity, not a gap, and a
real token shape under such a name is refused by its shape.

**The mask and W read a name the same way.** One name test, in the kernel, decides whether a flag or a key is a
credential's for both: its name ENDS in `key`, `token`, `secret`, `password`, `passwd` (plural too) or
`credential(s)`, dashes ignored (`--key`, `--tokens`, `--apitoken`, `--ssh-key`, `-e SIGNING_KEY=v`); the mask also
keeps its older words (`AUTH`, `COOKIE`, a pair such as `API_KEY`). Runtimes imports the same test. A text that glues raw text to a `${secret:…}` pointer (`API_KEY=prefix${secret:X}`,
`--token prefix${secret:X}`, `API_KEY=${secret:X}?model=short`, `Authorization: Bearer v${secret:X}`) has the whole
value cut, from the start of the value to the end of the word with the pointer; one pointer alone stays shown. And a
net sits under the mask: when the text the mask leaves still holds a raw flag secret by W's rule, the file is
withheld (`unmaskable`) rather than shown.

**The write rule (W): new only.** A write that gives a raw secret to a flag (`--token v`, `API_KEY=v`,
`Authorization: Bearer v`, a URL password of 8 or more characters) that the file on disk does not already hold is
refused as `raw_secret`; the issue names the path to the value, never the value. "Already hold" is by a digest of the
flag's name and value, so the same value in the same file stays, a patch of another key is applied, and the same
value moved to another file, or a changed one, is refused. W runs at the four places a text becomes a file: a single
write, a held-file patch against the version in effect, the same patch against the held version, and `writeAll`'s
per-document plan (one refused document writes nothing of the set).

**Declared limits.**

- **`MIN_CUT_WORD` is 7.** A word shorter than 7 characters is never searched for a cut (`a://:p@h` is the shortest
  that holds a password); a value under a secret name is cut from 8 characters, and a URL's password at any length.
  The entropy gate decides, on write and read alike: a 16-character value of entropy under 3.5 (`abababab12121212`) is
  no credential to the write rule, so the mask and the net leave it shown, and 57 such lines of the 85,848-line review
  corpus are listed and pinned (`net-low-entropy-pin.test.ts`): 0 shown that W refuses on the masked text; 57 listed
  low-entropy values that W accepts bare.
- **Residuals in a broken file.** A file that does not parse cannot be rebuilt around its cuts: it is withheld
  (`unparsed`) when its raw text holds a word the cutter would cut, and shown as it is when none does. What neither
  check recognises is shown.
- **A JSON document inside a word is read key by key, and `-p<password>` is a password.** A word that starts with `{`
  or `[` (`--settings '{"env":{"API_KEY":"v"}}'`, also glued with `=` or inside one pair of quotes) has each string under a
  secret-named key cut, wherever it sits, the nearest key above it naming it; the read is lexical, so a document that does not
  parse is read as far as it goes, and it is also cut from the value of its first secret-named key (quoted with `"`, `'` or
  `\"`, or bare, and also with its `\uXXXX` escapes decoded) to its end. A one-letter flag whose letter means "password" (`-p`, mysql's) is read under that
  name when the value is stuck to it (`-pHunter2Hunter2` is `-p‹hidden›`; a value under 8 characters is no credential, as
  everywhere); a longer flag glued to its value (`-password=$X`) is that flag's, and a `=` or blank inside a stuck value
  (`-pabc=def12345`) is still shown: a counted gap.
- **Not cut:** the other cases named in the header of `packages/std/src/credential-words/words.ts`. (A value glued to a
  pointer is cut, see above.)
- **A flag's value in a file it was already in.** W is new-only, so a file that already holds such a value keeps
  working and is shown masked on every read; nothing removes it.
- **E3: a `--token-file` path is cut on read.** The read mask reads `--token-file` as a secret-named flag, so the path
  after it is shown as `‹hidden›` (checked: `--token-file` then `/home/me/.config/tool/token`), though W accepts a path
  there. A person sees `‹hidden›` where a path stood, and a text saved back with it is refused until the real text is
  typed at the machine. Runtimes' MCP `command` shows such a path (`srv --token-file ~/.config/tool/token`, `srv --key
/home/u/.ssh/id_ed25519`): a part the cutter cut that is no value, as W reads it: the word right after a flag word, a real
  multi-segment path (`~/…`, `./…`, `../…`, `/a/b…`, never a bare `/x` or `~x`) with no `$ { } # ? @ : =` in it and no
  segment the token test refuses alone, which the cutter shows whole when read alone. A URL is never one, and nothing
  after `KEY=` or `Header:` is.
- **W and the mask agree by construction.** The cutter and W are one implementation, and each consumer runs W on what
  its cutter shows and withholds what W still refuses: the kernel doors withhold the file (`unmaskable`), and
  Runtimes' views withhold the item in words (the Resolved view's server line or flag, a component's whole args or flags
  list, the runtime list's overridden flag; an edit that keeps a word of a withheld list is refused, "retype the whole
  list"). A credential value that holds a pointer and that W refuses whole is cut whole, value start to word end
  (`--key a,v,${secret:X}`, `--key ${secret:X},b=v`); the pointer in it is cut with the rest. The families F1-F7 (a
  look-alike of a pointer, a blank and a token shape, a pointer in a URL's user part, a value starting `.`, a pointer never
  closed, past W's 4096-character window, one item holding blanks) are held by the net, not by the cutter
  (`kernel-cutter-f1-f7-pin.test.ts`). **Every value Runtimes shows is netted**, place by place (one rule for a value of any shape beside its name,
  `hiddenValue` in `@ferretry/std/credential-words` (`valueSaid` in `command-line.ts` says it in a sentence), judging the PARSED value
  under the name the document holds it by, the last path segment, never the quoted display key; each surface names its reading of
  the key-like runs (`hide`, `show`, `settings`, `words`), decided in that one place):
  - **Arguments and launch flags**, in the detail, the Resolved view and the runtime list's overridden flags: each list is
    cut, then judged by W's flag rule AND its raw-secret rule (a token shape in a word withholds the list); a refused word
    withholds the whole list in words.
  - **An MCP server's `command`**, by ONE rule (`commandWithheld`) in the detail, the Resolved MCP line and the "command not found"
    warning: withheld whole when W refuses it (as one string or as the words it splits into, so `srv --token` beside the
    argument `v` is one pair) or when the word cutter, run on it as one string or word by word, cuts a VALUE
    (`curl -H "Authorization: Bearer v"`, `srv -H Cookie: session=v`). A part the cutter cuts that is a pointer (`$X`,
    `${X}`, `${secret:X}`), quoted or not, is no value: `env API_KEY="$API_KEY" npx -y @scope/pkg` is shown as written, and so is
    a path (above). A **`url`** (`writtenWithheld`) is withheld
    whole when W refuses it or the cutter would cut any part of it (a `?token=v` query is W-accepted but real); a Resolved url
    whose path W refuses (`/mcp --token v`, shown %-encoded) is withheld as the detail's is: the path is judged with its
    %-escapes read run by run, so a malformed one beside it (`https://h/%zz/mcp%20--token%20v`) does not keep the valid ones from being read.
  - **An environment or settings value shown under its name** (hidden when W refuses it, as when the name or shape says
    credential), including a list or a nested table (`{x: ['--token', v]}`, `{servers: [{token: v}]}`), in the detail and in the
    Resolved rows, and the Resolved model row.
  - **A conflict sentence** (`GET /v1/runtimes/profiles`, the preview, `GET /v1/runtimes`, `fy profile` and `fy runtime` "Overrides:"): a
    value W refuses, the winner or a beaten one, is replaced by "(a value that is not shown)" and the sentence stays readable.
  - **A fixed-layer overridden setting row** (`GET /v1/runtimes`): the same rule on its value.
  - **The text of an instructions or hooks file**: cut by its own line rule (`redactText`), pinned equal to v4 outside its
    tightened lines, and then netted line by line: a line W's text test still refuses after that cut (a long bare value
    under a plain key) is withheld, replaced by one plain sentence (`WITHHELD_LINE`) while every other line and the line
    count stay. v4 showed those lines; the S26 pin exempts exactly the lines it replaces. W's text rule judges a
    value under a credential key by the entropy of the whole value, so a long value that is mostly one repeated character is
    accepted at any length; the 4,096-character window only bounds each pattern's cost. Netted by W's VALUE rule too:
    instruction lines (an instruction Runtimes writes keeps its text in the component YAML, where a string with blanks is
    read as words; a flag at the end of one line pairs with the value starting the next non-blank line: blank and spaces-only
    lines between them do not break the pairing, as W reads the string), and hooks by the parsed document
    (the lines of each path W refuses are withheld; a refused list item withholds its whole list, because `--token` and its
    value are two lines; a text that does not parse as JSON is netted by the lines alone, and a document nested past 200
    levels is withheld whole, however deep the parser reads it: W's walkers are iterative).
  - **The "command not found" warning** names the command only when the detail shows it.

  The fields shown as written without a net are names and paths, not values: a component's `file` and `directory`, a skill's items,
  a model set's models and default (the Resolved model row and a conflict sentence are netted), a profile, runtime or login
  label, and the home-directory path a component points at (`checkPath`). W refuses one only when a credential is
  typed AS that name or path, which v4 showed the same way, and none of them can hold a flag secret, a URL's user or a
  token in a query by design. Measured over the 85,848-line review corpus (69,474 refused by W): 0 shown that W
  refuses on the masked text; 57 listed low-entropy values that W accepts bare (see `MIN_CUT_WORD` above). The
  price is over-redaction: the mask cuts every value under a name W reads as a credential, a path after `--token-file`
  (E3) and the whole value of a word that glues text to a pointer. A word of blanks that does not start with a flag
  (`srv --token v`) is no gap: the read splits it into words and cuts `v`.

- **The etag is keyed, not a digest oracle.** A file's etag goes to every `fleet.use` reader (`GET /v1/config/file`, the
  `kernel.config-changed` frame, `GET /v1/config/status`). It is an HMAC-SHA256 of the disk text under a key derived
  from the daemon's identity (an Ed25519 signature of a fixed purpose label, hashed: the same after every restart,
  held by no file of its own), so a reader cannot test a guess at a short hidden value offline, as a plain sha256 let
  them when the rest of the file was known. The stored accepted record's etag is recomputed on read, never trusted.
  What stays: two etags still show that a file changed, and a reader who holds the identity's private key (the host
  owner) can compute any etag, which gives them nothing the file does not.
- **The route descriptor sentence is exact.** The descriptor of `GET /v1/config/file` says a raw secret is refused on
  write and that a file written before the flag rule can still hold one under a flag name, shown masked on every read.

## Accounts and sign-ins: the store

**Accounts** hold one identity (label, plain username, password and 2FA keys); **sign-ins** describe how one
account signs in at one place, a website or a terminal tool. The model is in
[input requests](input-requests.md#accounts-and-sign-ins-data-model); this is the store.
The code is `packages/plugins/accounts/daemon/lib/accounts.ts`.

| File                                                    | Holds                                                                                                                                         | Written by                                                                                                                                          |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state/accounts/accounts.json`                          | the index, `format: 1`: accounts by handle, sign-ins by id. Nothing secret.                                                                   | every change (the commit point)                                                                                                                     |
| Accounts' sealed `login-secrets.json` document in Vault | secret fields, sealed under the vault's key, filed under account keys                                                                         | a change that seals a value                                                                                                                         |
| `state/accounts/sign-in-ways.json`                      | the way of each site, `format: 1`, `0600`: origins and kinds, two dates; one per exact start, 200 at most. No value, path, query or username. | the Vault's `keepWay` / `forgetWay` once a sign-in worked ([input requests › A sign-in is one request](input-requests.md#a-sign-in-is-one-request)) |

**The sweep keeps every seal an account points at: its password AND each 2FA key's seed.** The list it keeps is
built from one function in the protocol (`sealedNamesOf`); a sweep that walked only the password would delete
every saved 2FA seed at the next boot, and a test fails if it does.

### Routes

All under the `secrets` capability (`use` to read, `configure` to change); every change is a kept
`secrets.changed` record, by handle or sign-in id only. **Every write is the owner's**: a ferret is refused before
its body is read, exactly as for the vault (honest-client until a ferret has its own credential).

| Route                                                                            | Does                                                                                            |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `GET /v1/accounts`                                                               | owner only: accounts and sign-ins; recipes masked; damaged says so                              |
| `GET /v1/accounts/hint?site=`                                                    | one hint per sign-in for the site, and the providers it leads to                                |
| `GET /v1/accounts/look-alike`                                                    | owner only: groups of accounts with the same username AND password                              |
| `PUT /v1/accounts/:id`                                                           | create or change an account: label, username, password                                          |
| `POST /v1/accounts/:id/rename`, `DELETE /v1/accounts/:id`                        | rename (`[[ID]]` in recipes follows); delete (its sign-ins go with it)                          |
| `POST /v1/accounts/:id/sign-ins`                                                 | add a sign-in `{ place, method?, recipe?, autoApplyRecipe?, recipeHosts? }`                     |
| `PUT` / `DELETE /v1/accounts/sign-ins/:si`                                       | change or remove one sign-in                                                                    |
| `POST /v1/accounts/sign-ins/:si/recipe/proposals/:pid`                           | the owner approves or declines a ferret's recipe; `{decision, pin?}`                            |
| `POST /v1/accounts/:id/merge {from}`, `…/apart {from}`                           | "these look like one account": merge, or keep apart                                             |
| `POST /v1/accounts/:id/password/generate`                                        | owner only: make a password in the daemon as the current one (below)                            |
| `GET /v1/accounts/:id/history`                                                   | owner only: when old passwords were replaced, and the uses (below)                              |
| `POST /v1/accounts/:id/password/change`, `…/pending/promote`, `PUT …/change-url` | owner only: change a password on its site, settle a pending one, record the change page (below) |
| `PUT /v1/accounts/defaults`                                                      | owner only: the default account for a place (below)                                             |

2FA keys have routes of their own: see [2FA keys](#2fa-keys).

### The password generator and history

The generator runs **inside the daemon** (`daemon/lib/generator.ts`, pure, its only chance an injected `Rng`; the default
is `node:crypto` `randomInt`, which rejection-samples, and nothing takes a remainder of a random number). Three styles:
random (24 characters with a lower, an upper, a digit and a symbol each), words (four words from the EFF short wordlist #1,
CC BY 3.0 US, with a separator) and an 8 digit PIN (a saved value under 8 characters cannot be masked out of output, so none is made). A recipe step that saw the field's `maxlength` or a `passwordrules`
attribute passes them in (`maxlength`, `rules`; the sheet has a field for each); the Apple/WHATWG grammar is read (`required`, `allowed`, `minlength`,
`maxlength`, `max-consecutive`; the comma-separated classes of ONE `required` clause are ONE requirement that any of them
meets, as in Apple's grammar), a rule it cannot read is skipped, and rules that cannot all be met are refused (409
`invalid_change`) with a sentence that names no value. **The floor:** a generated value goes through the same minimum as
any saved password (8 characters, `LOGIN_PASSWORD_MIN_LENGTH`), so the redaction can always hide it; a site whose field
takes fewer than 8 is refused before anything is replaced, and the old password stays. Words falls back to random when the rules need a kind it cannot make.

**`POST /v1/accounts/:id/password/generate` seals the made value straight in as the account's current password.** The
answer is the style, the length, whether a site rule shaped it and whether an old password was kept: **never the value**
(the schema has no field for one). `fy account password generate <account> [--words|--pin] [--length N] [--separator S]
[--maxlength N] [--rules TEXT] [--yes]` asks first when a password exists. It is the owner's: a ferret is refused before the
body is read. **Its grant is `secrets.configure` with `promptsAsUse`** (`CONFIGURE_PROMPTS_AS_USE`; the rule is
`decideCapability` in `packages/core/gate/contract/capability-rule.ts`, the same one that lets a device start a ferret): the
grant, the daemon-wide one and the device's own, must hold, and a passkey is asked only where a plain `use` would be. A
paired owner device that is unlocked with per-act confirmation off is therefore not refused after the owner's own amber
"Replace the current password?"; with it on, the passkey is asked as for any use. Seeing one is a later piece.

**History.** Any replacement of a password (an edit, the generator, a saved-login "Update") moves the old seal into the
account's `history` (sealed, oldest first, **at most 10**); the 11th drops the oldest, whose seal is no longer named by the
index, so the next sweep deletes it (`sealedNamesOf` lists history seals, so a sweep keeps the kept ones and a test fails
if a kept one is swept). A history value is masked under a **generic** name (`login:history:<12 hex of a digest>`), never the
account handle or its position, so the marker an agent reads names neither. The same value typed again, a first password and a removed password add nothing. The owner's list
says `history: { kept, lastChangedAt }`; `GET /v1/accounts/:id/history` says when each old password was replaced.
An account written before history reads as having none; no upgrade step. **A merge keeps the source's history and uses**: the
newest 10 old passwords of both are kept (the source's resealed under the destination's key, the rest swept), the uses are
interleaved by time and the newest 200 kept; a daemon that cannot move sealed values refuses the merge with a sentence.

**Uses.** The last **200** times the machine typed the account's password: who (`you` for the owner's tap or the machine's
admin token, otherwise the ferret session), where (a host, or `tool@host`) and when. **Names and times only**, no value and
no page text. They are written where a password typing is already recorded (the Vault's login observer sets `by` once per
typing; `AccountDirectory.observeSignIn` appends it), do not change `updatedAt`, and are owner-only like the rest. A password the owner picks by hand at a place with no
matching sign-in is still one use, by account and observed destination (`usedPassword`); no sign-in fact (steering, echo
looks) is kept for it.

### Change a password (one yes, proven by a sign-in)

Design: [Accounts, "Generator and change password"](https://ferretry-secrets.pages.dev/accounts/) and [What you still approve](https://ferretry-secrets.pages.dev/grant/) ("Change a password — One yes"; W4-1b). The owner, or a ferret asking, says "change the GitHub work password"; the owner taps **one yes**; the machine opens the site's change page in its own window, types the old and a freshly made new password, and **keeps the old one current until a fresh sign-in with the new one works**.

| Route / verb                                                                                            | What                                                                                                                            |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `change_password { account, site? }` (ferret tool)                                                      | raises the owner's ONE request and answers `waiting(request)`; later `changed` or `stopped`. It can do nothing else (below).    |
| `GET /v1/password-changes`, `POST /v1/password-changes/:id/answer {choice: yes\|no}`                    | the Requests modal's requests and the owner's one yes (the `approve-sign-in-grant` act: a passkey from a remote device)         |
| `POST /v1/accounts/:id/password/change {ferret, host?}`, `fy account password change <id> --ferret <n>` | the owner's own ask: the passkeyed call IS the yes, so no second request. `ferret` is the browser session the window belongs to |
| `POST /v1/accounts/:id/password/pending/promote\|discard`, `fy account password promote\|discard <id>`  | the owner's call on a typed-but-unproven new password (a change that did not finish)                                            |
| `PUT /v1/accounts/:id/change-url {changeUrl}`, `fy account password change-url <id> <url\|->`           | where the site changes a password, for a site with no well-known address                                                        |

- **A ferret can only ask.** `change_password` is a ferret-only tool that raises one request naming the account, the site and who asked.
  Nothing is typed, generated or sealed until the OWNER answers yes: never a standing rule, never "Use automatically", never a
  passkey-free path. A ferret refused `owner_only` on every other route. An account set to Never for ferrets, an archived one and one
  with no password are refused before anything is raised. Ten asks an hour per ferret.
- **Which page.** `https://<host>/.well-known/change-password` first: the machine's OWN window opens it (a browser follows the site's redirect to the real page), so the daemon fetches
  no site itself and `kernel.fetch` is never asked to reach an arbitrary host. If that page shows no change form the machine can read,
  it tries the account's recorded `changeUrl` in a second window (nothing was typed in the first); with none recorded the run **stops and says to record one**. Whatever it is must be an `https` page of the account's own site
  (`plan.ts boundTo`); an origin fence blocks off-origin navigation, redirects and submission before they reach another host. An off-origin or unreadable page stops the attempt; it never triggers the fallback.
- **The new password** is made inside the daemon by the W4-1a generator, shaped by the site's own box (`maxlength`, `minlength`, the classes the page
  allows; rules that cannot be read refuse, never fall back to defaults), sealed as `pendingPassword` on the account (`seal`, `startedAt`, `host`;
  its seal is named by `sealedNamesOf`, claimed by `accountIndexProblems` and masked as `login:pending:<digest>`), and typed once. **The account's
  current password and every sign-in are untouched.** The seal and its running hold are created in one store turn, so an owner promotion or discard cannot settle it before verification. The hold is released when the run stops; the owner may then settle the pending password.
- **Reading the page.** Browsers reads a change form by the stated _purpose_ of its boxes only (`autocomplete=current-password` / `new-password`,
  `challenges/change-reader.ts`): one or two new-password boxes and at most one current; a box with no stated purpose, a third password box or a
  page that asks for a person's step is `unknown` and the machine stops before typing. It writes only through the page input target (the Browsers
  switch, the person-took-it-over check and the field re-check all run there) and takes the profile's one-login-at-a-time turn.
- **Account proof.** The change window must first submit the current password and prove the approved account in that same fresh context. The site's active account/session area must explicitly say **Signed in as** the saved username and contain its own sign-out control. A username elsewhere on the page, an editable statement, multiple account areas or a direct change form without this sign-in are ambiguous and stop before a new password is made. **Sites without a clear Signed in as area cannot be changed automatically:** change the password on the site yourself, then update the account.
- **Action binding.** Machine password writes and submissions repeat the account, pinned document and focused-node checks in the same synchronous isolated-world call as `execCommand('insertText')` or `requestSubmit()`. A field outside the account document, without an owning form, or without supported text insertion is refused; there is no native-input fallback. Failures after typing leave the result uncertain.
  The submit follows the browser's own Enter rule: the form's first submit button (a submit button, or an image input, found from the field's own root) is passed to `requestSubmit`. No such button is refused **before any text is typed**, because Enter would do nothing there and a forced submission is a native GET. A button that is disabled (its own or a fieldset's) is judged **only in the submit call**, after the typing, because a page may enable Save once the boxes are filled: still disabled then, nothing is sent and the answer is uncertain. Everything the call reads off the form (its method, its attributes, its document, `requestSubmit`) comes from the browser's own prototypes captured once in that call, because a control named `method`, `hasAttribute` and so on hides the form's own property. A GET the page states (form `method=get`, or the button's `formmethod=get`) is refused before typing for the same reason. A form with **no method attribute at all** is a page form whose script should handle the submit, so it still submits, but inside that same call: a one-shot `submit` listener on the window (bubble phase, so after the page's own handlers) stops a submission nobody handled and answers uncertain with nothing sent, and for the call the form is a POST, so a page that stops the event without handling it cannot put a value in the URL. The method is restored right after.
- **GAP: the page can still change inside or immediately after that one step**, including in its own input and submit handlers, which run after our check. A session changed on the server or in another tab while this page still shows the old account cannot be seen from the page.
- **Proof.** A second, fresh (incognito) window opens the site and signs in with the username and the exact PENDING password; only a page that then shows
  the approved account's explicit active-session identity, with nothing left to sign in to, is `verified`, and only then does the pending seal BECOME the current one (the old one goes to history, never
  deleted by this). A code, a passkey, an unreadable screen or a page that still asks for the password **stops it**, and the password is never typed twice.
- **When it does not finish** (a stop, an unclear page, a crash): current = old, the pending one is kept and shown on the account as "A change did
  not finish — check the site", the owner gets the stop request with the machine's masked picture (the W1-17 request), and the ferret is told once.
  The owner can **make the pending password current** (after checking the site takes it) or **forget it**. The asking ferret receives the finished outcome once on its next call; subsequent new attempts are refused while that pending password is unresolved.
- **Use, never read.** No old, new or pending value is in a request, an answer, a tool result, an audit line (`secrets.changed`: account, host and
  `changed|stopped|declined` only), a ferret's message or the PWA. Browsers receives values as closures that exist for the one write.
- **GAP: the verifying sign-in opens the site's root** (`https://<host>/`); a site whose sign-in is not reachable from there stops with "no sign-in
  the machine can read" and leaves the password pending. **GAP: a change's stop request is informational** — the window has closed, so there is no
  "I'll finish it" hand-over; the owner finishes on the site and promotes the pending password. **GAP: an owner-started change needs a ferret session**
  (`--ferret`) because the machine's window is a ferret's browser session; the app has no "Change password" button for that reason. **GAP: not
  exercised against a live site in this PR**; the owner test below is the first real run. A merge is refused while either account has an unresolved pending password.

**The default account per place** is `config/account-defaults.yaml`, not a part of the account store: its lines hold
**handles only**, never a value, and every change to it is held for the owner when anyone else makes it, a ferret's removal included; the OWNER's own write
that only REMOVES lines needs no passkey (an edit made on the disk is held even then: Ferretry can't tell who edited the file, so it waits for you; owner decision !A243; [Default accounts](config-files.md#default-accounts)). `PUT /v1/accounts/defaults { scope, within?, key, account }`
is the owner's own write of one line (`account: null` clears it): a ferret is refused before its body is read, a
paired device needs the passkey step-up for loosening a configuration file, and the line is in effect at once (it is refused with `409 no_sign_in_here` for an account with no sign-in on that key). The input and `account_hint` read the file ([which account is first](input-requests.md#which-account-is-first-and-why)). The
account acts keep the lines true in the same act: a rename moves them, a delete drops them, a merge points them at the
account that kept the sign-ins, and a handle that is created (or renamed to) never inherits a line left for an old
account of the same name. If that rewrite fails the account act stands and the leftover line, which names no account,
is ignored with a warning on `GET /v1/config/status`.

**Honest limit of the project default.** The project that picks a default is the board's stamp on the session. An
Unfiled ferret can influence that stamp (a `.git` written in its own folder lets `fy task new` adopt a registered
project), so "Default for <project>" is only as trustworthy as the board stamp. It can only reorder sign-ins the daemon
matched, and the owner's tap is still the permission. Closing the adoption path is a follow-up. _RF-2: this route becomes `caller: 'person'`._

**"These look like one account" is offered, never automatic, and never stored.** It is computed on demand inside
the vault: same username (trimmed, case-folded) and same password, compared in constant time. The answer is
**handles only**, and no group ever holds a pair the owner kept apart: a set of look-alikes with such a pair inside is answered two by two, so "merge this group" can never fold that pair together through a third account. Writing it into the index would let anyone who can read
that file learn which accounts share a password. **Merge** moves the other account's sign-ins to the one kept,
takes its password and seeds only when the kept one has none (resealed under the kept account's key, inside the
vault), and is refused, with nothing changed, when both keep a different password or a different seed (the one not kept would be swept and lost), when both sign in at one place, or
when a via link would point an account at itself; via links and `[[FROM]]` in recipes follow to the kept account.

A fact the daemon sees is filed on the sign-in it was typed at (`AccountDirectory.observeSignIn`, the input
service's only writer), and only at one of that sign-in's own places; anything else is not kept.

**Advertised.** The input is sign-in aware on the daemon's side ([one tap](input-requests.md#the-next-time-one-tap)):
its offers name the sign-in, and a deliver's `signIn` must be one of the account's. The daemon reports
`accounts.signins.1` and `accounts.2fa-keys.1` now that the app draws the [Accounts screen](#the-accounts-screen); an
older daemon, which reports neither, keeps today's saved-logins surface.

### A copy saved onto an account

A ferret's [secure copy](secure-copy.md#onto-an-account) can be kept on an account: as a sealed extra field on an
account its project uses, or as a new API key account whose place is the host the copy was read on. **The owner's Save
is the only way in**: the save is raised as an Accounts ask (`accounts.copy-save:<id>`, the id alone), answered on the
owner-only routes `GET /v1/copy-saves`, `POST /v1/copy-saves/:saveId/save` and `/decline`, and a ferret's credential
is refused each. Accounts writes the value itself, through the same seal path as any extra field, inside one turn of its
directory: it opens the copy only there, bound to the capture the owner saw, and writes nothing when the account changed
since or the copy is gone. No answer, ask, audit line or list carries the value, a prefix or a digest. A passkey is not
asked; an account set to **Use automatically** is refused at the ferret's call instead, because saving onto it would
widen what a ferret can do without asking.

### 2FA keys

An account keeps a list of **2FA keys** (at most 8): an authenticator app (`totp`), a phone number that gets SMS
codes (`sms`, its last digits only), an inbox that gets email codes (`email`), a push app (`push`) or a security key.
Only a `totp` key can hold a value — its **seed** — and then Ferretry makes that account's codes ("automatic codes").
At most 4 seeds per account (a backup app, a re-enrolled authenticator). Every other kind is a label and a few plain
facts, so an input can say where a code went. The seed rests in `login-secrets.json` like the password; the index
names its seal, never the value. The code is `packages/daemon/src/lib/secrets/two-factor-seeds.ts`.

**A seed is saved only with a passkey, every time, from every caller — the machine itself included.** A saved seed
means the password and the code then come from this one machine, and every ferret holds the admin token. So the
save is two steps, and the passkey binds to the one save:

1. **Stage.** The owner pastes the key (base32, or an `otpauth://totp/…` link) with the warning ticked. The daemon
   parses it again, checks it is for this account, seals it into **memory only** for two minutes, and masks it at
   once. The answer says what it read (issuer, account name, digits, period, algorithm), never the seed.
2. **Passkey.** The step-up options name the stage (`act: add-2fa-key`, `subject: st_…`). The challenge — and so the
   proof — is bound to `sha256("ferretry.add-2fa-key.v1\0" + account key + "\0" + stage)`.
3. **Commit.** Only a fresh proof for `add-2fa-key` bound to exactly that stage saves it, once, within two minutes.
   The seed is sealed under a fresh `…_TOTP_…` name and the index names it: one all-or-nothing change.

What does **not** stand in for that proof: the admin token on loopback (it is not a paired device, so it holds no
proof at all), an unlock, a step-up window, `stepUpOnActions` off, a proof for any other act, or a proof for another
stage. And the other way round: a proof for a seed opens no step-up window and is not the fresh proof that minting a
pairing code, widening a device or any other act takes. Both directions are tested.

- **No passkey on any device: refused** — "add a passkey in Settings › Security first" (`409 passkey_required`).
  Seeds saved before this release keep working; they are not asked again.
- **A key that says it is for another account** (its issuer or account name does not fit) is refused
  (`409 factor_mismatch`) unless the owner ticked "save it here anyway". The warning is advice: the passkey is the act.
- **Set up from a code input** (`request`): it saves only to the account the daemon matched for that input
  (`409 not_this_cards_account`), so a ferret cannot steer which account an input's key lands on. Staged from a paired
  device, the save then types the new key's first code into that input ("use it now", `typed` on the answer, `submit`
  on the stage), under every check a "Use code from Ferretry" tap gets
  ([input requests](input-requests.md#codes-ferretry-makes)); staged from the machine, it types nothing.
- **At most 4 seeds wait at once on the whole daemon, 2 per caller, and callers that are not a paired device share
  only 3** (`429`), so nobody fills its memory by staging and a ferret holding junk stages never keeps the owner's
  app from staging. **Only the caller that staged a seed, or a paired device, may read, drop or commit it** (another
  caller is told it is not waiting): the stage id is on the agenda item, so knowing it proves nothing.
  Every stage route is `caller: 'person'`, so a ferret on its own session credential (or naming its session) is
  refused all of them before the body is read, and a session credential is keyed as its own caller even so.
  **What is still honest-client:** a ferret that reads the admin token and sends no session at all counts as the
  SAME caller as your own shell's `fy` (`admin-cli`), so it can use up or drop the stages `fy` made — never save a
  seed (that still takes your passkey). A paired device always keeps its own slot, so the app can always stage.
- **The old seed path is refused in the store itself** (`applySeed`), not only at its route: no caller, now or later,
  writes a seed except through the passkey-bound save.
- **Write-only seeds.** No route, command, log, agenda item or push answers a seed. The owner’s separately guarded `totp-code-now` reveal answers one current code after its own passkey and masks that code from other reads for two minutes. After the save
  the owner sees "Automatic codes: on".
- **Removing a key never asks for a passkey**: it only narrows what this machine can do. Its seed is swept with it.

**From the command line**, `fy account factor add <ACCOUNT> --totp` shows the warning, takes the key at a hidden
prompt (a base32 key or an `otpauth://totp` link), stages it and puts an item in the app's Inbox — "Save automatic codes to
your account on github.com? Asked by fy on studio-box at 14:02 UTC" — then waits. The item's words name the place only
(agenda text is every ferret's to read); the app's item names the account and what the key says it is for, read from
the stage on a route that reads the accounts. Allow it in the app with your passkey and it
prints "Saved"; Deny, or two minutes, and nothing is saved. It first asks the daemon whether it reports
`accounts.2fa-keys.1`, and on one that does not (v4.190 to v4.196 list accounts but have no 2FA key routes) says
"this machine's daemon is too old for 2FA keys: update it (fy update), then run this again" before anything is
typed. Every Inbox item belongs to a session. Run from the owner's own terminal, where no session is current, the daemon puts
the item under the most recently active live session, so the item still reaches the owner's Inbox and `--session <id>`
is not needed (it still works, and names the session when you want a particular one). Where no session is running at
all the daemon answers `409 no_session` and says so. A ferret's pane is refused as before. When
the app's address is known (`FY_APP_URL`, or the hosted default) it prints the item's link,
`<app>/#agenda/<id>?session=<sid>&machine=<this daemon's id>`. The CLI has no way to save a seed itself.

The rest of `fy account` is in [input requests](input-requests.md#managing-them): accounts, sign-ins (`site`), recipes,
defaults, and 2FA keys that hold no value (`factor add --authenticator|--sms|--email|--push|--security-key`). Each write
is a person route; a ferret's call is refused by the daemon and `fy` reports that rather than retrying. **The old path is closed:**
`PUT /v1/secrets/logins/:id` with a `totp` seed — today's app form and `fy account edit --totp` — answers
`403 add_2fa_key_needs_passkey` with where to go instead; `totp: null` (remove the seed) still works there.

The item is answered by its Allow (the passkey ceremony, then the commit) or Deny (drop the stage). An agenda answer
saves nothing, so an app from before these items shows the daemon's words and cannot save.

**The app draws this item itself** (`TwoFactorSeedHost`, in the Inbox and the agenda panel, wherever an item carries the
daemon's `twoFactorSeed` reference; a ferret's words that merely copy the title draw nothing). The reference names the
stage alone: an account's handle is often its label and username, and every ferret and any device reads the agenda, so
the app reads the stage, and the account it is for, by the stage id (`GET /v1/accounts/seed-stages/:stage`). An older
daemon's reference also names the account, and the app then reads the stage there. Every sentence is the
daemon's (subject, why, context); the app adds the one-factor warning with its tick, an amber box and a second tick when
the stage was staged with "save it here anyway" (the daemon marks that with `TWO_FACTOR_SEED_CARD_MISMATCH_LINE`, one
shared constant), **Allow** and **Deny**. Allow is the same shared flow as the "Set up automatic codes" panel: the
`add-2fa-key` passkey bound to THAT stage (`useAddKeyStepUp`), then the commit with no body. A dismissed passkey leaves
the stage waiting (it expires in two minutes), so the owner can try again or Deny; Deny drops the stage with no passkey. The
item reads only where the stage stands (`GET /v1/accounts/seed-stages/:stage`) and the account's name; it never holds
the key.

| Route (owner only, `secrets`/`configure`)                  | Does                                                                                | Passkey                    |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------- |
| `POST /v1/accounts/:id/factors`                            | add a key with no value (`sms`, `email`, `push`, `security-key`, a `totp` you hold) | no                         |
| `PATCH` / `DELETE /v1/accounts/:id/factors/:tf`            | relabel; remove (its seed swept)                                                    | never                      |
| `POST /v1/accounts/:id/factors/seed`                       | stage a seed (memory, two minutes); answers what was read                           | no (it saves nothing)      |
| `GET /v1/accounts/seed-stages/:stage`                      | where a stage stands, and its account, by the stage id alone (the item's read)      | no                         |
| `GET` / `DELETE /v1/accounts/:id/factors/seed/:stage`      | where a stage stands; drop it                                                       | no                         |
| `POST /v1/accounts/:id/factors/seed/:stage/commit`         | save it                                                                             | **yes, bound to `:stage`** |
| `POST /v1/accounts/:id/factors/seed/:stage/confirm-in-app` | put it on the agenda `{ session }` so the owner confirms it                         | no (it saves nothing)      |

Each is a kept `secrets.changed` record by account and key id (`factor-added`, `factor-relabelled`,
`factor-removed`, `factor-seed-staged`, …); a seed's save records `proof: passkey`. None records a value.

### Accounts store: password health

The owner's `GET /v1/accounts/health` returns only account ids, a strength bucket and flags. It is a
person-only, no-store read with the same capability and audit policy as look-alikes. Ferrets cannot read
health or receive it in account hints. The holder closure in
`packages/plugins/accounts/daemon/lib/health.ts` opens the passwords once, in one pass over one sealed snapshot, to compute
each bucket and to group equal values inside the holder; only groups of account ids leave it. No password, prefix, length or password hash leaves the holder
or is persisted for this feature. No network request is made.

- **Reused:** the same password is held by another account, even with a different username. Each flagged
  account names the other accounts. This is independent of the owner's look-alike “keep apart” decision.
- **Weak / fair / good:** a deliberately small heuristic, not an entropy estimate. A case-folded match in the
  bundled top-1,000 list or fewer than 10 characters is weak. At least 16 characters with three of lowercase,
  uppercase, digits and other characters is good; the rest is fair. These buckets do not prove safety.
- **Old:** the account record's `updatedAt` is more than 365 days ago. The store has no separate password-change
  date yet; editing other account metadata also resets this date. Age alone does not mean a password is compromised.
- **2FA available:** every account is checked, even one whose password is kept elsewhere: a sign-in host matches a bundled TOTP site (or its subdomain), and the account has no 2FA key.
  It offers setup advice; it cannot establish whether 2FA is already enabled at the site. The small snapshot is
  incomplete, so absence of this flag says nothing about support.

Accounts with no saved password get strength `unchecked` (no reuse or age flag) but still get the 2FA check. The Accounts list loads first and health arrives after it, never blocking it. It has a **Health** filter and badges; account details name reused accounts and explain the
flags. A failed health read is visible as unavailable, never treated as a clean bill of health.

Health is computed lazily. Process-local buckets are cached by immutable seal name; the sealed document's
identity invalidates caches if any writer changes it. Reuse groups are recomputed when the seals change.
Age and 2FA metadata are evaluated on each read. Reads share the store's mutation lock, and processing yields
every 200 operations, so a large store does not monopolize the event loop.

**Breach checks are off and are not implemented here.** There is no external breach lookup or opt-in switch
in this piece. Health does not check compromised accounts, leaked credentials, live site settings or passwords
in other stores.

Bundled data (snapshot 2026-12-21): [SecLists](https://github.com/danielmiessler/SecLists), the first 1,000 entries
of `Passwords/Common-Credentials/10k-most-common.txt` (MIT, Daniel Miessler), and selected TOTP entries from
[2fa.directory](https://github.com/2factorauth/twofactorauth) (MIT, 2factorauth and Contributors).
Exact upstream revisions, extraction rules and full licence notices are in
`packages/plugins/accounts/daemon/lib/health-data/`.

### Import from another password manager (W4-2)

Design: [ferretry-secrets.pages.dev/accounts](https://ferretry-secrets.pages.dev/accounts/) "Import and export". The file is read
on this machine, the owner picks which logins to keep, and a passkey saves them. Code: `packages/plugins/accounts/daemon/lib/import/`
(one reader per format, one staging service) and `daemon/routes/imports.ts`.

**Formats read (CSV only).** The format is told from the header row; an unknown header is refused in words naming them.

| Format          | Header it is told by                                            | Code seed column |
| --------------- | --------------------------------------------------------------- | ---------------- |
| 1Password       | `Title`, `Url` or `Website`, `Username`, `Password`, `Favorite` | `OTPAuth`        |
| Bitwarden       | `login_uri`, `login_username`, `login_password`                 | `login_totp`     |
| Chrome          | `name`, `url`, `username`, `password`                           | none             |
| Apple Passwords | `Title`, `URL`, `Username`, `Password`, `OTPAuth`               | `OTPAuth`        |
| KeePassXC       | `Group`, `Title`, `Username`, `Password`                        | `TOTP`           |

1Password's CSV holds **logins only**, and the screen says so; Bitwarden's non-login items (notes, payment card entries, identities) are left
out. **Not yet:** 1PUX and Bitwarden JSON, a passkey, a custom field, an attachment, a folder or a tag (each is dropped, not
guessed at). KeePass 1.x CSV is not supported; export through KeePassXC instead. Broken quoting, duplicate or empty
headers and rows with the wrong column count are refused before any mapping. Unusable code seeds, sites, passwords,
missing, overlong or hidden-character names (a joined emoji), overlong or hidden-character usernames and notes over 4,000
characters are flagged in the preview and cannot be selected. A username is kept exactly as supplied (only the edge spaces
the store trims go) and is never collapsed or changed; one the store cannot keep is flagged, not rewritten. A file is
refused, holding nothing, if its preview could not be sent, so one bad import never hides the others. When two existing
accounts share a site and username, the one with the lowest immutable key is the match, in the preview and the commit alike.
A private note is never silently cut. The browser checks the file size before reading; the CLI reads at most
2 MiB plus one byte, refusing an oversized export with the same sentence as the daemon.

**What is kept.** Title → name; the url's host (never a path) → the one site the login signs in at (an exact-host match, the
default width); username; password (sealed); notes → a private note (sealed: imports are private by default). Every imported
account is a **Login**, and its switch is **Ask first**: nothing is written to `accounts.yaml`, so no import can ever make an
account "Use automatically". A code seed is kept **only** when the owner ticks "also import code seeds".

**The route set** (all the owner's; a ferret is refused before the body is read):

| Route                                  | What it does                                                                                         | Passkey                    |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------- |
| `POST /v1/accounts/imports`            | `{ text }` (at most 2 MiB and 2,000 rows) → a staged import and its preview                          | no                         |
| `GET /v1/accounts/imports`             | the previews of what waits                                                                           | no                         |
| `DELETE /v1/accounts/imports/:id`      | cancel: the file is zeroed and dropped                                                               | no                         |
| `POST /v1/accounts/imports/:id/commit` | `{ items: [{ row, replacePassword?, duplicateKey? }], seeds }` saves the picked rows, all or nothing | **yes, `import-accounts`** |

**The staged file** lives in daemon memory only (a `Buffer`, never written to disk), for 10 minutes, at most 4 at once. It is
zeroed on commit, cancel and a scheduled timeout even while imports are idle. Accounts › Import logins lists waiting
imports, including files staged by `fy account import` on the host: a paired phone can open or cancel the preview without
uploading the file again. The preview carries names, hosts, usernames and flags (has password, has note, has seed,
already saved as, cannot be saved) and **never a password, a note's text or a seed**; no answer, log or audit record quotes a
row. (The request body that carried the text is a JavaScript string the runtime frees on its own schedule: the zeroing is of
the held bytes, which is a declared limit, not a wipe of every copy the process ever made.)

**The passkey** is `import-accounts`, asked of EVERY caller (the machine's own admin token holds no passkey, so `fy account
import` shows the preview and says to finish in the app). Its subject is `imp_` and the whole SHA-256 of the import's
id and the exact selection: which rows, which duplicates replace a password, and which rows' seeds go. The daemon derives it
from the staged import and names it in the `403 grant_step_up_required`, so a proof for one selection saves that selection
only; rows whose seeds would actually be saved change the subject when seeds are turned on. The daemon's bound summary
appears inside the passkey prompt and reads "Save N logins, includes M code seeds". Password-only replacements and repeated
rows that are skipped save no code seeds and are excluded from that seed count. Access reads each act's subject through
Gate's shared schema for that named act.

**Duplicates.** The same host and username (case aside) as an existing account is skipped by default; the owner may tick
"replace its password" for that one login, and only the password is changed (the old one is not kept in history until the
password history lands). A duplicate that is ticked without that is skipped and counted, never written. The preview and
selection carry its immutable `duplicateKey`, included in the passkey subject. The transaction rechecks that identity
before claiming a proof or writing anything. A stale preview is refused; the panel refreshes the matches and resets the
selection so the owner reviews again before a fresh passkey.

**All or nothing.** The commit is one directory turn: the checks, every sealed value and the index are one change, so a failure
anywhere (a full store, a value that will not seal) writes nothing and leaves the import waiting for another try. More than 256
accounts is refused by the store's own cap, in its words.

**Audit.** The commit records a `secrets.changed` entry with the import id, created and replaced account ids, saved seed
and skipped duplicate counts. Its answer names those ids and counts too, never a value.

## Standing sign-in rules

> **Since W1-12 a page rule is made only by the account switch** ([input requests › The account switch](input-requests.md#the-account-switch)):
> "Use automatically" is one rule per account, built by the daemon, approved with one passkey, with no fixed end and a pause after 60 days
> unused. Everything below about pins, suspension, history, the script taint and the rate still holds, unchanged.
> **Since W1-12b nobody can make, list, narrow or revoke any OTHER page rule**: no route takes a page draft (`POST /v1/sign-in-rules/stages`
> answers `409 use_the_switch` for a website sign-in), `narrow` and `rm` find a page rule "not there", the sheet, the rule tab, the post-tap
> offer, the ferrets' rule suggestions and `account_propose`'s `preapprove` are gone, and a hand-made page rule a file still holds is
> **retired at boot** (never loaded, removed from the file, audited `sign-in-rule-revoked` with `handMade`, and named once in the daemon log: "a standing rule for
> <account> was removed; turn on Use automatically to keep signing in"). **Terminal rules (sudo, su, doas, 7 days at most) are not the
> switch's and are exactly as they were.** The 30/90-day page numbers below describe the engine's old cap, not anything a person can choose.

A standing rule is **one owner-signed permission for Ferretry to fill one sign-in, for any ferret** (unless the
owner narrowed its scope to one board project or one session): **a page sign-in for up to 90 days, or sudo, su or doas
in a terminal for up to 7** ([below](#terminal-rules-sudo-su-or-doas)). Rules are owner state on disk,
`<state>/accounts/sign-in-rules.json` (directory 0700, file 0600, written atomically).

> This stops a ferret putting the password anywhere else, or granting itself a rule, through Ferretry. It can't stop
> a ferret that reads Ferretry's own files, and any ferret may use this sign-in while the rule lasts.

**The app draws rules, and the daemon reports `sign-in-rules.1`.** The service, the file, the routes, suspension,
history and the fills through the shared matcher ([input requests › Standing rule fills](input-requests.md#standing-rule-fills-a-sign-in-the-owner-approved-for-any-ferret))
are matched by the screens in the app, **for sudo, su and doas only**: the sheet (Accounts › a sudo sign-in › Standing rule, and "Don’t ask again…"
on an input the owner just filled by hand with sudo), the rule item (narrow, revoke, resume, approve again), and Settings › Secure copy › Standing
sign-in rules, where a rule staged on the machine with `fy rules add` waits for this device's passkey. A website account's rule is its switch and
is never drawn there. Every warning (root, one factor, the automatic recipe) is drawn from the
rule's structured flags, never from its words. Each is one protocol constant, said the same in the app and `fy rules`:

- One factor (`SIGN_IN_RULE_TOTP_WARNING`, the same sentence as `AUTOMATED_CODE_WARNING`): "Ferretry
  types the password and the 2FA code, so a ferret it fills for has both factors." Its tick needs
  `AUTOMATED_CODE_ACK_WORDS`: "I understand this makes the sign-in one factor, with no one to approve a code."
- The automatic recipe (`SIGN_IN_RULE_AUTO_RECIPE_WARNING`, amber): "This sign-in applies its recipe by itself, so the
  form it fills is one a ferret may have written."
- "You'll still be asked" (`stillAskedFor('rule')`, one list with the plan item's): push approvals, security keys and
  passkeys, captchas, a sign-in whose form changed since you approved it, ssh, scp, npm or docker login, gh and any
  program but `sudo`, `su` and `doas`, and SMS and email codes or a code you did not tick. Every rule item has ONE shape: a plain `does` line, label/value `rows`
  (the protocol's `SignInRuleRowLabelSchema`: Machine or Site, Account, Types, Who, Until, Uses, and Code key on a rule
  that types the code), a Note line under the rows where one applies (the history, or the rule it replaces), ONE red
  block, and "How it's
  checked" for the proof, all built by the protocol's `signInRuleWords`. Editing a sign-in's method or recipe says how many rules that
  suspends, and revoking a device says how many its passkey approved. Names come only from secrets-gated routes: a
  device that may not use secrets sees one sentence and the app stops asking.

### Only the owner, a fresh passkey every time, bound to the bytes

Creating, resuming, renewing or widening a rule is a **stage** and a **commit**.

- **Stage** (`POST /v1/sign-in-rules/stages`). The owner ticks the username and password, and optionally the 2FA code.
  The code needs the red one-factor acknowledgement. The daemon then builds the rule's body itself:
  - It finds the sign-in and checks that it can have a rule. Its `surface` is the sign-in's own (a site is `page`,
    sudo, su or doas is `terminal`), never the caller's word.
  - It snapshots every pin (below).
  - It fixes `createdAt` and `expiresAt`: a page rule 30 days by default, 1 hour to 90 days; a terminal rule 1 day by
    default, 1 hour to 7 days.
  - It draws a 32-byte nonce.

  The stage waits two minutes, one per sign-in. Nothing is approved yet.

- **Passkey.** The `approve-sign-in-rule` challenge is _derived_ from the body:
  `signInRuleChallenge(nonce, signInRuleSubject(stage, canonical))`. `canonical` is the body's RFC 8785 bytes, and the
  body names the approving device. The challenge is answered only to the paired device the stage waits on:
  - A stage made in the app waits on the device that made it.
  - A stage made at the machine (`fy rules add`) waits in the app after `confirm-in-app`. A paired device then
    _takes_ it (`POST …/stages/:stage/bind`). That needs the same grants as the commit and a passkey on that device,
    and only then does the body name the device. Asking for passkey options binds nothing, so a device that could not
    commit can't take the stage from the owner's phone.

  The step-up service keeps the verified assertion
  ([zero-trust.md](design/zero-trust.md#stored-passkey-proofs)).

- **Commit** (`POST /v1/sign-in-rules/stages/:stage/commit`), in this order:
  1. It derives the challenge again from the body it is about to write.
  2. It claims the kept assertion with that challenge (`claimStoredProof`). The claim hands it over only if it is the
     challenge the live ceremony verified.
  3. In the service's one-at-a-time queue, it re-reads the accounts and snapshots the pins again. If they differ from
     the staged ones, the answer is `409 conflict` and no rule is made. A resume, renew or widen is also refused
     (`409 not_this_rule`, with the reason) when the rule it replaces was suspended, narrowed, revoked or approved
     again after the stage, so no suspension is ever cleared by a passkey the owner gave without seeing why.
  4. Still in the queue, right before the write, it checks the proof: the device is still paired and holds the
     passkey, and the assertion verifies over those bytes. A revocation or a passkey removal that lands during the
     commit is queued behind the write, so it sees the new rule and suspends it.
  5. It writes the file, then memory.
  6. It audits the rule.

  A refusal before the claim spends nothing. After it, the stage is spent. The machine's admin token holds no passkey,
  so it can never commit.

- **Narrow** (drop the code, end earlier, lower the cap) and **revoke** (one rule, or every rule of an account) need no
  passkey: they only take away. There is no PUT or PATCH on a rule. Anything wider is a new stage.

### What can have a rule

A **page** rule can be made for any password sign-in on the web (W1-12c: it needs no hand sign-ins; the first automatic fill of
each form asks once, on a picture: [input-requests.md](input-requests.md#the-account-switch)). A
**terminal** rule needs a **password sign-in the owner signed in to by hand from a paired device, at least twice in a row**,
into sudo, su or doas the kernel proved. Otherwise the stage answers `409` with the reason:

| Reason             | When                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| `tool_not_covered` | A terminal sign-in for any program but sudo, su or doas (ssh, npm, …): no rule ever covers it. |
| `via_provider`     | The sign-in goes through another account ("via Google").                                       |
| `not_password`     | The sign-in does not use a password.                                                           |
| `no_history`       | A terminal sign-in only: "Sign in yourself twice from the app first".                          |
| `passkey_required` | No passkey has been added on a paired device yet.                                              |
| `no_code_key`      | The code was ticked, but no 2FA key on the account has a seed Ferretry holds.                  |
| `terminal_off`     | sudo, su or doas, on a machine that does not offer terminal rules.                             |

**One rule per sign-in, and each refusal its own code.** A sign-in has at most one rule. A new approval for a sign-in
that already has one (active, suspended, expired, or scoped to someone else) must name it with `replaces`, as that
rule's renewal, resume or change; the stage answers `409` with a code that says which next step it is, and each code
has one sentence in protocol (`SIGN_IN_RULE_REFUSAL_WORDS`) that the daemon, the app and `fy rules` all use:

| Code               | When                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------- |
| `rule_exists`      | The sign-in already has a rule and the approval did not name it: renew, resume or change it. |
| `not_this_rule`    | The approval named a rule that is not, or is no longer, the sign-in's rule as staged.        |
| `clock_moved_back` | This machine's clock moved back between the stage and the commit: start again.               |
| `conflict`         | The sign-in, its account or a pinned fact changed between the stage and the commit.          |

The app opens a sign-in that has a rule as that rule's renewal or change, never as a second rule, so the owner never
meets `rule_exists` from a ferret's suggestion or the "Don't ask again" offer.

A terminal rule types the password only: a username or a code ticked for one, or a lifetime over 7 days, is `400`.

History is the observed fact `tapped`. The login observer writes it only for a fill by the owner's own **device**
(`observerByOf`, exhaustive), and only if the ferret had not steered the target. On a page it is written at the
moment the page moved on. In a terminal it is written at the write itself: `true` only when the password went, with
echo off in line mode, into sudo, su or doas the KERNEL proved every process of the foreground group runs setuid root
(`rootPromptProved`), and `false` (the count starts again) into anything else. A terminal is not asked to "move on":
the ferret can steer what the screen shows, and the setuid proof is the gate. These never count:

- rule fills;
- the admin token's deliveries (`host`: the owner at the machine, or a ferret that read `api-token`).

`tapped` is the owner's alone. It is stripped from `account_hint` and the login hint, so a ferret can't learn which
sign-ins qualify. A rule that types the code pins the account's **newest** 2FA key that has a seed, chosen by when it was
added. It is never chosen by whether a code worked: a ferret can steer that.

### Pinned facts suspend, never silently

The body pins:

- the account's immutable key, its handle and its username;
- the sign-in's login domains (or a terminal rule's one `sudo@host`, `su@host` or `doas@host`) and its recipe
  version;
- the field identities the owner's taps have history with;
- a fingerprint of the account's 2FA keys (id, kind, whether Ferretry holds the seed; never `verified`, the label or
  when it was added).

A rule is **suspended**, and stays suspended until a new passkey approves it again (`revision` + 1), in these cases:

- **After every committed account change:** `AccountDirectory.followRulesWith`, under the same lock.
  - The sign-in or its account is removed: `sign-in-gone`. The rule can't be resumed, only removed, and it goes at its
    end.
  - A rename, a merge or a username change: `account-changed`. So is a sign-in that stops typing a password of its
    own (another method, or "via" a provider); switching it back does not resume the rule.
  - A domains edit, or a terminal sign-in moved to another tool or host, or to a site: `place-changed`.
  - A recipe change by the owner, an approved proposal or an auto-applied one: `recipe-changed`.
  - Any 2FA key added, removed, changed in kind, or given or stripped of its seed: `factor-changed`.
  - A new form at a pinned place: `form-changed`.
- **When a passkey or device goes:** every proof is checked again (`passkey-removed` or `proof-invalid`). A revoked
  device suspends every rule it approved, even if the passkey purge after it fails ([pairing.md](pairing.md#revoking)).
- **At load:**
  - A body created in the future, or a proof that does not verify against the bytes on disk: `proof-invalid`.
  - Any drift: suspended with that reason.
  - The list answers `503` until every record has been checked, so it never shows a rule as active before then.
  - If the accounts or the passkeys can't be read, no rule is verified, so none fills. The list marks each one
    `unverified`, and the daemon's sweep checks again every 15 seconds until it can.
- **A page script on a pinned host:** `scripted-origin`, for a page rule. A script whose page could not be read
  suspends every page rule; a terminal rule is not a page's, and no page script reaches it. Fills will also suspend
  for their own reasons.

A label, a password change, `verified`, a pending proposal and a default suspend nothing. Changing a fact back resumes
nothing. Every suspension is persisted, audited (`sign-in-rule-suspended` with its reason) and shown in the owner's
list. No input is raised in a ferret's session for it, so a ferret learns nothing about rules.

If the file can't be written, the rule stays suspended in memory as `store-write-failed`, and so does a use that
couldn't be counted. Every later write carries it, the sweep retries the write, and the daemon tries once more when it
stops.

### Terminal rules: sudo, su or doas

The owner may also make a rule for **sudo, su or doas on this machine** (owner decision !A197): the sign-in's one
`tool@host` key (`sudo@studio-box`), the password only, **1 day by default and 7 at most**, made with the same passkey,
pinned and suspended by the same triggers as a page rule. The staged rule and the owner's view carry `root: true` /
the `root` flag. The summary carries no warnings at all: the red block (`SIGN_IN_RULE_ROOT_WARNING`, then
`SIGN_IN_RULE_TERMINAL_RESIDUAL`) is drawn from the structured `root` flag, on the sheet, the machine view, the
passkey dialog, Settings and `fy rules`, never from the summary's words.

It fills only where every check of a terminal sign-in holds ([input requests › Standing rule
fills](input-requests.md#standing-rule-fills-a-sign-in-the-owner-approved-for-any-ferret)): the program **proved by
the kernel**, never by its name (a shell that renamed itself `sudo` has no key, so no rule is even tried and the input is
a plain one); every process of its foreground group setuid root; echo off; line mode; the proved tool and this machine
exactly the pinned key; one password field; the form the owner's taps have history with. A miss types nothing,
suspends nothing and tells the ferret nothing it would not be told with no rule. The rule is asked once more inside the
terminal's own turn, right before the guarded tmux write (`proceed()`), so a revoke that lands then types nothing.

Every terminal rule item, sheet and Settings row carries two more lines beside the honest-client one, verbatim. The first
is the red block, with the accepted race (`SIGN_IN_RULE_TERMINAL_RESIDUAL`) as its second sentence; the second is under "How
it's checked":

> Any ferret on this machine gets root while this rule lasts. (`SIGN_IN_RULE_ROOT_WARNING`)

> Ferretry types it only where the kernel proves sudo, su or doas is reading the terminal as root, never on a name a
> process gave itself. A ferret starts that program, so it could start another program root installed under the name
> sudo.
> (`SIGN_IN_RULE_TERMINAL_HONEST_LIMIT`)

So, said plainly: **a sudo rule gives every ferret root on demand while it lasts**, and **the program is proved by the
kernel, not by its name**: what reads the password is a setuid program root installed, but the ferret chooses which one
it starts as `sudo` (`passwd` started under that name would get it). With full sudo that gives nothing beyond the rule
itself; under a restricted sudoers it could set a password the ferret then knows.

**Its own feature, now reported.** Terminal rules are their own feature, `sign-in-rules-terminal.1`, a compile-time
name in the protocol's daemon features. Nothing reads it from config, the environment, a route or a file. This build
reports it (owner decision !A226, with the risk below accepted), and a terminal rule still fills only beside
`sign-in-rules.1`, which this build also reports: a daemon that did not would leave every sign-in a plain input. A build that does not report it refuses
to stage a sudo, su or doas rule (`409 terminal_off`), says the same in the eligibility, and offers no terminal
rule to the matcher, so a terminal rule already in the file never fills there.

**The race that remains, said exactly** (secrev-1301 M1). Between the daemon's last kernel look and tmux's guarded
write, the reader is checked only by facts a process of this account can reproduce: the pane, the name of its
foreground command and the cursor row. **A program swapped in between the last kernel check and the typing can still
read the password once.** Holding Enter back does not stop that: a reader that takes the bytes as they arrive has them
before anything is checked again. What a rule adds is that a swap is SEEN, when it is still there to see, and the rule then stops:

1. it types the password **without Enter**, then has the kernel prove again that the **same setuid process still leads
   the foreground group** (same pid and group, still sudo, su or doas setuid root, echo off, line mode) before it sends
   Enter; if it does not, the line is erased, the request ends and the rule is suspended;
2. a write **tmux's guard refused**, after a look that matched the input, types nothing and suspends the rule too. A
   screen that merely changed before the write still just redraws the input.

Both suspend with `program-changed` ("the program reading the terminal changed while Ferretry was typing"), sticky,
audited and shown to the owner only, so the rule **cannot be retried under that approval**.

**A swap that puts everything back is not seen.** A program that takes the place of sudo, reads the password the moment it
is typed, and then puts the real sudo back before the second kernel check has nothing left for that check to find, so
the rule carries on as if nothing happened. That is why the rule says it stops "if it notices", never "then". Nothing
more is claimed.

**Accepted risk (owner, 2026-11-01, re-confirmed 2026-11-02 (!A239) knowing a swap that puts everything back before the re-check may go UNDETECTED; `SIGN_IN_RULE_TERMINAL_RESIDUAL`, the second sentence of the one red block, drawn from the structured root flag on the sheet, the machine view, the passkey dialog and Settings, and printed by `fy rules`: "In the split second before typing, a ferret could swap in another program and read the password once. Ferretry stops the rule if it notices.").** The owner switched sudo rules on knowing this: in the split second between
Ferretry's last check of who is reading the terminal and the moment it types, a ferret could swap in its own program,
and that program could read the password once. If Ferretry notices, it stops the rule and tells the owner, so the same
approval can never be used to try again; a swap that is put back before the check is not noticed. A sudo rule also means every ferret can get root on this machine while the rule
lasts, which is why it is red, lasts one day unless the owner picks longer, and never more than seven.

### Strict, and fails closed

The whole file is parsed strictly: `v: 1`, no unknown key, one rule per id and per sign-in. A file that is unreadable,
truncated or does not parse means:

- **zero rules**, with `health: damaged` in the list, so every sign-in asks;
- a line on stderr and an audited `sign-in-rules-damaged`.

The owner's next write copies the damaged file aside to `sign-in-rules.json.damaged-<stamp>` and starts fresh. That can
only drop approvals, and nothing is deleted. The overlay beside the signed body (suspension, narrowing, usage) is
unsigned. A same-user edit can clear it, but never widen the body: the schema refuses an overlay that would. A
rolled-back file can bring a revoked rule back until its signed end, at most 90 days after it was created (7 for a
terminal rule).

Two more limits are declared:

- **A crash before an owed write lands.** A suspension or a use that only memory holds is lost if the daemon crashes
  before any write succeeds. The rule's drift, its proof and its expiry are found again at load; a suspension caused
  by an event (a page script, a page that did not move on, a failed write) is not.
- **Timing.** A raise a rule was tried on answers later than one no rule is about, even when the rule misses without
  being suspended (out of scope, say): the accounts are read, the miss is audited and the input is made to buzz. A
  ferret that measures its raises could so learn that some rule is about a sign-in, without spending it. Likewise an
  account change that suspends a rule takes one rules-file write and an audit record longer than one that does not.
  What a ferret reads (its view, its words, its agenda item) stays byte-identical either way, save a refusal in the last
  milliseconds before typing, which can leave its page held for that moment (input-requests.md, "Standing rule
  fills"). This is accepted.

### Routes

Every route is `caller: 'person'` ([grants.md](grants.md)).

| Route                                                 | Does                                                                    | Grant                               |
| ----------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------- |
| `GET /v1/sign-in-rules[?signIn=]`                     | every rule (or one sign-in's), machine stages waiting, the health       | `secrets.use`                       |
| `GET /v1/sign-in-rules/eligibility?signIn=`           | whether a rule can be made, and why not (a website: `use-switch`)       | `secrets.use`                       |
| `POST /v1/accounts/:id/switch/stage`                  | stage the account switch's rule (built by the daemon)                   | `secrets.configure` + `browser.use` |
| `DELETE /v1/accounts/:id/switch/codes`                | turn "codes made here" off for the switch's rule (no passkey)           | `secrets.configure`                 |
| `POST /v1/sign-in-rules/stages`                       | stage a sudo, su or doas rule (a website sign-in: `409 use_the_switch`) | `secrets.configure` + `browser.use` |
| `GET` / `DELETE /v1/sign-in-rules/stages/:stage`      | where a stage stands; drop it                                           | `secrets.use`                       |
| `POST /v1/sign-in-rules/stages/:stage/confirm-in-app` | show a machine stage in the app                                         | `secrets.configure` + `browser.use` |
| `POST /v1/sign-in-rules/stages/:stage/bind`           | a paired device with a passkey takes a machine stage                    | `secrets.configure` + `browser.use` |
| `POST /v1/sign-in-rules/stages/:stage/commit`         | commit, **with the kept `approve-sign-in-rule` proof**                  | `secrets.configure` + `browser.use` |
| `POST /v1/sign-in-rules/:id/narrow`                   | drop the code, end earlier, lower the cap (a page rule: `404`)          | `secrets.use`                       |
| `DELETE /v1/sign-in-rules/:id`                        | revoke one rule (a page rule: `404`; the switch ends it)                | `secrets.use`                       |
| `POST /v1/accounts/:id/sign-in-rules/revoke`          | revoke every sudo, su or doas rule of an account                        | `secrets.use`                       |

Each change is a kept `security.changed` record ([audit.md](audit.md)). None holds a username or a value.

A ferret can no longer suggest a rule: the suggestion routes, the memory line and `account_propose`'s `preapprove` were removed in W1-12b.

### The owner's command: `fy rules`

`fy rules ls|add|resume|renew|narrow|rm` (`rm --account <ACCOUNT>` ends every rule of one account) is the owner's, and refused inside a ferret's pane. `add`, `resume` and `renew`
only **stage** (and `confirm-in-app`): the command prints the `<app>/#rules/<stage>` link (`--open` opens it in this
machine's browser), then polls the stage for up to 125 seconds and prints Approved, Denied or Timed out. **The command has
no way to commit**: the passkey is the app's. `--totp` needs `--i-understand-one-factor`. A terminal rule prints the red
root warning and the residual sentence from the daemon's structured `root` flag, and exists only while the daemon
reports `sign-in-rules-terminal.1`. `narrow` and `rm` need no passkey. A paste rule is not one of these:
`fy copy rules`.

## The Accounts screen

Settings › Accounts is gated on the daemon's health: a machine that reports `accounts.signins.1` gets the screen below,
any other (older, silent, or one whose health read failed) keeps the saved-logins surface above, unchanged. It reports
`accounts.2fa-keys.1` separately: without it the 2FA keys tab is not offered and no seed can be saved from here.

- **List** — accounts grouped by the site they sign in at (the first host a place names; `ssh@host` for a terminal),
  each row naming the account, which fields EXIST ("password ✓", never a value) and its 2FA keys. Accounts with no
  sign-in sit under "No site yet". A damaged store is said to be damaged, never drawn as an empty list.
- **Account** — _Details_ (name, username, a write-only password: the box is empty every time and the page only says
  one is saved), _2FA keys_ and _Sites_. Under its name it shows its **name in the terminal** (its handle,
  `GOOGLE_A`): the name `fy account` uses. It has the shape of a secret name for history's sake, but it is **not an
  environment variable** and `${secret:…}` cannot reach it; the app never calls it a handle.
- **An input's "Save to Accounts"** keeps an account as a username and a password together: a **new** account named
  "Google · a@gmail.com" by default, or an explicit **Update** of the same person's account, never one with another
  username ([Save as](input-requests.md#the-first-time-save-as)). The username kept is the one the owner confirmed on the
  input, so the Accounts list shows it.
- **2FA keys** — each key by its label and plain facts with a usage record: _Last code worked on <date>_,
  _Not used yet_ or _Last code did not work on <date>_ (red, the only one drawn as a warning). It is a record of what the
  daemon saw, which a ferret can steer, and not a check that the key belongs to the account, so it is never drawn as a
  check mark and never gates a pre-approval. Adding an SMS, email, push or security key sends no value. Automatic codes
  (a seed) go through the SAME panel the code input uses ([Set up automatic codes](input-requests.md#2fa-seeds-opt-in-per-entry)):
  stage, the two ticks, then the `add-2fa-key` passkey bound to that stage. There is no second path: a seed is never
  sent to `POST …/factors`.
- **Site (a sign-in)** — _Method_, _Recipe_ (plain text, never Markdown; a ferret's recipe is labelled as unreviewed, and
  its proposals are shown as a diff to approve or decline), _What Ferretry saw_ (facts, never values) and _Defaults_.
- **Defaults** — a default only decides which account an input lists first; the tap is still the permission. It is
  `config/account-defaults.yaml`, set per host with `PUT /v1/accounts/defaults`. A default may be set on any host the
  sign-in NAMES, a site's `match` hosts included (the daemon checks `placeHosts`, and so does the screen). A file that
  does not parse is shown as unreadable, never as "no defaults".
- **Look-alikes** — when `GET /v1/accounts/look-alike` (owner only, handles only) reports accounts that share a username
  and password, a banner offers _Merge_ (pick the one to keep; the others' sites and keys move onto it) or _Keep apart_.
  A daemon without the route simply shows no banner.

Every write is a person route (`secrets` configure, operator minimum) so a ferret cannot make it; no response and no
screen holds a password, a seed or a code. The one-tap on an input comes only from the daemon's `primary` offer.

## Damaged is not empty

A vault whose document will not parse, or whose key has gone while ciphertext remains, reports
`health: "damaged"` with a diagnosis. It never reports an empty store. A person told "no secrets"
over a vault that is merely unreadable will recreate every one of them on top of entries that are
still there.

## What is not built yet

- **`fy secret clone --from <machine>` — GAP.** Copying is browser-only for now. The command line
  holds one credential, this host's admin token, and has no way to reach a second daemon; giving it one
  is a design of its own (it would need to be paired, like a browser). Copy from the PWA.
- **Per-session scoping — GAP.** Every secret is available to any caller holding the daemon's admin
  token, which is every agent it runs. Scoping _which_ session may use _which_ secret is a design in
  its own right: it needs a durable grant per session, a way to issue one at start, and a surface to
  review them. Named here so its absence is a decision rather than an oversight.

## Per-secret limits

Each secret may name the **hosts** it may be sent to and the **programs** that may receive it
(design: [Scopes › Per-secret limits](https://ferretry-secrets.pages.dev/scopes/)). **Empty means any**, as every
secret was before this existed: a secret with no limits behaves exactly as it did.

```yaml
# config/vault-limits/GROQ_API_KEY.yaml
hosts: [api.groq.com]
programs: [curl]
```

- **Hosts — through the machine.** Three paths place a key on a web call, and each refuses a host NOT on the secret's own
  list, on top of the hosts the caller names: the guarded outbound path (`authorizeFetch`), a plugin's minted exchange,
  and the kernel's own `kernel.secrets.send` (Search, Warden, Create; the kernel asks the Vault's `mayGoTo` after the
  manifest's host check and before the value is read, and answers `refused: 'destination'`). `kernel.secrets.resolve`
  names no destination and hands the value to plugin code, so a secret WITH a host list is not resolved at all
  (`refused: 'unknown'`): it can still be _sent_, to its listed hosts. A limit that cannot be read refuses on all of them. Plain `http:` and the other
  destination rules are unchanged. Hosts are lowercase, with the port when written (`localhost:8080`).
- **Programs — in one program.** `fy secret use --with NAME -- curl …` (and `POST /v1/secrets/use`) asks every secret the
  run names, whether listed or referenced as `${secret:NAME}` in its environment. When one names programs, the command
  is **proven first**, never decided from the argv string: a bare name is looked up on the _daemon's own_ `PATH` (never
  the caller's), the file is bound with the kernel's program proof (`kernel.paths.bindProgram`: root-owned, not
  writable by this account, canonical name kept; nothing is run to prove it), and it is rechecked immediately before
  it runs. The canonical path is what is compared (`curl` matches a proven file named `curl`; `/usr/bin/curl` matches
  that path exactly) and it is that path, not the argv word, which is run. A program that cannot be proven — a
  user-writable file, one in a worktree or `/tmp`, one not found — is refused.
- **Limits belong to the resolved (scoped) secret.** A name resolves to ONE secret for a caller (ferret, then project, then
  machine, [Scopes](#scopes-machine-project-ferret)), and that secret's own limits are the ones that hold: a project secret
  limited to `api.groq.com` refuses any other host for a ferret in that project, while the same-named machine secret it
  hides keeps its own (or none), and a caller outside the project reaches that one. Every use goes through `resolveSecret`
  first and the limits check runs on the `Resolution`'s stored key. A machine secret's file is
  `config/vault-limits/<NAME>.yaml` as before; a project's or a ferret's is `config/vault-limits/project.<id>.<NAME>.yaml` /
  `ferret.<id>.<NAME>.yaml` (the stored key with colons as dots; an id has none, so the spelling is one-to-one). The
  limits routes take the stored key as `:name`, as delete does (`PUT /v1/secrets/project:<id>:NAME/limits`), and only the
  owner writes them; `fy secret limits NAME --project <id> | --ferret <id>` and the Limits button on a scoped row do the same.
  The listing carries a row per scoped secret, so the screen and `fy secret limits` show the layer ("hides") and the limits
  together. A refusal names the scope (`NAME (project <id>)`) and the security log's subject is the scoped key. The store is
  now read (in the daemon, no value leaves it) BEFORE the host check on the outbound path, because the check needs to know
  which secret the name resolved to; a name that resolves to nothing is `secret_missing`, with no limit to ask.
- **Where it lives.** `config/vault-limits/<NAME>.yaml`, a config collection beside the store and **never inside the
  sealed vault**: the sealed file's format is unchanged and the limits file holds host and program names only (a raw
  secret in it is refused like in any config file). A broken edit keeps the last good version.
- **Widening is held for the owner, narrowing is free** ([config files, rule 2](config-files.md)). Adding a host or a
  program, clearing a non-empty list to "any", or deleting the file is a widening: it is written but **held**, the tighter
  limits stay in effect, and the owner confirms it with `fy config confirm vault-limits/<NAME>.yaml` or in Settings ›
  Files (Settings › Secrets only says it waits). Narrowing, and a first limit on a secret that had none, take effect at
  once. A ferret cannot widen its own secret's limits.
- **Fail closed.** If a limited secret's file does not check and no earlier version stands, that secret is refused and the
  refusal says why. A program limit with no way to prove the program refuses.
- **Every refusal names the secret, the host or program and the rule — never the value.** Each is also written to the
  security log by name (`secrets.used`, refused: the secret, `host` / `program` / `unreadable`, and the target).
- **Suggested, never applied.** Where the key's name says where it is used (`GROQ_…`, `OPENAI_…`, `ANTHROPIC_…`,
  `GITHUB_…`, `CLOUDFLARE_…`), Settings › Secrets and `fy secret limits NAME` offer that host; nothing is applied until the
  owner saves it.
- **Set it.** `fy secret limits NAME` shows the limits; `fy secret limits NAME --host api.groq.com --program curl` sets
  both lists (each flag replaces its list; repeat it for several); `--any-host` / `--any-program` clear a list (a
  widening, held). In the app: Settings › Secrets › **Limits** on a secret.

**What this does not do — said plainly.**

- A program on the list that can reach any host can still send the value anywhere. A program limit decides who is
  _given_ the value, not where it then goes; pair it with a host limit and a program that is itself limited.
- A host limit covers the machine's own web calls (the three paths above), not a child program's own network use.
- **A program limit allowlists the run's environment; it does not stop what config files can do.** Proving WHICH file
  runs says nothing once the caller can make that file run other code (`LD_PRELOAD`, a shell's `BASH_ENV`, `NODE_OPTIONS`,
  `PYTHONPATH`, `PERL5OPT`, `RUBYOPT`, a different `PATH` for a `#!/usr/bin/env` script: many "programs" in `/nix/store` are
  wrapper scripts), and that list never ends. So a run of a proven program may set only: a secret it LISTED (never an
  injection variable, even one named like a listed secret), a variable whose value is only REQUIRED `${secret:…}`
  references (never `PATH`, `HOME`, `ENV`, `BASH_ENV`, `BASH_FUNC_*`, loader, `NODE_OPTIONS`, `NODE_PATH`, `PYTHON*`, `PERL*`
  or `RUBY*`), and `LANG`, `LC_*`, `TZ`, `TERM`, `NO_COLOR` (letters, digits and `_ . @ : + -` only, so no path) and
  `COLUMNS`, `LINES` (digits only). An optional `${secret?:…}` refuses the run, since a use never expands it. A recipe that
  composes a value (`Bearer ${secret:X}`) refuses program-limited runs by design. Any other key,
  from the caller or from an operator recipe, refuses the run with `secret_limited`, naming the variable (never a value) and
  recording one security-log entry per limited secret. `PATH` is never the caller's: the child inherits the daemon's own,
  the one the program was proven against. **GAP:** config files and `HOME` still reach the program (a `.curlrc`, a
  `.npmrc`, a file in the working directory): proving WHICH file runs does not prove WHAT it reads. A listed program's
  ARGUMENTS can also make it run other code (`git -c core.sshCommand=…`, `curl -K file`): the same class as "a listed
  program can send it anywhere".
- A limits file that cannot be read refuses its secret (fail closed), so a ferret that writes a broken file for a
  secret can stop that secret from being used until the file is fixed. It cannot widen one.
- **A ferret's launch asks the same program limit.** Ferrets tells the Vault the program the launch runs (the harness's
  binary, `discover()`; `''` when it cannot say) when the launch references any secret, and the Vault asks each secret a
  reference RESOLVED to for that ferret (its own, its project's or the machine's) as a use does: a secret limited to other
  programs, or to programs that cannot be proven for this harness's binary, refuses the launch with a plain sentence naming
  the secret and its limit (never a value). The launch's environment is the machine's own composition, so the use's
  environment allowlist does not apply to it. **The admission is bound to what runs:** the Vault remembers the stored keys
  it admitted for the handle, and Ferrets reads the harness's program AGAIN right before the runner is handed the sealed
  environment (`VaultApi.stillAdmitted`); the same decision is taken for that program, so a program that changed since
  (a new path, another install, a binary that no longer proves) is refused by name before the handle is opened, and a
  program that is still permitted launches. The remaining window is the one between that check and the harness's own exec.
- **GAP — the harness picks its executable again.** The Claude Code and Codex harnesses choose the executable inside their
  own launch method, so the file that runs is not bound to the one the recheck admitted: a harness path changed in the
  instant between the recheck and that launch (an owner edit of `config/harness-claude-code.yaml` or `harness-codex.yaml`, or a reinstall) can
  start a program the limit never saw. Binding it means handing the admitted path into each harness's launch; until
  then, a program limit on a launch secret is a check, not a lock.
- **GAP:** a plugin's own `childEnvironment` (an MCP server's variables, a check) names no program and resolves machine
  scope only, so it is not program-checked; a program-limited secret there is handed over if that plugin's manifest names it.
- **GAP:** a secret's limits file stays when the secret is deleted, and a ferret secret's stays after the ferret ends (a
  later secret with the same scope and name is then limited the same way: fail-safe, and visible as a file).
- **GAP:** `kernel.secrets.resolve`, a plugin's minted exchange and `authorizeFetch` serve plugins and are machine-scope
  only, so they ask the machine secret's limits.
- A secure copy saved from a page starts with its source host as its only host (`docs/secure-copy.md`); a copy from a command
  starts with none.

## Copying secrets to another machine

Setting up a new machine no longer means pasting every key again. **Settings → ‹machine› → Secrets → Copy to another
machine…** sends the secrets of THAT machine (and, if ticked, its accounts) to another machine this device has paired. A
person picks the secrets by name — each row says whether the receiving machine already holds one (it is **kept**: a copy
only adds, never replaces) — and the sending machine asks for a **passkey for that copy**. The panel is built; its
sections are [The panel](#the-copy-panel) and the routes under [How it works](#how-it-works) (`POST /v1/secrets/imports`,
`POST /v1/secrets/exports/:importId`, `POST /v1/secrets/imports/:importId`).

**Not built, and not promised:** an `fy` verb for a copy, and "Copy secrets from <machine>…" on a new machine's setup
screen. Read that wording, wherever it still appears in this section, as the design of those two.
Secrets never travel as a side effect of copying configuration. The one exception is the keys of the **API-key
logins** being cloned, which are named in the preview and follow in the same sealed copy — see
[Sign-ins are not copied; API keys are](#sign-ins-are-not-copied-api-keys-are).

### The copy panel

**Where:** Settings › ‹machine› › Secrets has one button, **Copy to another machine…**. The panel is the Vault's
(`packages/core/vault/app/features/copy`). It is a dialog of one thing at a time, and each step's heading takes focus when
it appears. Nothing in it is a typed address, id, link or pasted offer.

1. **Pick a machine.** Only the machines THIS DEVICE HAS PAIRED, by name, from the shell's own list (`useEveryDaemon`). This
   machine itself and a pairing a newer one replaced (a machine that was reset) are left out; two with one name are told apart
   the way the rest of the app does (`distinctDaemonName`). A machine that cannot be chosen is shown, with the reason in a few
   words: offline, locked (its own **Unlock** press), Vault off or still connecting, or this device may not change its
   secrets. With no other machine paired the panel says so and links to **/pair**.
2. **Tick what to copy.** Secrets, and Accounts when Accounts is on (search, Select all). A secret the other machine already
   holds says _already there, will be kept_; if that machine's list cannot be read it says _not known if it is there_. A
   sign-in secret, an SSH key account and a Git account are listed with their reason and cannot be ticked. **Copy 2FA codes
   too** is its own tick, off by default, drawn only while a ticked account has a seed.
3. **Two presses.** The panel says up front that there are two, so no browser blocks the second passkey prompt. **1. Send from
   this machine**: the picked machine opens the offer, this machine checks it and seals what was ticked behind its passkey.
   **2. Save on ‹machine›**: the picked machine opens the sealed copy once and files it (behind its own passkey when it wants
   one, always for accounts). The sentence says what goes where. For a copy WITH accounts, each press has its own **Details**
   with the id its passkey prompt shows, so the person can compare: press 1 (this machine's prompt) shows the id of the picked
   machine, press 2 (the other machine's prompt) shows the id of THIS machine ("copied from …"). A copy of secrets alone shows
   no id in either prompt (its `clone-secrets` demand has no summary), so the panel says nothing of one.

**The offer must be from the picked machine.** Before anything goes to this machine's export route, the panel checks that
`offer.daemonId` is the picked row's pinned daemon id, `offer.sourceDaemonId` is this machine's id and the names are the ones
asked; before the second press it checks the bundle's `importId`, both ids, the names, the account handles and the seeds flag the
same way. Any mismatch stops the copy in a sentence and sends nothing further.

**An offer lives five minutes.** The panel says until when, says when it ran out (also while nobody presses) and offers to
start again. A cancelled passkey keeps the step: both routes refuse a missing passkey before they seal or file anything, so a
cancelled prompt spends nothing, and the words say that and until when the offer or the sealed copy waits.

**What it says afterwards, in names and never values:** copied, kept (already there), accounts copied (they arrive Ask first)
and accounts skipped (_already there, as X_).

- **Part-way (`copy_incomplete`)** draws short lines from the facts the daemon sends beside its sentence (`incomplete` in the
  refusal body, `CopyIncompleteFactsSchema`: names only, no value, no path, no disk error): _Copied_, _Already there_, _Not
  copied_, _Not sure_, with the machine's name. The sentence stays for API callers and is what the panel shows when the facts
  are missing. Accounts that are _not confirmed_ are said so, and the panel points at the other machine's accounts list. One
  button, **Copy the secrets again** (only while a secret is not held), opens a new copy with only those secrets ticked and NO accounts. The panel never offers to send the accounts again; a copy of accounts
  alone that stops part-way offers no second copy at all.
- **A lost answer** is neither "failed" nor "done": the panel says _We can't tell yet_, reads the other machine's lists and shows
  what is there now. No request is ever sent again by itself. After press 2 ONLY an answer the daemon itself gave (status 400
  or higher) is a refusal; everything else (a dropped connection, an answer this app cannot read, a session error, a device
  refused mid-request) may have come after the other machine filed the copy, so it is _not known_.
- **Names in a result are this machine's.** The handles the other machine reports are its own (it may have filed an account as
  `BANK_2`), so the panel never looks one up in this machine's list: the accounts copied are the ones asked for minus the ones
  it already held, and a new handle is only said as _Saved there as …_ in the details. _2FA codes went too_ is said only when
  an account that was copied has a 2FA key here.
- **Every list of names** on the done and part-way steps shows at most 10 and then _and N more_ with a **Show all** button; a
  short list never looks complete. The daemon sends every name (256 at most, 64 characters each) and never cuts one.
- **Pressing again, closing and leaving.** There is no _Start again_ while the save is on its way, and the 2FA tick turns off
  when the ticked accounts change, when a machine is picked and on _Start again_. Closing the panel while the save is on its way
  does not lose its result: the Secrets page keeps that run (names, phase and, until the save has an answer, the locked copy, in memory only) and the next opening shows it, not the
  choice screen. Navigating away from the Secrets page does lose it: **declared gap**, so look at the other machine's list before
  copying again. A run that is dropped (the panel closed in any other phase, or _Start again_) stays dropped: it sends nothing,
  asks for no unlock and stores nothing after any wait that was already on its way.

**The offer and the sealed copy live in the page's memory only**: not in storage, an address, a log, an error text or an
attribute of the page, and leaving the panel drops them. A program error never shows its own message, which can echo what it
failed to read.

**Accounts through a hook.** The Vault never imports Accounts. It offers the app hook `vault.copy-accounts` (name, row shape and
narrowing in `contract/app-hooks.ts`) and Accounts provides it over its own client: a handle, a title, whether a 2FA
seed exists, and why an account is not copyable. With no provider (Accounts off) the Accounts part is not drawn and secrets
still copy; rows that do not have the shape are not drawn either, and the panel says the accounts could not be listed.

### Sign-ins are not copied; API keys are

**Owner decision, 2026-10-20: "don't copy sign-in, copy env var credentials only".** Cloning a machine
brings across everything that makes a runtime work by key, and nothing that makes it work by a signed-in
account.

| What                                                                                                  | Clone does                                                                                                         |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| An **API-key (environment) login** — GLM, DeepSeek, MiniMax, OpenRouter, a Bedrock key, a LiteLLM key | The login copies as its file (plain variables, `${secret:NAME}` names) and its **keys follow, sealed**, below.     |
| A key a copied setting spends — the Warden's Jev key, the Groq or Cerebras clean-up key               | The same sealed copy: the preview lists it under the keys that travel.                                             |
| A **sign-in** — Claude Code's login, Codex's ChatGPT login, a keychain item, `auth.json`              | **Never.** It arrives as an empty slot marked **Sign in on _machine_**, with a Sign in button for each login.      |
| An MCP server's OAuth access token (`MCP_…_ACCESS`), the one sign-in the vault itself holds           | **Never.** The copy panel lists it and does not let it be ticked; sign in to that server again on the new machine. |

**Why a sign-in is excluded.** A sign-in is a refresh token, and a provider that rotates refresh tokens
(Anthropic and OpenAI both do) invalidates the old one the first time the new one is used. A login copied to
a second machine would therefore sign the _first_ machine out the next time either one refreshed — a copy that
looks like it worked and breaks the original. An API key has no such state: the same key is valid on both
machines, which is also why a key being on two machines is an ordinary thing to do and is the owner's call.

**It is a type, not a check.** A secret copy is built from `CloneableSecretName`
(`packages/protocol/src/lib/secret-clone.ts`), a branded name that cannot be made from an MCP sign-in token's
name. The export request, the bundle's authenticated names, its sealed plaintext and the target's filing are
all typed to it, so no code path can put a sign-in in a bundle by forgetting a check. Claude Code and Codex
logins are files in a credential store, not vault entries, so there is no name to put in a bundle at all.
A bundle that arrives carrying a sign-in token's name anyway — from a daemon that was modified — is refused
whole by the receiving machine (`bundle_invalid`), and nothing is filed.

**What the person sees.** The Clone preview (Settings › a machine › Setup, and New machine setup's _Start
from_ step) has a **Logins and keys** section: each API-key login reads _Copies with its key_; each sign-in
reads _Sign in on *machine*_ with the reason; one box, ticked, reads _Copy *n* API keys with the logins_. Pressing
Copy applies the clone and then runs ONE sealed copy for those keys — **one passkey on the sending machine for
all of them** — so the cloned runtime works on arrival. Unticking the box copies the login without its key; the
preview's needs list still offers a field for each. If the passkey is declined the clone is kept, the Done page
says the keys were not copied, and the _Copy secrets from…_ list offers them again. Only keys the sending machine
actually holds and the receiving one does not are asked for. **A key already on the receiving machine is never
written by Clone, in any mode, for any reason** — when the source has a newer one, Clone only says so — below.

**5.0 state (declared GAP, parity rows S-0057 and S-0495).** The Clone preview in 5.0 does not run the sealed copy
above or report its keys to `POST /v1/runtimes/clone/keys`: a key the source holds and this machine does not is **named**
(_Add these API keys here_, with each name) and **never carried**, so the person adds each with `fy secret set NAME`. Read
"copies with its key", "the same sealed copy" and "copied with its login" in this section as the design of that copy, which
is not built.

#### A key that is newer on the source (reported, never copied)

**Owner decision (Option A, design §14.4): a copy never writes or overwrites a secret-store entry or a
`${secret:NAME}` value, in Update, Add alongside, Start over (`--replace`), linking old copies or "Gone from the other
machine".** A key this machine already holds is reused as it is. When the source has changed that key since the last
copy, Clone **reports** it and tells the person how to take the newer one by hand: **`fy secret set NAME`** on the
receiving machine. There is no ticked row, no replacement, no second passkey, and nothing in any request that could
ask for one.

A copy from a machine you copied from before reports a key again only when the sending machine has changed it since.
Each key a copy filed is remembered by two instants in the receiving machine's `clone-base.json` (the record of what
was last copied, `docs/design/account-model.md` §3.8): when the **source** last changed it (its secrets list's
`updatedAt`) and the instant **this** machine's copy filed it. A later review compares those two with what each list
says now:

| The source…                     | This machine…            | Outcome   | In the Clone preview                                                                         |
| ------------------------------- | ------------------------ | --------- | -------------------------------------------------------------------------------------------- |
| holds it, this machine does not | —                        | `missing` | Named, never carried: _Add these API keys here_; run `fy secret set X` (GAP: S-0057, S-0495) |
| changed it since the copy       | has not changed it since | `newer`   | **A newer `X` exists on _source_.** Clone does not replace it: run `fy secret set X` here    |
| changed it since the copy       | changed it too           | `both`    | The same, plus _You changed it on this machine too_                                          |
| has not changed it              | (anything)               | `same`    | Nothing is said                                                                              |

A key both machines hold that no earlier copy recorded is `same`: nothing says the source moved on.

**Metadata only.** The comparison is of timestamps. **No value, and no digest of a value, is ever compared, stored or
returned** — not by the review route (`POST /v1/fleet/clone/review`, which answers key _names_ and an outcome), not by the
record, not in a log. The browser sends the sending machine's list of names and instants and nothing else; the receiving
machine reads its own list for its half. A browser that lied about an instant could only make a key look `same` (nothing
said) or `newer` (said, and still needing the person to act by hand): it cannot make a value move.

**The import can only add.** `POST /v1/secrets/imports/:importId` takes `{ bundle }` and nothing else — a `replace` list
(or any other field) is refused when the request is parsed. The receiving machine files the bundle with one
**atomic, add-only write** (`SecretDirectory.putMissing`): in a single turn of the store's writer and a single document
write it stores every name that is missing and leaves every name it already holds exactly as it is — value, `createdAt`
and `updatedAt` untouched. Because the check and the write are one step, a name that is created between the start of the
copy and its filing (another tab, `fy secret set`, a paste, a second import) is **kept**, never overwritten, and is
reported in `kept`, not `imported`. If the names that are missing would take the store past its limit the whole batch
is refused and nothing is written. Filing is still the `configure` axis of the `secrets` capability, so a governed
device without it is refused, and one with it steps up (`docs/grants.md`). A saved login's stored credential, the account
defaults and the 2FA factors live in other stores a bundle cannot name, and a login's own configuration (including which
`${secret:NAME}` it references) is never touched by a key copy.

**Remembering what was filed.** After the sealed copy lands, the browser reports the keys the import `imported`
(`POST /v1/fleet/clone/keys`, `fleet.configure`) with the sending machine's instant for each and `filedAt`, the instant
the import answered it filed them. The receiving machine records `filedAt` as the baseline for a key **only if its own
store entry was created at that instant** — the one thing that proves it is the entry that copy made. A key deleted and
made again since is left unrecorded; a key the person edited after the copy is still recorded at the copy's instant, so
the next review says `both`. The update of `clone-base.json` takes the same exclusive claim a fleet apply holds (the lock
beside the manifest), reads the record and writes it while holding it, so an apply can never publish between the two:
it either finishes first, and the update is made from what it left, or waits and its own revision check refuses a
plan older than the update. A report that writes nothing answers `recorded: 0`.

### How it works

The browser holds a session to both machines, so it carries messages between them — and it is
structurally unable to read what it carries.

1. **The receiving machine opens an import** (`POST /v1/secrets/imports`, body `{ sourceDaemonId, names }`):
   a one-time X25519 key pair, an id and a five-minute expiry. It signs the WHOLE offer — the public half, the
   expiry, the **source machine's daemon id, the scope (`machine`) and the exact names, in order** — with its own **daemon
   identity**, the Ed25519 key whose fingerprint IS its daemon id, the one every paired browser pins. One live offer is
   therefore good for one source and one selection and for nothing else. The private half
   stays in that daemon's memory and nowhere else; a restart forgets it.
2. **The sending machine seals the chosen values** (`POST /v1/secrets/exports/:importId`). It checks the
   offer's signature, that the key hashes to the daemon id the offer names, the expiry, that it is not being
   asked to copy to itself, that the offer names THIS machine as its source and that the names asked for are exactly
   the offer's. An offer opened for another source or another selection is refused `offer_invalid`. **One offer seals
   once**: before sealing, the source durably claims the import in a separate authenticated seal in its vault document,
   so a second request is refused `import_spent` even after a source restart. It retains at most 64 claims through each
   offer's acceptance window (expiry plus the source's 60-second clock allowance), prunes only expired claims and
   refuses new ones when full. The claim rechecks expiry after waiting for the vault's write turn and before writing.
   Then X25519 with a one-time key of its own → HKDF-SHA256 (salted
   with the import id) → AES-256-GCM, with both daemon ids, the import id, the expiry and the names as
   authenticated data. It answers that bundle and nothing else.
3. **The receiving machine opens it once** (`POST /v1/secrets/imports/:importId`) and files the values in
   its own store. The import is spent by the first attempt, success or not, so a replayed, tampered,
   re-pointed, re-selected or late bundle is refused and no bundle can be tried twice against the same key. It checks
   that every value fits before writing any: a half-copied set is worse than none. **A copy only adds**: a name it
   already holds is never written, and the answer says which names were `imported` (new here, filed at `filedAt`) and
   which were `kept`.

Both ends write the **same import id** to their security log — `secrets.used` (`clone-export`) on the
sending machine and `secrets.changed` (`clone-import`) on the receiving one — with the names, never a
value. The receiving one records the names it actually `imported`, not the ones it kept. The three wire shapes are `packages/protocol/src/lib/secret-clone.ts`; the two halves are
`SecretImportService` and `SecretExportService` in `packages/daemon/src/lib/secrets/clone.ts`.

**The export is the sixth vault holder**, and it keeps the rule the other five keep: it returns nothing
a caller of that daemon can open. A sealed bundle is not a secret value in this document's sense — no
route, command or API still returns one, and `SecretDirectory` still has no getter.

**The download-link key file is the seventh vault holder.** `link-keys.json` seals each public link's key
(AES-256-GCM under the vault's own `FileSecretKey`, AAD `catalog-link:<linkId>`) so the owner can Copy the link
again ([registry.md](registry.md#the-daemon-3f-4)). It keeps the rule: it is not a secret _value_ of the vault, no
route returns a key but the owner's own Copy answer for their own public link, a one-time link's key is never
written, and the file is 0600. A ferret is refused Copy. `links.json`, the audit and every list answer hold no key,
URL or fetch token. `links.json` DOES hold each link's bundle id (the store names a link by it, so a link cannot be
turned off without it): it is an address, not a secret, and opens nothing without the key `k`. The audit and the list
answers carry no bundle id. A lost vault key (`secrets.key`), or an entry that does not authenticate under it, makes
Copy answer `500 links_store_damaged`; an entry that was never kept answers `link_not_live`. Either way the link itself
still works for anyone who holds the URL.

### Accounts travel in the same copy

**Copying accounts to another machine (W4-4b; the design is `ferretry-secrets.pages.dev/accounts`, "Copy to another machine").** The
secret copy above carries an optional **accounts part**. It is the same exchange: one import, one key pair, one import id in both
security logs. Nothing is a second protocol. **It is not the same passkey, though: a copy that carries accounts hands the other machine
every account value (and, ticked, the 2FA seeds), so it follows the owner's rules for reveal and export — a passkey on EACH machine,
bound to exactly what travels, from a person's own paired device, with no build and no caller skipping it.** [Two passkeys](#two-passkeys-for-a-copy-of-accounts) below.

| An account's…                                                                                                | Travels?                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name, kind, username, password, tags, favourite                                                              | **Yes.**                                                                                                                                                                                  |
| Where it signs in: **sites and their match width** (a terminal place names this machine, so it stays behind) | **Yes.**                                                                                                                                                                                  |
| Extra fields, the note (private or plain)                                                                    | **Yes.**                                                                                                                                                                                  |
| **Recovery codes** not yet crossed off                                                                       | **Yes — with a line:** crossing one off on one machine does **not** cross it off on the other. Codes already used are left behind.                                                        |
| 2FA keys: label and facts (phone ending, email, app)                                                         | **Yes.**                                                                                                                                                                                  |
| A 2FA **seed** (Ferretry makes the codes)                                                                    | **Only if its own tick is on.** A seed on two machines doubles where codes are made, so it is a separate, unticked choice; with it off the key arrives as one the owner holds.            |
| The account switch                                                                                           | **No.** The account arrives **Ask first**.                                                                                                                                                |
| A sign-in's recipe and the form pins it learned, how a sign-in goes (a provider link), observed facts        | **No.** They are learned again here.                                                                                                                                                      |
| Password history, the use log, "keep apart" links, which browser profile a sign-in lives in                  | **No.**                                                                                                                                                                                   |
| An **SSH key account** (its private key and servers)                                                         | **Never. The copy is refused by name**: "DEPLOY is an SSH key account: a private key never leaves the machine that holds it, so nothing was copied." Make a new key on the other machine. |
| A **Git account** (its token and project keys, shown in Accounts and kept by Git accounts)                   | **Never, and it cannot be named**: it is not an account of this store. A request that names one is refused 400 in words that say it is connected again on the other machine.              |

**How it is built (`secrets.clone-parts`).** The Vault declares the hook and never imports Accounts; Accounts is the only taker. On the
source the Vault hands Accounts a **sealer bound to that one import** — it can seal to the target's key and cannot open anything, and
it works once. Accounts opens the picked accounts inside its own holder and returns **ciphertext only**; the browser that carries the
bundle sees nothing else. The part is sealed under its own key, expanded from the bundle key, and both ends authenticate the
header that names the handles and the seeds flag, so a part cannot be added, dropped, retargeted or turned into a seed copy in
transit. On the target the Vault opens the part once, inside the import's one-time open, and Accounts files it.

**A private key never travels, silently or otherwise.** Picking an SSH key account (or any account that holds an SSH key) refuses the WHOLE
copy on the source, by the account's handle and with one true sentence, before any value is opened or sealed; and a bundle that carries one
is refused by the target the same way, whoever sealed it, with nothing filed. A Git account's token and keys stay sealed where Git accounts keeps
them; it is not an account handle here, so a copy cannot name it.

**Create-only.** An account is never overwritten. One the target held **before this import** at the same site and the same username
is **skipped, untouched, and listed** in the answer (`accounts.skipped`, with the handle it is held under). Two accounts of the same
copy are never compared with each other, so two picked accounts at one site with the same username both arrive, and **an account with
no username matches nothing** (two missing usernames are not a match). A handle already taken by a different account gets a free one
(`GITHUB_2`). All accounts are filed in one all-or-nothing change, **before** the secrets, after the secrets were checked to fit, so a
refusal by Accounts or by a full store leaves the machine untouched. Every filed account has no switch entry, so it reads **Ask first**.

**A copy that stops part-way says so.** The accounts are filed first, so a failure after them leaves the machine with the accounts and
without some secrets. **Any** error from the secrets write at that point — a `SecretStoreError`, a raw `ENOSPC` / `EIO` / `EROFS` out of the atomic
write, the kernel's damaged-store error — becomes `copy_incomplete`, and the import stays spent. The answer:

- names every account filed, by the handle it has **here**, and the skipped ones as skipped (with the handle they are held under);
- uses fixed words for any error that is not a `SecretStoreError` ("the secret store could not be written") and **never its message**, which
  can hold a path, in an answer, a log or a record;
- does not say flatly that the secrets were not filed: the atomic write renames first and syncs the folder second, so an error can arrive
  after the new file is in place. The names are **read back**, and the answer says which are held now and which are not; if the read
  fails too it says the secrets **could not be confirmed**;
- tells the person the next step: **make a new copy of the secrets only, and do not copy the accounts again.** A new import of the secrets
  alone completes the copy (a create-only write: a secret that did land comes back as `kept`). Sending the accounts again never overwrites
  one, but an account with no username, or no site, arrives again as `NAME_2`.

An error from the **accounts** write that is not Accounts' own refusal has the same doubt, since Accounts write atomically too. It is answered
by name as **not confirmed** ("Check Accounts on this machine to see which of them are here"), with no secret filed, and recorded.

**What the security log says of it.** One row per filed account, by handle, outcome `succeeded` exactly as in a full copy. One summary row
under the import id, **also `succeeded`** with `incomplete: true`, the counts (`accounts` filed, `secrets` held, `secretsNotConfirmed`,
`accountsNotConfirmed`) and as many whole secret names as fit (`held`, `notConfirmed`, `unconfirmedAccounts`, then `+N`). A `failed` row would
be false for the accounts that are filed and would be folded away by Gate (failed rows of one kind from one actor within 60 seconds fold
whatever their subject), taking the accounts and the import id with it; a `succeeded` row of this kind folds only with an identical one.

**The signed offer.** The accounts part rides on the same version and the same signed offer as the secrets: the offer binds the
source machine and the secret names, and the source seals once per offer, exactly as for secrets. A copy of accounts alone opens its import
with no names (the list may be empty). The account handles and the seeds flag are **not** in the signed offer: they are in the bundle's
authenticated header, chosen on the source behind a passkey that is bound to them (the next section). A bundle with an accounts part on a machine whose Accounts is off is refused
whole (`accounts_unavailable`), nothing filed.

**Who and what is recorded.** A ferret can neither start nor answer a copy. Both machines record the import id, the other machine's
id, the **handles** of the accounts, and counts — never a value. The target's log names the source from the bundle: that is **claimed,
not proved** (the bundle is not signed by the source's identity).

### Two passkeys for a copy of accounts

- **On the source: `copy-accounts`, asked of EVERY caller.** The proof is claimed before anything is sealed and is bound to
  `cpa_` and the whole SHA-256 (64 hex digits) of **the import id, the target's whole daemon id, the offer's public key, the secret names,
  the account handles and whether 2FA seeds go**, all read from the one offer that verified (its signature, that its key hashes to the
  id it names, its expiry, that it is not this machine and that it was opened for this machine and these names) and from the exact
  request the daemon then seals. A proof for another list, for "no seeds", for another machine or for another offer pays for nothing
  else; one proof, one use. The prompt names the target (its daemon id, in full, to compare with the fingerprint that machine
  shows), the number of accounts and secrets, and "with 2FA codes" or "without 2FA codes". It never shows a value, and it never shows
  a name the caller supplied.
- **Who may ask.** Only a **governed paired device** holding **both `secrets.configure` and `fleet.configure`**, checked as a reveal
  or an export is. The host's admin token over loopback (which every ferret holds) is refused, a device short of either grant is refused,
  and a test or preview build does not skip the passkey. A copy of secrets alone is unchanged: `clone-secrets`.
- **On the target: `import-accounts`, asked of EVERY caller.** Filing accounts and seeds needs the target's own passkey, claimed
  **before the import is spent** and bound to the import id, the account handles in the bundle's authenticated header and the seeds
  flag. A refused or cancelled passkey leaves the import usable until it expires. The source's passkey proves nothing here, since anyone can
  seal a bundle of their own to an offer's public key. The admin token on the target is refused in words that say to finish from the app.

**What a copy of accounts does not change on the way.** An **archived** account arrives **active** (Ask first), and an account the
source set to **Never** arrives **Ask first** too: both are looser than on the source. Neither a recipe nor the switch travels.

**Declared gaps.** The panel is built ([The copy panel](#the-copy-panel)); no `fy` verb drives a copy (a follow-up, not a
promise; the accounts part is `accounts: { ids, seeds }` in the body of `POST /v1/secrets/exports/:importId`, `names` may be
empty). **This machine cannot know which machines you paired.** The source daemon holds no record of the other machine's identity
(paired devices are browsers; a worker machine dials in; only your device pins daemon fingerprints), so it cannot refuse an offer from
an identity somebody made up. The proof is **your passkey approval of the fingerprint shown**; the app must therefore offer only
machines this device has pinned, with their name beside the fingerprint: the panel lists only the machines this device
has paired, by name, and keeps the id each passkey prompt shows in the details of its own press. A sign-in's way of signing in (a "via Google" link) and the browser profile a sign-in lives in are not carried.

### Who may do it

All three routes are `secrets` / `configure` ([grants.md](grants.md)), so a device switched off on that
axis can do none of them. On top of that, **sealing for another machine wants a passkey proved for that
act alone, every time** — an unlocked device is asked again, whatever `stepUpOnActions` says, exactly
like adding a device (`clone-secrets` in `STEP_UP_ACTS`; owner decision 2026-10-20: "require the passkey
again"). The owner at the machine — `fy` with the host's admin token — is not asked, as everywhere. **That is for a copy of secrets.
A copy that carries accounts is the stricter `copy-accounts` on the source and `import-accounts` on the target, asked of every caller
(the machine's own admin token included, which is therefore refused), from a device holding `secrets.configure` and `fleet.configure`:
[Two passkeys](#two-passkeys-for-a-copy-of-accounts).**

### What it protects against, and what it does not

- **A value in the browser, a relay, a log or a screen.** The browser carries ciphertext under a key it
  never sees; a relay in the path sees less than that.
- **A bundle used twice, used late, or used somewhere else.** Single use, five minutes, and bound to one
  import on one machine.
- **A copy nobody meant.** A passkey on the sending machine for each copy, and a record on both ends.

It does NOT protect against:

- **A compromised sending daemon.** It holds the values; it can send them anywhere. That was already
  game over.
- **A device that may confirm the copy, choosing where it goes (secrets).** The sending machine proves only that
  whoever holds the identity key the offer's daemon id fingerprints asked for these values — not that
  the identity is a machine **you** own. A device that can pass this passkey could hand the sender an
  offer from an identity of its own. (A copy of **accounts** is different: accounts have no such door, so the passkey is bound to the
  target the owner is shown. See the gap below.) That device already holds `secrets` on the sending machine and could
  run `fy secret use --with KEY -- sh -c 'echo $KEY'`, so this opens no new door; the receiving daemon id is in
  the bundle and the import id in both security logs.
- **The receiving machine.** Once copied, a secret is that machine's, under that machine's threat model.

### A proxy's sign-in on a worker machine: a declared gap

A browser identity placed on a worker machine (`machine:` in `browsers.yaml`, [browser-mode.md](browser-mode.md#an-identity-on-a-worker-machine))
that goes through a proxy with a user name and password needs that sign-in ON the worker, because the relay that answers the proxy's challenge
runs there and Chrome never holds it. So this is a **copy of a secret to another machine**, and it is allowed only with all of:

1. **Only after the owner placed the identity on that worker.** Putting an identity on a machine is a loosening held for the owner's passkey;
   until it is confirmed the identity stays where it was. The sign-in is sent on no other trigger than a launch of that identity there.
2. **Only to that worker's device id.** A worker's name is text it chose, so a launch that carries the sign-in reaches only the worker whose
   device id is `machine:`; a name is refused with a sentence that says so. It rides the end-to-end session to that worker's device key and nothing else.
3. **On the worker, memory only, inside the proxy relay.** It arrives on the browser program's stdin, never an argument, an environment
   variable, a file or a log line; the program's whole state dies with it when the link drops or the browser ends. **It also leaves when
   the identity does:** when `browsers.yaml` (the version in effect, so a held edit counts for nothing) moves an identity off its worker, changes its
   machine or its proxy, or removes it, the daemon closes that identity's browser over the link and its pages end with a sentence.
4. **Recorded before it is sent, by names and ids.** `browser.proxy-credential.sent` carries the identity name and the worker's device id and
   has no field for a value; if it cannot be written, nothing is sent.
5. **The residual, stated plainly:** on the worker the value lives in the memory of a process of the same user the worker's ferrets run as,
   so a same-user process there could read it, as with "In every terminal". The worker machine is inside this trust.

A proxy that answers with a challenge (Digest, NTLM) could be answered daemon-side and not sent at all; Basic cannot. That is not built.

**What the owner types into a remote page crosses too.** A page of an identity on a worker runs on the worker, so a value the owner
types into it (`browser_request_input`, `secure_paste`) must reach that machine to be typed. It travels the same way (only to the
worker whose device id `machine:` names, inside the end-to-end session, never written to the worker's disk by Ferretry) and carries the same
residual: on the worker it passes through the memory of a process of the same user the worker's ferrets run as, and a same-user process
there could read it. Putting an identity on a worker is putting the pages the owner types into on that machine.

Who the secret goes to: the owner names the worker (by name or id); the daemon resolves it once and sends only to that worker's PROVED device id. Details: [remotes.md](remotes.md).

## Speed-up keys: the fifth holder

Settings › This machine › **Speed-ups** takes four optional keys, stored here like any other secret:
`JEV_API_KEY` (the Warden's triage guard), `GROQ_API_KEY` or `CEREBRAS_API_KEY` (cleaning up a
dictated transcript after it has been recognised — the provider gets text, never audio; see
[`docs/voice.md`](voice.md) for where the audio itself goes), and `ELEVENLABS_API_KEY` (an optional reply voice: it
receives the text of a ferret's spoken lines, placed as `xi-api-key`, and its JSON-only answer carries the audio as base64 so the
holder is not widened for raw audio; [voice.md](voice.md#elevenlabs-as-the-reply-voice-unit-10)). Create shares the same key name
for its voiceovers. The daemon
spends them itself, on the operator's account, through ONE holder:
`OutboundProviderAuthorizer.send(secretName, hostAllowlist, request)` in `lib/speedups/authorizer.ts`.

- It puts the ONE named secret on ONE outbound request as a header (`authorization: Bearer …` unless a
  provider says otherwise) and answers only what came back: a status, a parsed reply, or a refusal.
  No branch returns the request it built.
- The URL must be `https:` (or `http:` to this machine) and its host must be one the caller listed for that secret, compared exactly,
  or **nothing is sent** — a Groq key can only ever reach `api.groq.com`. Each provider's hosts are
  written in `lib/speedups/catalog.ts`, so a new destination is a reviewed edit, not a URL in a config file.
- A request that already carries the credential header is refused, so the only credential on the wire
  is the one the holder placed.
- A reply that contains the key (a debugging proxy echoing headers, say) is reported as unreadable rather
  than handed to a caller that may render it.
- A damaged vault is reported as damaged, never as "no key".

The dictation clean-up (`POST /v1/stt/enhance`), the Jev guard, the Speed-ups **Test**
(`POST /v1/speedups/:provider/test`) and an environment login's **Test**
(`POST /v1/fleet/credentials/:id/test`, [provider-presets.md](provider-presets.md)) and an environment login's
**provider quota read** ([provider-quotas.md](provider-quotas.md)) all go through it; none of them is handed
a value. A quota read sends the login's key only to its own provider's quota endpoint, fixed in code. A login Test may reach only a host the login itself sends that key to,
or one a built-in preset names, and plain `http:` only to this machine (a LiteLLM proxy on localhost). The status read,
`GET /v1/speedups`, says whether each key is **set** from the store's listing of names — it never opens
the vault. Both routes are governed as `secrets.use`, and a Test is in the security log as
`secrets.used` with the secret's name.

What it does NOT protect against: the provider. A key you hand Groq is a key Groq can bill, and the text
the daemon sends (a transcript, or the Warden's redacted snapshot) is text that provider receives — the
Speed-ups screen says what leaves the machine for each one.

## A plugin's own key, placed by the kernel

In 5.0 a plugin that only ever spends a key on an HTTP request asks the kernel to place it:
`kernel.secrets.send(name, request, placement?)` (`packages/core/kernel/host/secrets.ts`). The Warden's Jev guard is
the first caller. It is the holder above with the same rules, held by the kernel. The plugin never holds the value.

- **The name passes `kernel.secrets.resolve`'s rule, in that order.** It is in the plugin's manifest `secrets`. The
  plugin's OWN configuration in effect names it as `${secret:NAME}`. The Vault knows it. A plugin can never put another
  plugin's secret on a request, because its config would have to name it, and adding a reference is held for the owner.
- **Only to an exactly declared host.** The URL must be `https:`, or `http:` to this machine. Its host must be a plain
  host entry of the plugin's `permissions.network`. A wildcard, `'*'`, an installed-item entry or a resolver entry lets
  no key out. The request goes through the plugin's own `kernel.fetch` guard, so a redirect is answered, never followed.
- **Read once.** The request and the placement are parsed once into plain data, and only that copy is checked and
  sent. A getter cannot show the check one host and the send another.
- **The plugin cannot place a credential itself.** A request that already carries the placement header is refused.
- **Facts only come back.** The answer is a 2xx reply's parsed JSON, a status, `timeout`, `network`, `too_large`,
  `unreadable`, `vault_damaged` or a refusal. A reply that echoes the value is `unreadable`. A thrown error becomes a
  kind, so its message never leaves. The Vault is asked last, after every other check.
- **Logged by name and host only.** The plugin's own log says so, and so does the security log: a `secrets.used`
  entry names the secret, the plugin, the host and the outcome's kind, never a value ([audit.md](audit.md)).

The Warden names its key in `warden.yaml`, as the owner writes it:

```yaml
jev:
  key: ${secret:JEV_API_KEY}
```

`jev.key` takes only that one reference. An agent's write that adds it is held for the owner, like any new secret
reference. Without it the guard answers `not_set` and nothing leaves the machine. It is not a setting: a settings
save never writes it and keeps the line as it is.

The settings panel says which of these a key is in. **Key set** means it is stored and `warden.yaml` names it. **Key not
named** means it is stored but `warden.yaml` has no `jev.key` line, so nothing is sent; the panel offers **Use stored
key**, which writes that one reference (`POST /v1/warden/jev-key`, no body, no value) as the caller's own act: in effect
when the caller is the owner, otherwise held for the owner and shown as "Waiting for your approval". The settings read
says only `jevKey: named | not_named`.

**The decision API is the same key, named once.** Work's watches ask the Warden's decision port ([config-files.md](config-files.md#the-decision-api))
a yes/no question when their fixed rules leave a doubt. It spends the same `JEV_API_KEY` on the same host, and the key is
named in one place only, `jev.key`. The port has its own switch:

```yaml
jev:
  key: ${secret:JEV_API_KEY} # names the key (and lets the triage guard spend it)
decisionApi:
  enabled: true # lets the decision port spend it
```

The port needs both lines; without either it answers "no answer" and nothing leaves the machine. `decisionApi` has no key
line, so switching the port on never names the key for the triage guard, and naming the key never switches the port on.
Turning it on, aiming it at another address,
asking another model, answering at a lower confidence and allowing more asks an hour are each held for the owner. The
reading is masked by the Vault before it is sent, and the caller never sees the key.

### A family of names: `permissions.secretPrefixes`

A plugin whose secrets are many and named by the owner (Proxies: one pair per proxy) declares a prefix, `secretPrefixes:
['PROXY_']`, instead of a list. `kernel.secrets.resolve` and `send` then accept an upper-case name LONGER than the
prefix, and nothing more: the plugin's own configuration in effect must still name it as `${secret:NAME}`, the owner must
have confirmed that reference, and the Vault must know it, in that order. `GITHUB_TOKEN`, the bare prefix and a plugin
without the declaration are refused as before. A malformed prefix widens nothing. The Vault's reach for a plugin
(`allowedSecretNames`) is unchanged. Vault names are one machine-wide namespace: an unrelated secret the owner already
keeps under the prefix can be resolved by that plugin once a confirmed reference in its own file names it, and the owner's
confirmation of that reference is the check. See [proxies.md](proxies.md).

## A secret a plugin minted, placed on its request by the Vault

A plugin that FILES a secret itself (MCP's sign-in access tokens, `permissions.mintedSecrets`) has no configuration that
names it, so `kernel.secrets.resolve` and `send` refuse it as they refuse anything undeclared, and **no pattern of
names turns a plugin into a reader**. What the plugin gets instead is a Vault operation:
`vault.fetchMinted(name, request, placement?)` (non-core needers only). The Vault puts the value on ONE request and
answers a SANITIZED reply, so the plugin never holds it.

- **Only a value the plugin wrote.** The Vault's own mint ledger (`state/vault/mints.json`, ids and a per-write nonce,
  never a value) records the plugin and the identity of its write whenever a plugin `put`s. A secret the owner put under a
  matching name, one the owner replaced afterwards, one another plugin minted, and one a manifest only declares are all
  refused and nothing is sent. A ledger that cannot be read refuses. **Authorization and value are one entry**: the Vault
  opens the ciphertext entry ONCE (`SecretVault.openEntry`), checks THAT entry's write identity against the ledger and
  sends exactly that entry's value. What a write that lands between the steps does: **it can never make the call send
  the replacement.** A write by the owner or by another plugin made BEFORE the Vault opens the entry refuses the call
  (the ledger no longer names that write); one that lands AFTER the open cannot change what is sent, and the call may
  still send the value the plugin itself minted (the previous snapshot), which is not a replacement and not a leak. This is
  snapshot semantics, not immediate revocation of an exchange already started.
- **Only to a host the plugin's own `network` allows**, `https:` or `http:` to this machine, no userinfo. A request that
  already carries the placement header, or a `Host` header, is refused (as `kernel.secrets.send`). A redirect is
  answered, never followed. The request asks for an unencoded reply (`accept-encoding: identity`).
- **The reply is built inside the Vault**, the holder of what was sent, never a raw `Response`: the status, a
  `statusText`, an ALLOWLIST of headers (`content-type`, `mcp-session-id`, `mcp-protocol-version`, `www-authenticate`,
  `retry-after`; everything else stays in the Vault) and a body. **The Vault does not list spellings; it decodes, checks
  and drops** (`contract/echo-mask.ts`), against the value AS SENT (and the whole header value it travelled in):
  1. **Only a body the Vault can parse is returned**: JSON (`application/json`, `+json`, UTF-8), or an event stream whose
     `data` is parsed the same way. HTML, XML, plain text, NDJSON, binary and compressed bodies are DROPPED with
     "The server’s answer is not JSON, so the Vault could not check it for the sign-in and kept it." (or the compressed /
     not-valid-text / not-valid-JSON sentence). The body is read whole and parsed whole, so a value split across network
     chunks is found.
  2. **Every string is walked, keys and values, and each is read in every form the Vault can decode**: as it is, repeatedly
     URI-decoded (partial and mixed-case `%xX` too, `+` as a space), HTML-entity decoded (`&#x..;`, `&#..;`, the named ASCII
     ones), backslash-unescaped, hex runs decoded (either case), base64 / base64url runs decoded with whitespace folded
     away (at every alignment), and NFKC-folded; the forms are decoded further, to a bound. Each form is compared
     lower-cased with whitespace removed. If ANY form holds the value, the WHOLE string is replaced by `[redacted]`. A JSON
     number is checked as its digits.
  3. **`statusText` and every kept header value get the same check**, a string at a time (a string the check cannot
     finish is replaced). An event's `event` and `id` are checked the same way, `retry` is kept only as digits, and a
     comment or any other field is dropped. A `data` that is not JSON (an older transport's endpoint path) is checked as one
     string.
  4. **It fails closed**: a body that is not parseable, or past a bound (`maxBodyBytes`, 1 MiB by default, 4 MiB at most;
     200 000 values; 64 levels of nesting; 1 024 decoded forms and 64 MiB of decoding work for one string) is dropped
     with a sentence saying so, never clipped. The check uses the value AS SENT, so an owner replacing the secret while
     the reply is in flight changes nothing. The reply is still a stranger's text: a caller scrubs it with the redactor
     like any server's words before it keeps or shows it (a second layer, not the first).
- **Declared GAP: a check's `PATH` and stored-secret variables.** A check fills `${VAR}` from the runtime's PLAIN launch
  variables and the machine's home; `PATH` is not among them (the kernel offers no plugin the daemon's `PATH`, by design),
  and a variable held in a stored secret is named, not filled. Closing it takes (1) a kernel `paths` offer that answers a
  `which`-permitted plugin the inherited `PATH` (a doctrine decision, since it widens what plugins read), and (2) a
  Vault operation that fills such a template INSIDE the Vault for one check child's argv, URL or header (the child
  environment already takes `${secret:NAME}`; argv, URL and header do not), with the runtime publishing the variable to
  secret-name mapping. Neither is a small additive offer, so neither is built here.
- **Declared GAPs.** The check is "decode and look", not a proof. **A value split across TWO JSON strings** (or two
  events) is not found, because no one string holds it. A cipher, a reversal, a hash, or any form none of the decoders
  above produces is not found. A value shorter than four characters is searched for only as it is, never in a decoded form.
  A string that reads as the value is replaced whole, so an ordinary field that happens to contain it is lost too (a
  server that reflects the token into its own name has that name replaced, and a check says so). A large binary blob
  inside JSON can pass a bound and drop the whole body. The Vault keeps the status and the allowlisted headers of a
  dropped body.

## The one exception: a running ferret gets its own renewed MCP token

Besides [the owner’s reveal and export](#the-owners-reveal-and-export), there are **two token-renewal exceptions**, each a running ferret getting back its OWN renewed token, and each narrow in four ways at once; besides those two routes there is **one bus command** that carries a token, which is not a route and returns nothing to a caller ([below](#the-third-exception-a-different-shape-the-daemon-hands-a-servers-token-to-its-wrapper-in-this-machines-tail-host)). The first is MCP's:
`POST /v1/ferrets/:ferretId/mcp/token` (MCP, [mcp-oauth.md](mcp-oauth.md#a-ferret-that-outlives-its-token)) hands a RUNNING
Claude ferret the renewed access token of an MCP server its own launch already holds, so Claude's `headersHelper`
(`fy mcp token <VARIABLE>`) can keep a ferret that outlives a twelve-hour token working.

- **Self only.** The handler requires the caller's credential to be the SESSION credential of the ferret the path names.
  The admin token (with or without a session header), a paired device, the warden and every other ferret get 403
  `not_this_ferret`; the route is also governed as `secrets.use` and `secrets` is a capability a narrowed caller may lack.
- **Only what its own launch holds.** The variable must match `^FY_MCP_[A-Z0-9_]+_TOKEN$` (a variable NAME, never a secret
  name) and be one this ferret's launch binds now (its runtime's profile and its folder's project): otherwise 404
  `not_this_ferrets_server`. The route cannot be pointed at a secret the launch did not already put in the ferret's environment, so
  it adds nothing beyond the documented GAP ([mcp-oauth.md](mcp-oauth.md#what-this-does-not-protect-against): an agent
  can read its own environment). It extends that boundary in time (the renewed token), not in kind.
- **The same getter feeds a server's wrapper, and moves the token out of the ferret.** A signed-in streamable-HTTP server no
  longer reaches a ferret as a variable and a header at all: the daemon reads the token through this getter and sends it on
  the stdin of that server's [wrapper](mcp-oauth.md#one-wrapper-per-server), a process of its own that holds it in memory
  and adds it to each call. The route above then answers only for the servers that have no wrapper (a legacy `/sse`
  address, a project server).
- **One Vault operation, for what the caller itself wrote.** The Vault has no general getter and none may be added.
  `MintedValueReader.mintedValue(name)` is the single exception: it is not a member of `VaultApi` at all
  (read through `mintedValueOf`) and exists only for a plugin whose manifest declares
  `permissions.revealMinted`, which only MCP and the ChatGPT sign-in may declare. The kernel enforces that at boot, from the manifest alone and before
  the plugin builds, so it holds whether the other plugin needs the Vault, only uses it (optional) or names no Vault at all:
  any such plugin is marked failed, naming the permission (the Vault builds a port only for a plugin that asks for one, so
  it could not be the place that refuses the optional and absent cases). The getter itself reads only what MCP's own ledger entries say MCP wrote. It answers only a name the plugin's `mintedSecrets` covers, and only when the Vault's own mint ledger says THAT plugin wrote the
  current value of (the same word `fetchMinted` takes, [above](#a-secret-a-plugin-minted-placed-on-its-request-by-the-vault)).
  An owner's value, another plugin's, one replaced since and a name merely declared answer nothing; a plugin without the
  permission, and the core, are handed no such method. It gives MCP back a token MCP itself received from the provider and
  put, so it reveals nothing MCP did not hold when it minted it.
- **`noStore`, audited by name.** The answer is never cached; the security log records `secrets.used` `mcp-token` with the
  ferret and the variable NAME, never the token. Tests:
  `packages/core/vault/tests/unit/daemon/minted-value.test.ts` (the getter's reach), `packages/core/kernel/tests/integration/host/reveal-minted.test.ts` (a real `bootHost`: refused with the Vault required, optional and absent), `packages/plugins/mcp/tests/unit/ferret-token.test.ts`
  and `packages/plugins/mcp/tests/integration/ferret-token-e2e.test.ts` (the real `claude` runs the helper and the server sees a fresh
  token after each rotation; another ferret, the owner and a ferret without the server get nothing).

Declared GAP: **Codex has no helper hook**, so a Codex ferret's token is its launch-time one.

### The second exception, same shape: a running ferret gets its own renewed ChatGPT access token

The `chatgpt` login ([chatgpt-sign-in.md](chatgpt-sign-in.md)) gives a Ferretry-harness ferret an access token that lives ONE
hour, resolved once at launch into `OPENAI_API_KEY`. So `POST /v1/ferrets/:ferretId/chatgpt/token` (the `chatgpt-signin`
plugin) hands that RUNNING ferret the renewed token of the ChatGPT login its own runtime spends, and it is narrow in the same
four ways: **self only** (its own session credential; the admin token, a device, the warden and every other ferret get 403
`not_this_ferret`; also governed as `secrets.use`); **only what its own launch holds** (the variable must be `OPENAI_API_KEY`
and the ferret's runtime must spend a held ChatGPT login, else 404 `not_this_ferrets_login`; the route names no secret);
**one Vault operation** (`MintedValueReader.mintedValue` for a secret THIS plugin minted, read through `mintedValueOf`;
`permissions.revealMinted` is declarable by exactly `mcp` and `chatgpt-signin`, enforced at boot); **`noStore`, audited by
name** (`secrets.used`, never the token) and rate-limited per ferret. The refresh token never leaves the plugin's sealed
document. What it does NOT protect against is the same GAP: an agent can read its own environment and this token; it lives one
hour and is good only for plan usage on `api.openai.com/v1`. Tests:
`packages/plugins/chatgpt-signin/tests/unit/routes-and-kind.test.ts` and
`packages/core/kernel/tests/integration/host/reveal-minted.test.ts`.

### The third exception, a different shape: the daemon hands a server's token to its wrapper in this machine's Tail host

An MCP server that needs OAuth is reached through a **wrapper** that holds the server's token in memory and adds it to every call
([mcp-oauth.md](mcp-oauth.md)). The wrapper runs in the **Tail host** (FT-22), so the daemon's `token` command crosses the process bus
to it: the one place a secret value travels on the bus, which otherwise carries none (bus rule 8). It is not a route and returns
nothing to a caller; it is narrow in these ways at once:

- **Only this machine's own Tail host.** A token goes only to the host the daemon itself launched (same user, same machine). A host
  that runs on ANOTHER machine, linked to this daemon, is refused in words BEFORE anything is sent (the daemon's launcher refuses at
  start and again where the token would leave), until the OWNER says yes; and a host that runs linked refuses `mcp.wrapper.send` of a
  token itself. Two locks, each on its own side.
- **Only the daemon, only the MCP plugin.** The host's `mcp.wrapper.*` methods answer the daemon of that host asking as the `mcp`
  plugin, nobody else. The plugin reaches the host through a peer confined to names that start `mcp.` (`tail.joins`), so it cannot call
  anything of the tails'.
- **In memory only, for as long as its wrapper runs.** The token sits in the host's bounded queue until it is written to the wrapper's
  stdin, and is dropped when the wrapper is killed, exits or the host stops. Never in an argument, an environment, a log, an error, an
  event, a crash report or any saved form: an invented token is proved absent from every answer, event and line (unit tests below).
- **A wrapper ends with its host.** Its stdin closes with the host's, and it leaves when stdin closes, however the host ended.
- **Two places a wrapper can run, one rule.** The daemon chooses at every start: the Tail host when it is up, otherwise its own
  launcher (the wrapper is then the daemon's child, with a sealed environment and the token on its stdin, as before). A wrapper lives
  out its life where it started. In both, the token is on the wrapper's stdin and nowhere else.
- **A sign-out ENDS the wrapper.** It is killed and waited for (the host's word that it is gone, or the host going away) before a new
  one starts without a token, and a token that was being fetched for the old sign-in is dropped, not handed to the new wrapper. If
  the old one cannot be confirmed gone in 5 s the sign-out answer says so and the ending is retried until it is.
- **A kill is not an exit.** A launcher's `exited` settles with an exit code when the process is gone (the host's exit event, or the host
  itself gone), and a replacement waits for it. After 5 s with no word from the host it settles with `'unconfirmed'` ("I do not know"),
  a line says so, and the host is told again and again; a sign-out then answers that the old wrapper was not confirmed ended, and the
  new wrapper may start **beside a hung old one** (it holds no token: only the store's "sign in again").
- **Where the token is, besides the wrapper:** a request that carries it is also held by the bus's own in-flight buffers (the engine's
  pending request and the framed transport's write buffer) until the answer or the close. Those are in this process or its child, the
  same user's memory, and are released at settlement; the answer carries no secret (it is `null` or a fixed sentence), so replaying an
  answer repeats nothing sensitive.

What this does NOT protect against: a process of the same user on this machine that can read the Tail host's or the wrapper's memory
(`/proc/<pid>/mem`, a debugger) holds the token while it lives, as it could hold the daemon's; a core dump of the daemon, the host or the
wrapper (the operating system writes it, not Ferretry) can hold it too. "Never in a crash report" is said only of the reports Ferretry
writes itself. A host on another machine is refused today, and runs no wrapper at all (a linked host builds no plugin service); the owner's yes to send a token there is a later change, not built. Tests:
`packages/plugins/mcp/tests/unit/tail-wrapper-host.test.ts`, `packages/plugins/mcp/tests/unit/tail-link-wrapper.test.ts` and
`packages/plugins/mcp/tests/integration/tail-wrapper-child.test.ts`.

## In every terminal: a secret you mark is in every terminal and job

Design: Secrets › Scopes › Three ways in, #3 (the owner's words: "all terminals and process should contain it"). This is the
**least safe** of the three ways a secret reaches a program, and it is **off for every secret**.

- **What it is.** The owner marks one secret **In every terminal** (Settings › Secrets, a switch beside each secret; `PUT` and
  `DELETE /v1/secrets/:name/every-terminal`). Every terminal and every job Terminals opens **afterwards** (the owner's and a
  ferret's alike) carries that secret in its environment under its own name, like a line in a shell profile.
- **Say it plainly, on screen, beside the switch, on or off: "Every ferret can read these. They share your user."** Any
  process of the user can read another's environment (measured on this machine), and every ferret can type into or read any
  terminal. A marked secret is **not hidden from a ferret**; "use by name, never read" does not hold for it. Output that
  shows the value is still masked in a ferret's reads, as for any secret.
- **Who may turn it on.** Only the owner (`caller: person`; a ferret is refused 403). Turning it **on** loosens, so a governed
  device proves a passkey **for that act** (`loosen-config`, claimed before anything is written, one proof per act: `403
grant_step_up_required` otherwise) and the owner at the machine is asked nothing. Turning it **off** tightens and is free.
  Both are recorded as `secrets.changed` (the name, never a value).
- **What is kept.** The marked **names**, in `state/vault/every-terminal.json` (`0600`). Never a value, never inside the sealed
  store, never in `config/terminals.yaml` or any other file. Removing a secret removes its mark first. `terminals.yaml`'s own
  `environment` still refuses `${secret:…}` ("a secret reaches a command only through the secret store").
- **How a value reaches a shell.** At each terminal or job open the Vault opens the marked secrets **for that one open** and
  answers `NAME → value` to **Terminals alone** (`VaultApi.everyTerminalEnvironment`, handed only to `EVERY_TERMINAL_READER`;
  every other plugin and every core piece has no such member). Terminals puts them in that new tmux session's environment as
  `new-session -e NAME=value`, which the tmux adapter sends on stdin (`lib/tmux/script.ts`), so a value is in no process's argv.
  Nothing is cached. The security log gets one `secrets.used` record per secret given in an open (`action: every-terminal`,
  subject and `name` the secret's name, never a value).
- **Running terminals keep what they started with.** Turning a mark on or off, or changing the secret's value, reaches only
  the NEXT open; a terminal already running keeps the value it started with and is never rewritten.
- **A secret with limits never goes in every terminal.** A terminal is an unrestricted shell and it passes its environment to
  every program it runs, so a program limit cannot be kept once a value is in it, and a host limit is kept only for what the
  Vault itself sends. So a secret with **any** host or program limit (see [Per-secret limits](#per-secret-limits)), or whose limits
  file cannot be read, is never handed to a terminal. (a) Turning the mark **on** for such a secret is refused `409
every_terminal_limited` — "STRIPE_KEY has limits on which programs or sites may use it, so it can't go in every terminal; remove
  its limits first" — before the passkey is asked for, so no proof is spent. (b) A limit added to an **already marked** secret
  **pauses** the mark: limits are read afresh at every open, that open **skips** the secret (the terminal or job still opens, with
  the others), and the skip is said once by name in the security log: **one record per name** (`secrets.used`, subject the
  name, `action: every-terminal-paused`, `why: has limits`; never a value), so long names never overflow a field and no two
  names fold into one. It is said again only after the secret was last in effect. Settings shows the mark as "Paused: has
  limits"; turning the mark off still works as before. Removing the limits resumes the mark at the next open.
  **The limits are read again as the very last step** before the Vault hands the environment to Terminals (after the Vault read;
  nothing is awaited after it, and the success record `secrets.used` is written only for the names that final check delivered, so a
  withheld name has only its pause record for that open), and Terminals takes that snapshot as the last thing it waits on before asking tmux, so a
  limit saved while an open is in flight drops its secret. **GAP:** the instant between that answer and tmux creating the
  session (the tmux server's own setup can sit inside it) is not ordered against a limit write: if the owner saves a limit in that
  instant, the new shell can still start with the value. The next open honours the limit; running terminals never change.
- **A marked secret that cannot be had refuses the open.** If a marked secret is no longer held, the store or the marks file
  cannot be read, the name is one no shell may carry (`PATH`, `HOME`, `SHELL`, `FY_*`, `LD_*`, `DYLD_*`) or the value holds a
  NUL, the terminal or job is **not opened** and the sentence names the secret and never a value ("The secret X is marked "In
  every terminal" but the Vault no longer holds it, so this terminal was not opened. The owner can set it again or turn it off
  in Settings › Secrets."). It reaches an agent as a tool error and the app as `upstream_failed` (a job: 502). A marked secret
  wins a name `terminals.yaml`'s environment also sets; the machine proxy's environment (an agent's open) is added after both.
- **A damaged marks file never blocks the way back.** The refusal above stays (no terminal or job opens), and its sentence
  says what the owner can do: turn the marks off in Settings › Secrets, or remove `state/vault/every-terminal.json`. The
  listing still shows every secret (none marked, with a `marksProblem` note); deleting a secret does not read the marks
  (its mark is dropped best effort, and one left behind refuses by name); turning a mark off over an unreadable file
  writes a fresh empty one (clearing marks only tightens, so no passkey). `SecretsChanged` carries a generation number only.
- **Scope: the machine's.** A marked secret reaches every terminal and job of every project and ferret on the machine. The
  per-project and per-ferret scopes of the Scopes design are a separate piece (the scope seam, `secrets/w2-1-scope-seam`); until
  it lands there is one flat list and this mark is a machine-wide one. **GAP:** a marked secret cannot yet be limited to one
  project or ferret.
- **GAP: this is the third place a secret value leaves the Vault** (after the two [renewed-token exceptions](#the-one-exception-a-running-ferret-gets-its-own-renewed-mcp-token)):
  deliberately, to one plugin, only for what the owner marked, through a port member and never a route. It exists because the
  owner asked for exactly this and a shell cannot be handed a value any other way; the safer ways (use by name, through the
  machine) remain the default.

Tests: `packages/core/vault/tests/unit/daemon/every-terminal.test.ts` (who may mark, the passkey, the file holds names, Terminals
alone is handed it, a removed secret loses its mark, a secret with limits is refused and a limit added later pauses the mark), `packages/plugins/terminals/tests/unit/daemon/every-terminal-environment.test.ts`
(marked present in a new terminal and job, unmarked absent, a refused open, nothing written to a file) and
`packages/core/vault/tests/unit/app/secrets-surface.test.tsx` (the switch and its warning).

## Device-held speed-up keys

Settings › This device › **Speed-up keys** takes a Groq and/or a Cerebras key that lives in **one
browser** and is spent **by that browser**. With one saved, dictation clean-up goes straight from the
page to `api.groq.com` or `api.cerebras.ai` — no daemon on the path, because one more round trip
through a machine made clean-up slow (owner decision). **This is not the secret store above, and it
does not reach it.**

- **It never reaches a daemon or an agent.** The key is not sent to any machine, not synced, not copied
  by Copy settings, and not in any request a daemon sees. Agents run on daemons, so no agent can name
  it, `use` it or read it — `${secret:…}` and `fy secret use` know nothing about it.
- **Write-only in the page, too.** `lib/stt/speedup-keys.ts` has no getter: after Save the screen can
  say only "saved · ends with ••ab". The one place the value is decrypted is `send`, which puts it on
  ONE request whose URL the vault picks from the shared provider table
  (`@ferretry/protocol` `stt-cleanup.ts`), so a Groq key can only ever go to `api.groq.com`. That
  request carries no cookie, no referrer and no cache entry, and nothing logs it.
- **Encrypted at rest.** Each key is AES-GCM ciphertext under a wrapping key minted **non-extractable**
  and kept in IndexedDB as a `CryptoKey` object (like the [pairing key](pairing.md)). A copy of the
  profile's files, a backup, or the database restored into another browser yields ciphertext and a key
  reference nothing can open. The provider id is bound in as additional data, so a record moved into
  the other provider's slot fails to open.
- **The page's policy names the two hosts.** `connect-src` in `packages/pwa/public/_headers` lists
  exactly `https://api.groq.com` and `https://api.cerebras.ai`, and `scripts/validate/pages-config.sh`
  fails if that list and the provider table disagree.
- **The same decisions as the daemon.** The prompt, its fixed guard, how much conversation goes along
  (the machine's `voice.yaml` still decides), reasoning stripping and the kept-raw check are the
  shared `stt-cleanup` code both paths run ([voice.md](voice.md)).
- **Without one**, clean-up asks the daemon, which spends its own [speed-up key](#speed-up-keys-the-fifth-holder)
  if it has one; with neither, the raw words are kept and the review box says where to add a key.

What it does NOT protect against:

- **Code running in this page.** An XSS or a malicious deploy can spend the key while the tab is open
  — it cannot carry the wrapping key away, but it can call `send`. Same limit as the pairing key.
- **Anyone using this browser profile.** Whoever can open Ferretry in it can dictate on your key. A
  device you hand to somebody else should have its keys removed first (Remove on each key).
- **The provider.** As with the daemon's keys: Groq or Cerebras receives the recognised text, your word
  list and the conversation `voice.yaml` allows, and can bill the key. Never audio.
- **A browser that clears site data.** Clearing it deletes the key; the screen then says it is not
  saved, and you paste it again.

## Secrets the daemon files itself

A [remote MCP server signed in to from the PWA](mcp-oauth.md) leaves its tokens here, under names
derived from the component and its server (`MCP_<NAME>_<HASH>_ACCESS`). The ACCESS token is an ordinary
secret — listed by name, redacted, never returned — and, like every value a runtime is launched with,
readable by that runtime's agent. The refresh token and any client secret are NOT in this store: they
rest in a separate sealed document only the sign-in service reads, so `use` and `${secret:…}` cannot
reach them. **Sign out** deletes all of them.

## A harness sign-in file in a ferret's home

A Codex OAuth (or key) sign-in is not a vault secret either. Logins keeps the harness's own `auth.json` in its private
`credentials` root; when a ferret starts on that login, Logins mints a one-file _shared credential_ bound to Codex and
the kernel makes ONE symlink to it at `<the ferret's Codex home>/auth.json` (and Codex is launched with
`cli_auth_credentials_store="file"`). No plugin and not the daemon reads the file through that link: the child process
Codex reads it, and refreshes it in place, so the link keeps pointing at the one file. A login with no usable sign-in
refuses the start with one sentence, before any pane exists. The residual is the same-user one: the agent runs as the
same user and Codex's sandbox reads anywhere, so an agent's shell command can `cat` that file, exactly as in the old
account model. Codex takes the link back out of the ferret's home when the ferret stops or goes away, and out of every home
it linked when its login is removed, signed out or switched off (it also removes a file Codex wrote in the link's place,
which is a copy of the same sign-in). That ends the link; it does not hide it, because while the link is there the agent can
read it, and a copy an agent made for itself is not Codex's to find. Two declared gaps remain. Which ferret holds which login
is kept in memory, so after a daemon restart a revoked login clears nothing until each of its ferrets stops or is launched
again (a stop clears the link whether or not this daemon placed it). And two ferrets refreshing one login in the same
instant can race on its single-use refresh token.

**A host Codex login (`store: host`) is the person's own sign-in, shared in place.** Logins asks the kernel for
`shareCredential({ host: 'codex', file: 'auth.json', receiver: 'codex' })`, naming NO path: the kernel names the person's
Codex home itself (`CODEX_HOME` when it is absolute, else `<home>/.codex`; never a path from config or from the login
file, and a relative `CODEX_HOME` names nothing), and only `auth.json`, only for the `codex` receiver, only a regular file
with one name and no link on the way, judged by the same inode proofs as an owned one (and never inside the state home).
The kernel makes the same single symlink into the ferret's Codex home; nobody opens, reads or copies the file, and nothing
of it is written under `state/logins`. A refresh by the ferret's Codex therefore writes THROUGH the link into the person's
own file, which is what "shared in place" means (as in v4): their terminal's Codex sees the new token, and a ferret that
signs out signs the terminal out too. A missing, linked, second-named or unnamed host file is not a crash: the start is refused
with "needs sign-in: run `codex login` in your terminal", and the displayed status stays "Uses your terminal sign-in"
(it is not looked at). A host on keyring storage has no file to link and reads as signed out the same way.

**A host Antigravity sign-in is also shared in place (`store: host`).** Logins alone can mint
`shareCredential({ host: 'antigravity', file: 'antigravity-oauth-token-unified', receiver: 'antigravity' })`.
The kernel names `<owner home>/.gemini/antigravity-cli` itself and makes a symlink only at
`<Antigravity ferret home>/home/.gemini/antigravity-cli/antigravity-oauth-token-unified`. The only other allowed host file is
`cache/onboarding.json`, minted separately as `file: 'onboarding.json'` and linked at the matching private HOME path only
when the host has it. Ferretry never generates its consent booleans: absent onboarding leaves agy's own pane consent
screen intact, and ACP needs no onboarding record. If the owner removes the host onboarding record after a launch,
revive refuses a stale private onboarding symlink and asks the owner to remove it before retrying. It never deletes an
unproved link or recreates consent through a dangling link. Ferretry writes only the empty `.gemini/antigravity-unified-session`
marker needed to select agy's unified token, using exclusive, no-follow creation at its literal private HOME path;
an existing regular marker is left untouched, and links or other non-regular markers are refused. It judges each source by descriptor
without reading its contents; no token is copied, logged, returned, or written to Logins' state. A missing host file
refuses launch as not signed in. Each launch mints a fresh capability; revive may retain an existing link only when it
names this exact host file. Placement requires one direct ferret folder whose scope identity matches its name.
Other receivers, destinations and existing files are refused. Antigravity creation and cleanup use descriptor paths only;
hosts without them, including macOS without descriptor paths, fail closed with an unsupported-host sentence.
Codex keeps its existing checked-path fallback on those hosts. A failed placement atomically moves the leaf to a unique
private quarantine name before checking its identity and link text. Only a matching credential symlink is deleted;
a captured replacement stays quarantined and launch refuses. The proof never follows a replacement destination link.
The symlink follows a host
token replaced by rename, so every ferret keeps reaching the one host sign-in. Source swaps during placement still fail
the before/after inode proofs. The generic credential-home link fence and plugin read fence remain in force.

The kernel admits only the two named regular host files, proved only at placement, not for the link's lifetime.
A later host-side symlink replacing either source makes a running child follow its new target, including another
host file; a future mint refuses that source, but does not stop an already running child. This is **not a sandbox around agy or its shell tools**: the child runs as the owner and can read or rewrite the shared
host token, changing the account or sign-in for every Antigravity ferret and the owner's terminal. Revoking an opaque
capability prevents future placement; it does not revoke a link already placed or a token the child already obtained.
The same write-through access applies to the linked onboarding record: agy or a same-user shell can change the owner's
data-use choices. If a future agy refresh instead renames a new token onto the link in the private HOME, that replaces the
link with a private regular file. Ferretry refuses that existing file on the next launch; it never copies it back or
deletes it automatically. The owner must remove that private file before the kernel can share the host sign-in again.

The app's agy sign-in also runs in the owner's real HOME, so it updates the same terminal sign-in. A remote device with
`fleet.configure` and the required passkey step-up can therefore substitute the owner's terminal Antigravity account,
as with the other harness sign-in flows. It receives no token from Ferretry; this is account substitution, not a token
read API.

Every ferret on a login shares that ONE `auth.json`, and each runs as the same user, so **any ferret on a login can
rewrite the shared file** and so change the account for every other ferret on it (or hard-link it, which makes the next
start on that login refuse until the extra link is removed or the login is signed out and in again). This is the same-user
residual above, not a new reach. The kernel hands the credential over once (it is single-use, and only the harness is
given it), and it refuses to move the placed link, or a folder holding it, out of the ferret home it was linked into (`link_escape`; removing it stays allowed), but it cannot stop the agent that then holds the file. When the kernel refuses the link at the last step, the
start fails with the general "could not prepare this ferret's home" sentence (`failed`), not `login_unavailable`.

Two more rules keep that one link the only door, both enforced identically on the real roots port and the testing host:

- **No other link reaches a credential home.** `linkTo` and `copyTree` in link mode refuse (`link_escape`, nothing written)
  any link whose own place OR whose source is inside a credential home, which is the whole `agent-homes` root (every
  ferret's Codex home, the folder that holds a placed credential, the folders above it and the ones about to) and the whole
  `credentials` root (every login's store). So a folder alias of a ferret home (`f2` linked to `f1`) cannot give a second
  ferret the credential, and neither can a link made before the credential is placed. The one rule is
  `credentialHomeLinkVerdict` in `packages/core/kernel/host/shared-credentials.ts`. `linkCredential` is unaffected. This is
  NOT the whole "any login's store" rule: the fleet folder and the host harness homes are not credential homes to it (see
  **Declared exception** below), so the rule covers `agent-homes` and `credentials` only.
  A refusal writes nothing, not even the scoped agent home a link was to land in: the verdict is judged before anything is
  resolved for creation, on the real roots port and the testing host.
- **The move check is armed against a swap.** The device and inode recorded when the link was placed are kept through the
  whole move decision and asked again at the held-source look, for the link and for any folder that holds it, so a writer on
  the same filesystem who swaps the link for a file across the first look and puts it back at the next call does not get it
  moved. **Declared GAP:** after that last look the move is a plain `rename(2)`, which cannot be made conditional on what
  the look saw (no compare-and-rename in the standard library), so a same-user writer who restores the link inside that
  single window is not stopped. It needs a concurrent writer already holding the same user's filesystem, which is the
  same-user residual above.

**Declared exception: Runtimes' fleet credential store and the host harness homes (not implemented, pinned).** The
credential-home rule above does not reach the `fleet` root (the fleet credential store, `fleet/credentials/<id>`, and
Runtimes' runtime homes) or the `harness-home` root (the host's own Claude Code and Codex homes). Generic `linkTo` and
`copyTree` link mode from and into them remain allowed, within the root-specific refusals that still apply (a `harness-home`
is a read-only destination, and `copyTree` link mode FROM `harness-home` is `not_declared`; the host reach this exception
accepts is `linkTo` FROM `harness-home` INTO `fleet`), for **Runtimes' provisioning only** (`FleetDisk` in
`fleet-disk.ts` and `FileFleetProvisioner` in `file-provisioner.ts`), because Runtimes provisions fleet homes, host sources
and not-yet-existing sign-in slots, none of which the dedicated `linkCredential` (scoped `agent-homes` only) can place. So a
Runtimes link can reach a real fleet or host sign-in outside `linkCredential`: a link in the fleet assets to a login in
`fleet/credentials`, or to a host `auth.json`, succeeds on the real port and the testing host. The review also observed that
the kernel does not constrain `harness-home` to an actual harness folder: Runtimes can scope it to an arbitrary absolute folder
and link an ordinary file from it into the fleet credential store. Reach is limited to the trusted provisioner: only Runtimes may
hold either root (the kernel's ownership rule), a project file is never a link source, an `agent-homes` link is refused, no
route or tool lets a ferret choose the operation, and a shell already running as the user can use the filesystem directly (the
same-user residual above). The exception is pinned by a fitness test, `scripts/gen/tests/fleet-link-callers.test.ts`, which
asks the **TypeScript type checker** (TypeScript 7's native checker, over every production module; the repo's tsconfig projects)
and not the spelling, in two layers. **(1) No read:** it fails if any production module other than `fleet-disk.ts` reads,
aliases or destructures `linkTo` or `copyTree` off a value the checker types as the kernel `RootHandle` (an alias of it, a
union or intersection containing it, an interface extending it, a `Pick`/`Readonly`/spread/rest of it), whatever the key is
spelled through: a constant, an imported dispatch table, a reassigned or shadowed key, a parameter typed `'linkTo'`. A key the
checker cannot narrow to string literals, on a handle (or on an `any` a handle was put into), fails closed. A cast does not hide
the handle (`(fleet as never as Record<string, Function>)[name]`). **The disk is held to the same rule by TYPE**: every member of
`FleetDisk` that reaches a `RootHandle` link operation, directly or through another member or helper of `fleet-disk.ts`
(today `linkTo` and `copyInto`), is a link operation, and a read of one off any value the checker types as `FleetDisk` —
`host.disk.linkTo` through `Pick<AdapterHost, 'disk'>`, a wrapper's parameter, an alias, a destructuring, an element access, a
class field — fails outside `fleet-disk.ts` and `file-provisioner.ts`, the one module that drives it. The test also fails if
either allowed module stops reading (a stale allowance). **(2) The authority surface is pinned** in
`scripts/gen/tests/fleet-link-callers.snapshot.json` — whole surfaces, not spellings: the exported names, kinds and class members of
`fleet-disk.ts` and `file-provisioner.ts`; every module importing either, directly or through a re-export; the link-capable
members of `FleetDisk` and every module that holds a value the checker types as `FleetDisk` (declares a field, parameter,
variable or return of that type, or reads one: found from the class's references and every identifier named like such a carrier,
verified by type); every module that asks the kernel for a `fleet` / `harness-home` handle — a `RootsPort.root` call is found by
what it **resolves** to, so a destructuring, a rename, an element access, `.bind`/`.call`, or passing `roots.root` as a value
is followed to the calls it ends in, and a root name the checker cannot narrow counts as a fleet root; every module that handle is
then passed to (variables, assignments, call arguments, returns, object-literal properties and class fields); and **the complete
member list (name and kind) of the `RootHandle` interface and of every object literal or class that implements it**, so a new,
removed or renamed handle operation — whatever it is called — fails with a message saying a reviewer must approve it **and decide
its guard**, because no scan can infer link semantics from an unlisted name. Every change fails naming &F3537 and saying a
reviewer must approve the snapshot change (`FLEET_LINK_SNAPSHOT_UPDATE=1` rewrites it). That is what closes a helper exported from
an allowed module, re-exported by a barrel and called by a new module — no read-based scan can see that. The test also fails if
either root is ever held by a plugin other than Runtimes, so a future caller cannot slip in before the move. No directory is exempt:
a new kernel module (a host helper, a worker-grants write handler) that calls `fleet.linkTo` fails like any other, and the kernel's
own definitions pass because a definition is not a read. **Not caught (declared):** reflection (`Reflect.get`,
`Object.entries`, `Object.getOwnPropertyDescriptor`, any call that names the operation only as data), and a handle put into an
`any` by a route the check does not follow (a property, a return, a container) then indexed by a key that is not a string literal
— an `any` nothing demonstrably handed a handle to is ordinary JSON indexing and is deliberately left alone. A handle or a disk in
a container is not followed by the receiver and holder lists, but layer 1 reads the TYPE at every use, so any link read of it is
still caught wherever it ends up. It costs about 27 s of the quick test tier (it opens the type checker once, reads every
production module and derives the surface; measured 2026-11-12, Linux x64). It is to be **removed by the after-merge move** (&F3537,
"Dedicated credential link operation"): Runtimes onto a dedicated credential operation, the fleet store becoming a credential home,
and ordinary asset links that land in a runtime credential home becoming copies. The ruling that scopes it, quoted exactly:

> "if the re-review proves only Runtimes' provisioning (fleet-disk.ts, file-provisioner.ts) reaches fleet.linkTo on the fleet root, ALSO add a fitness test that fails if any other module calls it there, so a future caller can't slip in before the after-merge move. Then fix4 is fine for merge; the last-look-to-rename race stays a declared GAP."

## A harness's history pool in every ferret's home

Each ferret has its own harness home (`state/<plugin>/agent-homes/<ferret>`, used as `CLAUDE_CONFIG_DIR` / `CODEX_HOME`),
and the kernel refuses every link inside `agent-homes` except `linkCredential`. That left no plugin able to pool history,
so a ferret resumed on a conversation another ferret started began a new one. The **history-pool door** is the one narrow
link that lets a harness plugin pool, and it is built so it can share history and nothing else.

**What it adds, said plainly.** Any ferret on a harness can read and continue any other ferret's conversations on that
harness. That is the owner's ask and v4's behaviour (v4 linked each login home's history entries to `fleet/shared/<harness>`).
A conversation can hold anything its ferret saw or typed: a pasted token, a file's text, a command's output. Pooling makes
those transcripts readable by every ferret on the harness, exactly as v4 did; it does not make them readable to anyone else.
Claude's pooled list also includes `session-env`, `shell-snapshots` and `paste-cache`. These can contain environment
values or pasted secrets. They stay pooled for v4 parity: **any ferret on that harness can read them**, just as it can
read the transcripts.

**The door.** `RootHandle.linkHistory(home, entry)` on an `agent-homes` handle makes `<home>/<entry>` a symlink to the REAL
path of `<pool>/<entry>`, where the pool is the caller's own `state/<plugin>/<folder>/` (outside the ferret-home tree, so never a
credential home). It is on `RootHandle`, beside `linkCredential` and `copyShared`, because it writes into the handle's root
through the same checked, no-follow folder descriptors, and the handle already knows its plugin. A plugin declares it in its
manifest and can use nothing else of it:

```ts
permissions: {
  roots: ['agent-homes'],
  historyPool: {
    state: 'history-pool',            // the NAME of its own opaque `history-pool/*` state def
    entries: [{ name: 'projects', kind: 'folder' }, { name: 'history.jsonl', kind: 'file' } /* … */],
  },
},
```

The kernel names the target from the declaration; the caller passes a home and an entry name, never a path. Each refusal
below is made BEFORE anything is written, with a closed reason (`HistoryPoolError.refusal`, or a `RootError` for a disk
fact), identically on the real roots port and the testing host (`tests/unit/testing/history-pool-parity.test.ts`):

| Refusal                   | When                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `not_internal`            | the handle is not an `agent-homes` handle                                                                                                                                                                                                                                                                                                                                                                    |
| `not_permitted`           | the manifest lacks `permissions.historyPool`                                                                                                                                                                                                                                                                                                                                                                 |
| `denied`                  | the entry is on the fixed deny list, whatever the manifest says: `.credentials.json`, `.claude.json`, any `settings*.json`, `auth.json`, `config.toml`, `CLAUDE.md`, `AGENTS.md`, `skills`, `plugins`, any name starting with `.`, a `/` or `\`, NUL, `..`, any name that looks like a credential (`credential`, `secret`, `token`, `oauth`, `passw`); compared case-insensitively, because macOS folds case |
| `not_listed`              | a legal name that the manifest's closed list does not name (exact, case-sensitive)                                                                                                                                                                                                                                                                                                                           |
| `not_own`                 | the pool is not the caller's own opaque `<one folder>/*` state tree, sits in a root the kernel makes (`agent-homes`, `credentials`, …), or holds a private place of the plugin                                                                                                                                                                                                                               |
| `not_home`                | `home` is not exactly one ferret home folder at the top of `agent-homes` (the root itself, a folder two deep, and a scoped handle that is not one home)                                                                                                                                                                                                                                                      |
| `exists`                  | anything (a folder, a file, a link) is already at `<home>/<entry>`: never an overwrite. A caller with a real folder moves it aside with `rename` first                                                                                                                                                                                                                                                       |
| `outside` / `link_escape` | the home is missing (this call never makes one) or is, or sits behind, a link; or the pool folder, or the entry in it, is a link (nothing is followed, nothing is made behind it)                                                                                                                                                                                                                            |
| `changed` / `hard_link`   | the pool already holds the wrong kind at the entry (or a file where the pool folder belongs), or a file with a second name; or the link made did not land on the pool entry's real path, or the pool entry is no longer the one proved when it was made (a different inode, kind or link count, found again after the link is published): the link THIS call made is taken back                              |
| `no_descriptor_reach`     | a host that reaches an open folder by no descriptor path (macOS today): the link is never made by a path a swapped parent could redirect                                                                                                                                                                                                                                                                     |

The pool base is made `0700` at boot; the entry in it is made on first use by the kernel. What is already in the pool is kept as it is.
The pool is reached by ONE descent (`reachHistoryEntry` in `host/roots.ts`): the plugin's state folder is checked once and is
the anchor; the pool folder and then the entry are opened from their parent's descriptor with `O_DIRECTORY | O_NOFOLLOW`
(a `0700` folder, or an empty `0600` file made exclusively), and every component that is already there is judged by name
first and must be the very folder opened (same device and inode). An EXISTING pool folder swapped for a link, or for
another directory of the plugin's state (an agent home), after the check is refused (`link_escape` / `changed`) before
anything is made in it; a pool folder that did not exist yet is the "pool absent when first made" gap below. After the link is published the kernel proves it as `linkCredential` proves its source: the link lands on the pool
entry's real path, and the entry is reached AGAIN from the anchor (no link on the way, the declared kind, the hard-link
count, the private-place fence) and is the same file or folder it held when it made the link; otherwise it takes back the
link it made and refuses.

**Reading, writing and moving into the pool (PR 3).** `RootsPort.historyPool(): RootHandle` synchronously returns a
writable internal view of only the caller's own declared opaque, non-private pool tree. The kernel makes its base
`0700` at boot, before plugin code runs. Permission (`not_permitted`), ownership/private-place (`not_own`), then the
declared `agent-homes` root (`not_declared`) are checked in that order. The view uses the regular RootHandle machinery:
whole or windowed reads, `openBytes`, listing, writes and copies, fenced to that pool with the same immutable/private
guards. Every held read or write starts with the same `reachHistoryEntry` proof from the checked plugin state folder,
then descends from that held pool descriptor. A link at any level is
never followed, including a link pointing elsewhere inside the pool. A hard-linked file is not read. The view cannot
reach homes, credentials, another plugin's state, or other state of its own plugin. It has no `linkHistory` or
`moveToHistoryPool` door (`not_internal`). It is never either end of `linkTo` or link-mode `copyTree`, nor the place of
`linkCredential` or link-mode `copyShared` (`link_escape`); copying bytes into it remains allowed.

`RootHandle.moveToHistoryPool(from, pool, to): Promise<void>` moves ONE regular-file leaf by atomic no-replace rename from a ferret's home to
that plugin's minted pool view (a forged view or another plugin's is `not_own`). The source is
`<agent-homes>/<ferret>/<listed entry>/...`, or the listed entry itself; a home/root name is `not_home`, and the same
fixed deny list and closed entry list still apply (`denied`, `not_listed`). The target is `<same entry>/...` or
`.conflicts/<same ferret>/<same entry>/...`; other shapes are `denied`, and `.conflicts` is special only in that first
position. Parents are made `0700` only inside the pool. Both parents are held through the no-follow descriptor walk,
then Linux `renameat2(RENAME_NOREPLACE)` or macOS `renameatx_np(RENAME_EXCL)` moves between those held parent descriptors. An existing target is
`HistoryPoolError('exists')`, including one created concurrently: the source stays in place and the target is never replaced.
Only regular-file leaves move; a folder, link or other kind is `not_file`, and a source file with another hard link is
`hard_link`. A placed credential is refused by the same placed/private guards. A folder cannot carry an unchecked descendant
through this door.
Private-place guards hold at both ends; the pool end reuses `reachHistoryEntry` and its held base, including the
device/inode check that refuses a real agent home swapped into the pool's place DURING this call. It does not establish
where an already-planted real folder came from. Another device is `changed`, with no copy fallback. A host without
atomic descriptor-relative no-replace rename refuses `no_descriptor_reach`; there is no plain-rename
fallback. Refusals before the syscall move no file; empty target-parent folders already made may remain. A failed
post-move proof attempts atomic no-replace restoration; if the source name was taken meanwhile, the file can remain
in the pool. For a proven hard-linked inode, the kernel instead drops its pool name when restoration fails (another
name retains the bytes); the identity/link-count look and unlink have the same-user leaf-swap window described below. The harness then keeps its pending marker and refuses this launch rather than resuming from incomplete history.

**Existing homes and interrupted merges.** Before moving any leaf of an entry, the shared harness helper preflights
all names, kinds, link counts, depth and move count, and performs zero-byte reads through the kernel's private-place guards.
A preflight refusal moves nothing in that entry and the launch continues on its own history with one sentence. Empty folders
are recreated in the pool and removed only when empty from the source. Concurrent target creation is a conflict: the leaf
is kept at `history-pool/.conflicts/<ferret>/<entry>/...` (with a numbered suffix if necessary), never overwritten.
A pre-pool home's `history.jsonl` is kept WHOLE in `.conflicts`, never concatenated with the pool's history.
An unexpected failure after a leaf moves refuses the launch with a clear retry sentence, so it cannot silently start a new
conversation from a half-moved home. A per-entry `.history-pool-pending-<entry>` marker in that home preserves that refusal
across failed retries; a successful retry finishes the remaining leaves, links the entry, and clears the marker.
A pre-pool Codex ferret's own SQLite index is no longer used on its first pooled launch: `CODEX_SQLITE_HOME` selects the
pool's index, which Codex builds from rollouts. A pooled sessions home refuses its launch if the shared SQLite folder cannot be prepared; it never falls back to a stale local database. The v4 migrator likewise omits `fleet/shared/codex/sqlite/` (including its
WAL/SHM files), whose absolute rollout paths still name v4; it never imports that database into the v5 pool.

**What it does not touch.** `credentialHomeLinkVerdict` is unchanged: `linkTo` and `copyTree` link mode still refuse every
link into or out of `agent-homes` and `credentials`, the pool link included. The pool is not a credential's place or source:
`linkCredential` links `<home>/<file>` one level only (so never into a pooled folder) and also refuses, defence in depth,
any place or source at or under the plugin's pool (`poolCredentialVerdict`). A sign-in file, a settings file, an instruction
file, a skill or a plugin folder is never a pooled entry, so a ferret's login, credentials and settings stay its own. The
kernel's own reads and writes never follow a pool link out of the root (`link_escape`); only the harness child does.

**Declared gaps.**

- **The source leaf can change after its check.** The history move uses atomic no-replace rename, so the former
  target-absence look-then-rename gap is closed for this door. A same-user writer can still swap a source leaf or add a
  hard link between its last proof and the move; a post-move identity/link-count proof attempts a no-replace restoration
  on mismatch. Descriptor-held parents prevent a swapped ancestor from redirecting the operation, but the syscall is not
  conditional on the source inode. When a hard-linked target cannot be restored, its pool name is removed only after
  checking it still names that inode with another link; a same-user writer can replace it between this look and unlink.
  Generic `RootHandle.rename` retains its separately declared look-then-rename gap.

- **Same-user reach.** The agent runs as the same user, so a ferret on a harness can read, rewrite or delete any pooled
  transcript, and so can poison what another ferret resumes (a rewritten history is read as that ferret's own past). The
  kernel cannot stop the child that holds the link; the door only guarantees it is a link to the harness's own pool.
- **A link outlives a revocation.** Removing `permissions.historyPool` stops new links only; a link made stays until its
  holder removes it (`unlink`).
- **macOS.** There is no descriptor-relative `symlinkat` in the held-folder steps yet, so on a host with no
  `/proc/self/fd` the door refuses `no_descriptor_reach` rather than link by a path. Pooling on macOS waits for that step.
- **Pool entry swapped by a ferret.** A ferret can replace a pool entry with a link (it writes the pool through its own
  link). The next `linkHistory` for that entry refuses (`link_escape`) and links nothing; a link already made then points at
  the replacement. The kernel does not repair the pool.
- **A race can leave the pool folder.** The pool folder and entry are made after every other check; a name that appears
  in the home in that instant is refused `exists`, and a pool entry replaced after the link is published is refused
  `changed` (its link taken back). In both the pool folder and entry made are left (empty or as found, and owner-only): the
  refusal writes nothing in the home or outside the pool, but "nothing is made" is true of the checks that come first.
- **Pool absent when first made.** When the pool folder (or an entry) does not exist yet, a same-user actor that renames
  a real folder into its name in the instant before the kernel makes it has that folder adopted as the pool (the make
  finds it, opens it without following a link, and uses it), whatever it already holds. This adds nothing the same actor
  could not do with no race at all, by planting the folder before the first link: an existing pool is kept as it is found,
  and a link still only ever names a declared entry. The kernel does not judge an adopted pool's owner, mode or contents.
- **The take-back is by name.** When the proof after publishing fails, the name at the link's place is unlinked through
  the held home folder without re-checking it is still this call's link; it only ever removes one name in that ferret's
  own home.
- **A link made later is not re-proved.** The proof is made when this call makes the link; a pool entry replaced afterwards is
  the "pool entry swapped by a ferret" gap above.
- **The testing host has no identities.** A name in a home that is an alias of a private place (`fenced` in production) is
  `exists` on the testing host, as for `linkCredential`; every other refusal here is mirrored (`history-pool-parity.test.ts`).
- **Fitness test.** `linkHistory` and the new `moveToHistoryPool` extend the `RootHandle` authority surface and are recorded in
  `scripts/gen/tests/fleet-link-callers.snapshot.json` with its guard: the `agent-homes` handle only, the plugin's own pool
  only, and no other root. The move is separately guarded to regular history leaves and atomic no-replace moves into the
  minted pool; it does not relax the generic credential-home link rule. Its snapshot addition was independently reviewed
  against these guards.

## Sign-in tokens the usage read sends

A Claude Code or Codex sign-in is not a vault secret: it is the harness's own credential file or macOS
keychain item, which Ferretry reads and never copies. The daemon reads one for a single purpose — the free
usage read (`GET /api/oauth/usage`, `GET /backend-api/wham/usage`), which carries the login's bearer token —
and it does that on its **housekeeping worker** ([housekeeping-worker.md](design/housekeeping-worker.md) §2.4):
the store is read, its token is sent as one `Authorization` header and dropped, all inside one job. What
crosses back to the main thread is facts — presence, expiry, a truncated digest, the usage windows — and the
protocol between the two has no field a token could travel in (a type test holds that). A job that fails is
answered with a fixed word, never with the error it caught, and the worker holds no `SecretVault`: the
build fails if the worker's bundle carries the vault, its store or the redactor (a diet test), so it can never
become a seventh holder. `housekeeping.enabled: false` in `daemon.json` runs the same job code on the main
thread, as before the worker existed. The token reaches its provider or — for the idle bench and the CI budget,
through `FY_USAGE_PROBE_ORIGIN` — a server on this machine; any other origin is refused.

**The person's own terminal sign-in** (`store: host`) gets the same one read, by the owner's decision of 2026-12-23 ("Yes, only for that"),
when a person presses Check now or finishes a sign-in, and when a login file appears, that one at most once in 10 minutes for
each tool, because a ferret can write a file too. Never on a timer, a list read or a start; a ferret's own Check now is refused. The kernel lets
Logins open exactly two sign-in files, `~/.claude/.credentials.json` and `~/.codex/auth.json`, and beside them only Claude Code's account
file `~/.claude.json`, from which two ids (the account's and its organisation's, never a token) are taken when a conversation is continued on this sign-in; it follows no link. The file is read and its
token used and dropped inside ONE function on the main thread (`host-sign-in-usage.ts`), not on the worker, whose protocol is kept
without any field a sign-in could travel in; only percentages, reset times and the instant come back, no digest. Nothing is ever renewed or written there, and an
expired sign-in sends no request. A Mac's keychain is not opened for it.

## A key an import files, create-only (`VaultApi.putNew`)

The setup's import (Runtimes) finds API keys in a machine's own Claude Code and Codex settings and files them in the Vault
as `${secret:NAME}` references. Until r9 the write was refused (`refusing.secrets.put`), so an import that found a key
could not apply. The write it gets is **create-only**, and nothing wider:

- **`vault.putNew(name, value)` answers `stored` or `exists`, never a value.** It checks and writes in ONE turn
  (`SecretDirectory.putNewIdentified`), so a name that arrives between the plan and the write is kept, not overwritten. A
  held name keeps its value, `createdAt`, `updatedAt` and mint record exactly as they were. A store that cannot be read, or
  is full, raises and writes nothing.
- **Handed only to a core caller and to a non-core plugin whose manifest declares `permissions.createSecrets`** (Runtimes).
  Every other needer has no `putNew`. The permission does not widen `put` or `remove`, which stay the names a plugin MINTS
  (`mintedSecrets`); Runtimes declares none, so it can add a key, remove only its own fresh create (below), and never replace or read one.
  Proxies declares it too, for `PROXY_POOL_<NAME>_USER` / `PROXY_POOL_<NAME>_PASS`: its own route files a pool proxy's sign-in only while that proxy is in
  effect (never replacing an existing write). Its prefix-restricted grant has no take-back or stored-value comparison member. Removing a proxy keeps the credentials unless the owner explicitly selects their deletion through the existing Secrets route ([proxies.md](proxies.md)).
- **Logins declares it too**, for the one new key a person pastes while setting up a tool of a login (`login.half` with `fresh`). The key comes
  with the apply of that change, from a caller asked for `secrets.configure` as well as `fleet.configure`; it is filed under a free name before
  the login is written, and taken back when the login is not. A held name is refused and kept. No staged change, answer or record carries it.
- **Undoing a create (`VaultApi.takeBackNew`)** is handed with `putNew`: it removes a name only while its current write is
  this caller's own, reads nothing out and records `import-take-back`. This existing import-only grant is not handed to prefix-restricted filing callers such as Proxies. MCP uses it when a server it filed keys for is not
  written. It declares `createSecrets` for those `MCPKEY_*` names and leaves them out of `mintedSecrets`, and the getter
  and `fetchMinted` answer minted names only, so MCP can add and take back such a key and never read or place it.
- **The write is recorded as the caller's** in the mint ledger (as any plugin's `put`), with ids and a write nonce, never a
  value. Runtimes declares no `network`, so a name it created is not placeable on any request; an owner's later replacement
  is another write and is not its mint either.
- **Values never come from the app.** The daemon re-reads the host file at APPLY time (the plan is composed again, as for
  every import) and hands the value to `putNew`; the proposal, the route and the screen carry names only. A name already
  held is not overwritten: the planner picks the next free name (`ANTHROPIC_API_KEY_2`) from the Vault's NAME listing (unless the held one is this import's own earlier filing with the same value, below), and
  a race that still lands on a held name is refused in a sentence naming the secret, with nothing changed.
- **A retry reuses what it already filed (`VaultApi.filedSame`).** When an import fails AFTER it filed keys, the keys stay, and the
  retry would otherwise file `NAME_2`, `NAME_3`. The planner instead asks the Vault, per held name in the key's own family
  (`NAME`, `NAME_2`, …), whether it holds exactly the value the host file still has. The comparison is made INSIDE the Vault
  (both sides reduced to a SHA-256 digest and compared in constant time; the digests live for the call, are never returned or
  logged) and the answer is one boolean. It is true only when the entry's current write is this caller's own create-only write
  in the mint ledger, so it is not a way to test a guess at the owner's secret or another plugin's: a name the owner wrote, a
  value the owner replaced since (even with the same text) and a name another plugin filed all answer `false`. A different
  value still gets the next free name. Handed only with `putNew`, to a plugin that declares `permissions.createSecrets`; a store
  that cannot be read raises and the import then files under the next free name. The answer names the keys it reused and the
  keys it filed ("Reused from an earlier import: …", "Filed in the secret store: …"); a reused key is not written again (so a
  retry that needs to file nothing needs no `secrets.configure` either) but is bound to the login's environment like a filed one; the
  keys of accepted updates and a long name (shortened before `_2`) are asked about the same way, by the planner's own naming rule.
- **Who may import keys.** The apply asks the CALLER for `secrets.configure` BEFORE the first write (the route's `fleet.configure`
  does not stand in for it, and a caller with no standing fails closed): a paired device the owner denied the Vault cannot create
  entries by importing. A passkey still to prove is asked at the apply, not at the preview. The refusal names no secret and
  changes nothing.
- **One create per name, and an honest failure.** A key shared by several parts (or by a new part and an accepted update) is
  filed once. If a later create fails, the answer lists exactly the names already added (they stay) and says nothing else was
  changed.
- **The create is in the security log.** Each create-only write leaves a `secrets.changed` record (`detail.action:
import-create`, `detail.plugin`, the secret's NAME as the subject; `refused` when the name was held), so what the import
  added is not only in the generic fleet-apply record. It carries no value, digest or write identity; a log that cannot be
  written does not undo the create.
- **A broken host file reports where, not what.** A scan problem for a settings file that does not parse names the file and,
  for TOML, the line and column. The parser's own message quotes the host's line, which may be a key, so it is never shown.

## A Git account's token (B1: `git-accounts`)

A person connects a GitHub account to the machine with GitHub's **device flow** (Settings › GitHub accounts, or
`fy git account add`): the screen shows a short code, the person types it at `github.com/login/device`, and the daemon
polls GitHub until it is authorized. **There is no client secret anywhere**: the OAuth app's _client id_ (public) is
a constant in the plugin's contract, overridable in `config/git-accounts.yaml` (`providers.github.clientId`; changing it is held
for the owner, because it names a different app to authorize).

**An account is provider-neutral.** Its id is `<provider>-<host user id>` (`github-15990242`: letters, digits and `_`, at most 20
after the hyphen, so it is safe in a file or socket name), and it records `provider`, `host` (`github.com`) and `hostUserId` (text).
What differs per host (sign-in endpoints, who-am-I, key endpoints, API rules, `known_hosts`, the commit address, the SSH rewrite)
lives in one `Forge` per provider under the plugin's `daemon/forges/`; GitHub is the only one built. The sign-in routes are
`/v1/git-accounts/:provider/device` (an unknown provider is a 404), the setting is `providers.<provider>.clientId`, and the one
provider list is `GIT_PROVIDERS` in `@ferretry/std`. Nothing about use-never-read changes: a forge never sees a token.

**This is a named holder, and it is deliberately NOT the shared secret list.** Every agent can `fy secret use` any shared
secret ("Per-session scoping" above), and a GitHub token is too strong for that. So:

- The token is sealed in the plugin's **own sealed document** (`state/git-accounts/tokens.json`, `0600`, the vault's
  key), a document no route, `use` or `${secret:NAME}` reaches and a ferret's folder never holds (`privacy.private`).
- Only the plugin's **daemon half** opens it, in `AccountBook.token`, and only to place it on a request to
  `api.github.com` or in the environment of the one `gh` child described below (`permissions.network` names these two, and besides them only the hosts of job logs and of release files, which are asked without it). The
  port's `api` call forwards **any REST path** for `GET`, `POST` and `PATCH` and the one `/graphql` endpoint for `POST`
  (`GITHUB_API_RULES`; no `..`, no `//`, a plain query string only); a `DELETE` is refused unless it is
  `/user/keys/<id>` or `/user/ssh_signing_keys/<id>`, so nothing here deletes a repository or a branch. Whoever holds the seam
  acts with the token's scopes on the GitHub API, `repo` among them.
- **No route, CLI verb or port method returns the token**, and no wire shape has a field that could (every shape is strict;
  a contract test reads each against `NO_SECRET_FIELDS`). The GitHub `device_code` is a bearer for the token too, so it
  stays in the daemon: the page gets only OUR flow id and the user code.
- The scopes are one constant (`GITHUB_SCOPES`): `read:user user:email write:public_key write:ssh_signing_key repo read:org`
  (the owner's answer; no `workflow`). **`repo` is strong**: the token can read and write every repository the account
  can reach, private ones included, so the consent text (`GITHUB_CONSENT`) says exactly that before anyone connects.
  That is why the token lives in the sealed document and why nothing can read it.
- **Use, never read, for a child.** Another plugin that needs `gh` as the account calls `GitAccountsApi.run`: the daemon
  half starts `gh` (the one declared program) with `GH_TOKEN` in that child's own, sealed environment and returns its
  output with the token masked. There is no getter. **The token in the child's environment is the design; what that
  child can be asked to do is narrowed to GitHub API work.** Anything that starts `git` or reads or writes a local
  file is out of the seam: ferrets clone and push with `git` and the account's SSH key, never through `gh`.
  - the argv must pass a strict **allow-list of subcommand + flags**, not a deny-list: - `api` (REST or GraphQL on `api.github.com` only; one endpoint) takes only `-X/--method`, `-H/--header`,
    `-f/--raw-field key=value` and `--paginate`. `-F/--field`, `--input`, any argument starting with `@` or
    containing `=@`, and an endpoint that is not an `api.github.com` path are refused; - every other command is one the table names and holds open
    (`packages/plugins/git-accounts/contract/gh-acts.ts`, "Ferretry's `gh`" below), and takes no flag that names a file or directory
    (`--body-file`, `-F`, `--notes-file`, `--input`) and no `--hostname`;
  - **`--jq`/`-q` runs only in a separate tokenless formatter**, never in the child holding the token. The daemon strips
    the filter, runs the bound `gh` with `--json` fields (the `api` command already returns JSON), then sends only its
    scrubbed JSON stdout over stdin to an identity-bound `jq` or `gojq`. That child has an **empty environment**:
    no sealed allowlist, `HOME`, `PATH`, token or daemon/tool variables; `$ENV` and `env` are empty. Its only arguments
    are `-L <empty directory>`, `-r`, `--`, and the filter: no caller file arguments or formatter options. Its working
    directory is freshly created and empty, separate from gh's scratch folder, and is also its explicit empty library
    path. Filters containing the words `import`, `include` or `modulemeta` anywhere (even inside strings) are refused
    with “module loading isn't allowed in --jq”: modules and JSON data imports must never open daemon-readable files.
    `input_filename` and `$__prog_args` receive no file arguments. Discovery uses the same fixed
    package/profile prefixes as gh, never pane PATH, and rechecks identity before exec. Missing trusted formatters
    refuse before gh starts, naming **Install jq or gojq**. A failed gh keeps its exit code and stderr without starting
    a formatter; a formatter's exit code and stderr pass through, with gh's stderr retained. Both captures stay capped
    and scrubbed; the joined gh and formatter stderr is capped again at 4 MiB, including its cut note.
    Truncated gh JSON refuses filtering with a sentence asking to narrow the request.
    **Templates (`--template`/`-T`) say “use --jq instead”**: gh's
    [formatting interface](https://cli.github.com/manual/gh_help_formatting) formats command results and exposes no
    standalone stdin template formatter. Ambiguous `-t` still needs the long flag;
  - **a repository is named `OWNER/REPO` or `github.com/OWNER/REPO` and nothing else** (`-R`/`--repo` and any repository
    argument of `repo`; characters `A-Za-z0-9._-`): no `@`, no `:`, no SSH form, no other host. `github.localhost` and
    `*.ghe.com` are refused anywhere in the argv, because gh sends `GH_TOKEN` to them (over plain http for the first); - `--` anywhere, any short-flag cluster (`-dF`, `-iFquery=@f`: a short flag is one letter, on its own), and any argument
    that looks like a local path (`/…`, `~…`, `./…`, `../…`, `…/..`) are refused. The only values exempt from the path rule
    are those of `-H` and `-f` (text, not files), and the `api` endpoint (an API path, checked as one); - everything else is refused because it is not named: `pr checkout`, `issue develop`, `repo clone|create|fork|sync|edit`,
    `release upload|create|download`, `workflow run`, `run download`, `gist`, `extension`, `codespace`, `ssh-key`,
    `gpg-key`, `secret`, `variable`, `auth`, `config`, `alias`, and any command a later `gh` adds;
  - the child runs in an **empty private folder** that is also its `HOME`, `XDG_*` and `GH_CONFIG_DIR` (no host aliases,
    extensions or config), removed after the run, with no prompt, pager, editor, askpass or browser (each is a binary that
    exits 1) and no update check;
  - both streams are scrubbed of the exact token **and** of anything shaped like a GitHub token (`gh[opsur]_…`,
    `github_pat_…`).
- **A provider's answer is sanitized.** A request that carried the token has its reply passed through the Vault's
  outbound-reply check (`@ferretry/core-vault/contract` `echo-mask.ts`, moved there from the Vault daemon so a plugin may use it): only JSON is kept, every string (keys too) is decoded and checked,
  a string holding the bearer in any form is replaced whole, the headers kept are checked the same way, and a reply too
  complex to check is refused, never passed on.
- **The device code lives only while a flow can use it**: it is dropped the moment a flow is done, denied or expired (a
  timer at the expiry, and a check on every read), not at the next start.
- **A connect that cannot write its record leaves nothing behind**: the sealed entry is rolled back (an old token is put
  back), and removing an account also removes a sealed token that has no record.
- Connect and remove are `secrets.configure` (passkey step-up from a paired device) and are audited (`git-account.added`,
  `git-account.removed`: the account id only). The list is `secrets.use` and answers logins and key titles.
- **Removing an account** deletes the keys this machine registered on it through the API (with the token) first, then the
  sealed token, then the record; a key GitHub will not delete is named for the person to remove at
  `github.com/settings/keys`. **Revoking the OAuth app's grant** needs the client secret, which Ferretry deliberately does
  not have, so the person does that at `github.com/settings/applications`; the answer says so.

**GAP.** An agent that can read the daemon's own memory or its state folder as the same OS user can reach the token, as
for every secret here ([threat model](#threat-model)). The sealed document narrows who is _handed_ it; it is not a
sandbox against a process running as the owner.

**GAP — what `gh` can still do with the token.** The `gh` seam is GitHub API work only, and there is **no `git` child that can run a repository's hooks or config** (any `gh` command may start `git`, not only `pr merge --delete-branch`, and it runs in the empty scratch folder with an empty `HOME`: no hooks, no config, no repository; `GIT_CEILING_DIRECTORIES` is that folder's parent, so `git` never looks above the scratch folder for one), so a repository's own hooks or `.git/config` can never run with the token (the old `repo clone` and `pr checkout`
route is gone). What an allowed command can still do is everything the token's scopes allow on the GitHub API: with `repo`
that is reading and writing every repository the account can reach (opening, merging or closing pull requests, commenting,
creating or editing issues, re-running workflows) and, through `api`, any REST or GraphQL call. The scrub catches the token
only where it is printed back exactly or in a GitHub token's usual shape, not an encoded or split copy. Use an account only
with agents and projects you would trust with those scopes.

### Connecting with a classic token instead (P14: "my org blocks apps")

An organisation's **OAuth app access restrictions** block Ferretry's OAuth app from the org's private repositories until an org
owner approves it, and a person at a company often cannot ask. A **classic personal access token** is not subject to that
restriction (only to SAML single sign-on and an org's own "restrict classic tokens" policy), so the same account entity has a
second way in: **Use a token instead**, under the sign-in button (`fy git account add --token` at a terminal). The sign-in
stays the default; the token is the "my org blocks apps" path. **Ferretry never reads the GitHub CLI's stored token and never
borrows its client id**: a secret it did not issue and another app's identity are both refused.

- **The token is typed into a password field on the person's own device and sent once**, in one request body, to
  `POST /v1/git-accounts/:provider/token` (`{token, replace?, expectedLogin?}`; `secrets.configure`, passkey step-up from a
  paired device, a **person only**: a ferret is refused). `fy git account add --token` reads it at a hidden prompt on the host
  (`promptHidden`): never an argument, never the environment, never echoed, and with no terminal it refuses instead of reading a
  pipe. The page keeps what was typed in a field only until the answer and clears it on success and on Cancel.
- **The daemon checks it before it keeps it.** A typed value must look like a classic token (`ghp_…`, or the 40 hex characters
  older ones had); a **fine-grained** token (`github_pat_…`), an app or sign-in token (`gho_`, `ghu_`, `ghs_`, `ghr_`) and anything else is
  refused with a sentence before it leaves the machine. Then `GET /user` runs with it as the bearer (the only request that carries
  it, to `api.github.com`), and `X-OAuth-Scopes` is read: no header (what a fine-grained token answers) is refused as not classic;
  a token without every scope the sign-in asks (`GITHUB_SCOPES`, larger scopes covering the smaller ones GitHub folds into them:
  `admin:public_key` covers `write:public_key`, `user` covers `read:user` and `user:email`, and so on) is refused **naming the
  missing scopes**; GitHub's 401 is "does not accept that token". Nothing is stored on any refusal. The account is whoever the
  token is for; `expectedLogin` (a project step that needs one account) refuses a token for anyone else.
- **An account already connected is not replaced unless the person chooses it** (409 `already_connected`, then **Replace**), and the
  check is made inside the account's lock so two connects cannot both pass it. A replace keeps the account's keys and creation date.
- **It is sealed in the same document as a sign-in's token** (`state/git-accounts/tokens.json`) and used the same way (use, never
  read); nothing after connect differs: keys, the push check and pulls are identical. The record carries `connectedBy: 'token'`
  (`'device'` for a sign-in) so the screen and CLI can say how. `scopes` are what GitHub reports the token carries.
- **No response, log, audit line or readable state file holds the token** (the answer is `{accountId, login, scopes, replaced}`;
  the audit line is `git-account.added` with the account id; tests assert each against the typed value). The request schema is the
  one place in the plugin that names a `token` field, and it is a request.
- **The token's reach is the account's.** A classic token carries whatever its scopes allow across **every repository the account
  can reach**, the same as the sign-in's `repo` scope (and the consent text says so); Ferretry narrows what a ferret may do with it
  through the push check, not through GitHub. The link the screen offers pre-fills `repo, read:org, admin:public_key,
admin:ssh_signing_key, read:user, user:email` (`GITHUB_TOKEN_SCOPES`): `admin:` for the two key scopes because GitHub only lets a
  token delete a key under the `admin` scope, and a project's key is deleted when the project goes. **SAML single sign-on:** for an
  organisation that enforces it, the token must also be authorised for that organisation on GitHub (open the token, **Configure SSO**,
  **Authorize** beside the org), or its repositories answer 404; the screen says so next to the field.
- **Disconnecting revokes nothing on GitHub.** A token has no revoke call Ferretry may make (and the OAuth app's revoke is not it), so
  disconnect deletes the keys Ferretry registered, forgets the sealed token, and says "delete the token on GitHub too" with the
  link to `github.com/settings/tokens` (`revokeAt`, plus `connectedBy: 'token'` in the answer).
- **Expiry.** A classic token can expire or be deleted. When GitHub answers an API call or a job-log read with **401** the account is
  listed with `needsReconnect: true` (read live, never stored; cleared when a token or sign-in is stored again) and the screen says
  "Token expired or revoked. Add a new one." with **Add a new token**, which replaces it for that login. A sign-in account in the
  same state says to connect the account again.

**GAP.** Ferretry stores a token it did not issue and the person manages its expiry. A token can carry scopes beyond the ones
asked (the check requires at least these, never at most), and GitHub gives no way to narrow a classic token to some repositories.
The 401 note lives in the daemon's memory: after a restart it returns on the first call GitHub refuses.

### A Git account is shown in Accounts and stored where it was (W4-5: `accounts`, `git-accounts`)

Accounts' list is **one list of everything Ferretry signs in with**, so each connected Git account appears in it as a read-only
item tagged "Git": its token ("token connected, scopes …"), each project's SSH key (public line, fingerprint, registered or being
repaired) and its signing key. **Storage did not move**: the token and the private keys stay sealed where they were
(`state/git-accounts/tokens.json`, `keys.json`), under the same vault key, in a holder that `use` and `${secret:NAME}` still cannot reach.
Moving the seals would add no protection and would put the push path at risk.

- **The seam is a read-only hook.** Accounts OFFERS `accounts.git-view` (key `git`, `takers: ['git-accounts']`); Git accounts is the one
  plugin that answers it, with the facts `GET /v1/git-accounts` and `GET /v1/git-accounts/project-keys` already answer. Accounts
  reads it through `GET /v1/accounts/git-accounts` (the owner's view: `secrets.use`, person only; a ferret is refused) and parses
  the answer with a **strict schema** (`accounts/contract/git-view.ts`): fixed field names, and every text field refuses what a token
  (`ghp_…`, `github_pat_…`) or a private key (`-----BEGIN … PRIVATE KEY`) looks like. A provider that answers anything else is
  refused, not passed on. Git accounts builds the answer into a new object, so a field added to its record later is never carried across by accident.
- **No new holder.** Accounts holds no token and no private key, a ferret gets nothing it did not get at launch, the audit is unchanged
  (a read), and Git accounts off answers `available: false`, which the screen never draws as "no Git accounts".
- **Governance is the project link.** The item shows "Used by projects linked to this account" in place of the account switch: a ferret
  uses a Git account only inside a project linked to it and only through git and gh. No new switch semantics.
- **Archive is not offered** for a Git item: it would hide the account from every linked project and silently break their pushes. The
  disabled button says so. Search matches the login, name, host and project names; the item appears under All only.
- **Reconnect, remove, backup and signing stay Git accounts' own routes and gates**, reached from the item by one link to Settings ›
  GitHub accounts.

**GAP.** If the owner later wants the two sealed files merged into Accounts' document, that is a follow-up with an upgrade step; this piece does not do it.

## A project's SSH key (B3, per project since P7: `git-accounts`)

**Each project has its own SSH key on each Git account it uses, made by Ferretry, and removed with the project.** A ferret
may **use** it and can never **read** it. There is no key per account any more, and no key the person pastes in: the older
"own key" mode (a public key GitHub already lists, used through the host's agent) is gone.

- **One rule keeps them.** `ProjectKeyService.reconcile` compares what the projects use (each project's linked accounts, and
  each repository's own account) with the keys on record. In this order it (1) retries deletions that are waiting, (2)
  removes every key nothing asks for any more (the project is gone, or the account was unlinked or replaced) and only then
  (3) makes the keys that are missing. Removing first makes the old key unusable locally before its replacement exists;
  an offline GitHub deletion can finish later. It runs at boot, on `projects.registered`, `projects.removed` and `projects.accounts-changed`, when an account
  connects, and once when a launch finds no key. Two runs never overlap. **When Projects cannot answer it makes or removes
  no active key and warms no agent**: a list that could not be read is never read as "no projects". Durable deletions and
  orphan private entries can still be cleaned up. Provisioning and every capability answer recheck the current project link.
- **Made in the daemon.** `node:crypto` makes an ed25519 key pair; the private half is written as an unencrypted
  `openssh-key-v1` file and **sealed** in the plugin's own document `state/git-accounts/keys.json` (`0600`, the vault's
  key) under the entry `<project id>:<account id>`. It is listed under `privacy.private`, so no root reaches it, and it is no
  more a `fy secret` than the token is: `use` and `${secret:}` never touch it.
- **Only the public half leaves.** It is registered by `POST /user/keys` (authentication) and, unless the account signs with
  a GPG key, `POST /user/ssh_signing_keys`, titled `Ferretry <machine> · <project name>`, through the account's API seam.
  Machine and project labels are truncated to 80 characters plus an ellipsis so a long project name cannot prevent setup.
  What is recorded is public: `state/git-accounts/project-keys.json` holds the project id and name, the account id, the
  title, the public key line, its fingerprint and the host's registration ids. `GET /v1/git-accounts/project-keys` answers the
  same facts (and the deletions waiting, and the keys that could not be made). A request body is never quoted back.
- **Crash-safe.** The public record is written first, marked incomplete, before sealing the private half; then each registration is added and noted. A record that
  never finished is removed on the next run: its registrations are found by their public key at the host and deleted, and a
  new key is made. An unsuccessful or truncated host lookup is indeterminate, never proof of absence; its record stays
  until a complete lookup or deletion confirms it is gone. Sealed project entries with no public record are swept too.
- **Removing a key.** First an atomic write moves the key to a **waiting record** (project, account, optional registration
  id, title, public key and fingerprint). Then the agent ends, the sealed private half and public file go, and local
  completion is recorded. Only then does Ferretry ask GitHub to delete the public registrations. If GitHub is offline,
  signed out or refuses, the durable record stays until deletion is confirmed; a replacement can already be made because
  the old private half is gone. Boot and every later change retry it, and the account screen says it is waiting.
  Disconnect writes records for every key before destroying any local capability or removing the token. Missing accounts
  do not discard waiting records: reconnect retries them, including registrations whose POST response was lost.
- **Used through an ssh-agent, one per project key, supervised by Accounts (W3-3b).** The ONE supervisor of the machine's
  `ssh-agent`s is Accounts' (`packages/plugins/accounts/daemon/lib/ssh-agents/`), lent to this plugin through `SshAgentsPort`
  (a port, because the borrower is the plugin that uses it); Git accounts passes its own folder, its pinned GitHub
  `known_hosts` text and its own `agent_unavailable` refusal, and runs the supervisor over its own spawn, clock and log, so its
  agents are its children and every path below is byte-for-byte what it was. The loan is built for ONE borrower (`perNeeder`,
  the kernel's id of the plugin): a supervisor is a frozen object of its own methods that signals only children it started, a
  folder belongs to the first borrower that supervises it, and no process table, listing or sweep is reachable through it, so a
  borrower cannot see or stop another's agents. The agents' NAMES and the BOOT SWEEP stay Git accounts' own, so they work with
  Accounts off: an unclean exit's leftover agent is ended at the next boot and an unlink removes its files whether or not
  Accounts can start new agents; with Accounts off only a new start refuses, and a push says its key is unavailable. The daemon starts `ssh-agent -D -a <socket>` on the first ask for a
  key's socket (a launch asks, as does `GitAccountsApi.agentSocket(account, project)`), then feeds the key with `ssh-add -`
  **on stdin**. The key is never an argument, an environment variable or a file; the children run `sealed` (only the
  nine inherited names plus `SSH_AUTH_SOCK`). The sockets, the pinned `known_hosts` and the public key files live in one
  private folder at a **stable path**: Git accounts' own kernel-made `downloads` folder
  (`<home>/state/git-accounts/downloads`, checked private before each use). The socket is `pk-<16 hex>.sock`, a short digest
  of the project and account ids; the actual path is checked in UTF-8 bytes before starting, with a 100-byte limit below
  macOS's 104-byte maximum. A state path too long is refused. The socket is
  `0600`. The same path on every run is the point: a ferret started before a daemon restart keeps `SSH_AUTH_SOCK` in its
  environment. A stale file left by an agent that died unclean is removed before the next binds, and an agent that is still
  stopping is waited for first. At boot every finished key whose project link is confirmed gets its agent back, so a surviving ferret finds its socket where
  it left it. The wait for an agent to listen is bounded to about five seconds.
- **Which key a ferret gets.** Git resolves the checkout's canonical common directory and compares it with the project's
  registered repositories and its repositories from elsewhere (an extra repository takes the project's first account: it names none of
  its own). This includes worktrees anywhere on disk, even under another project's folder. Group names
  prove nothing; plain folders and unregistered nested checkouts get nothing, and ambiguous ownership is refused.
  The matched repository chooses its own account, else the project's first, then that pair's key
  (`launchKit(account, project)`, the one function a launch and the push check both call). A project with an account whose
  key cannot be served, including a disconnected or missing account, gives the ferret no identity at all (never the
  machine's own) and a sentence saying so. The same verified checkout decision feeds `gh`.
- **Pinned host keys.** `known_hosts` for `github.com` is compiled from GitHub's published keys
  (`contract/known-hosts.ts`, with the update path in its header and a test that compares them with GitHub's published
  SHA256 fingerprints); `GitAccountsApi.knownHostsFile` writes it beside the sockets. Use it with `StrictHostKeyChecking=yes`.
- Connect and remove an account are `secrets.configure` (passkey step-up from a paired device). Making and removing a project
  key is not a request of its own: the project change that causes it is the act, and each is recorded in the audit log as
  `git-account.project-key-made` / `git-account.project-key-removed` (account id, project id, never a key).

**GAP — use is real.** A ferret is NOT given the project key's agent socket: its `SSH_AUTH_SOCK` is a **signing-only** proxy
(`git-accounts/daemon/adapters/signing-agent.ts`) that lists identities and answers a sign request only when the data is an SSH
signature blob (it begins with `SSHSIG`), and refuses SSH authentication and every other message; a project with no signing
key gives the ferret no agent socket at all. The real socket is named to the managed SSH helper the push check runs, and that helper
runs as the same OS user as the ferret. **GAP — a same-user ferret that works around the helper** (it lists the private folder and finds the real
`.sock` beside its `.sig`, or it asks `ssh/check` itself, whose answer names the real socket) **can still authenticate with the project key and push past the guards**
(the repository fence, the account fence and the default-branch guard are honest-client guards, like reading `secrets.key`). Closing it needs one of two things: the
daemon runs ssh itself and the agent answers only that child, or ferrets run outside the owner's user account. Any
other process of the same OS user that can open the project key's agent socket can push and sign as that account while the agent runs, and a GitHub SSH key
opens every repository the account can reach, **not just the project's**: GitHub cannot narrow a user key to a repository.
That is the point of "use"; narrowing to the project's repositories is Ferretry's own check (the push check), not GitHub's.
It cannot extract the key through the socket, but a process running as the owner that can read the daemon's memory or its
state folder can reach the sealed key, as for every secret here ([threat model](#threat-model)).

**An unclean daemon death, and the boot sweep.** The agent is a child of the daemon. After a `SIGKILL` nothing stops it: it
keeps the key in its memory, behind a `0600` socket in a `0700` folder of this user. The next boot ends it, before any new
agent starts: it lists the machine's processes once and sends `SIGTERM`, by pid, to each process that is **all of**
`ssh-agent -D -a <this plugin's own folder>/pk-<digest>.sock` (the exact command line the daemon starts, in its own
folder, so another install's agents, the person's login agent and any other `ssh-agent` have other paths), owned by the
daemon's own uid, and not the daemon itself; it waits for each to exit, then removes its socket. A list that cannot be
read ends the sweep with a warning (nothing is guessed). **The process table is never read through a program found on
`PATH`.** A `ps` planted earlier on the daemon's `PATH` (a shim folder, another install's shims) could name any same-user pid
as "ours" and have it signalled. On Linux the sweep reads `/proc/<pid>/cmdline` and `/proc/<pid>/status` directly and runs
nothing; elsewhere (macOS) it runs only the absolute system `ps` (`/bin/ps`, then `/usr/bin/ps`), sealed, and with neither
present the sweep does nothing. The pid is **read again just before the signal** and is signalled only while its command line
is still word for word the same and its owner is still this uid. **GAP — pid reuse:** between that second read and the
`SIGTERM` there is still a window of microseconds in which an exited agent's pid could be handed to another process of the
same user; the re-check shrinks it from "however long the listing took" to that instant and cannot close it (a signal by
pid has no handle to hold). **GAP:** the sweep cannot tell a leftover from the live agent of a
second daemon sharing the same state home, which cannot work anyway (one socket per project key); and a power loss takes the
agents with the machine. **`ssh-agent` and `ssh-add` are found like `gh`** (below): the `PATH` folders inside the state home
are dropped, the kernel resolves the name in what is left, an answer still inside the state home is refused, and the
program is run by that absolute path. `ssh-add -` receives the account's PRIVATE KEY on stdin, so a planted `ssh-add` would
read it; with no trusted `ssh-agent` or `ssh-add` found no agent starts, the key is sent nowhere and the ask answers 503. A clean stop ends every agent; the folder stays (a surviving ferret's paths must keep their meaning), holding no key.

**GAP — a predictable socket name.** The socket is `<state>/git-accounts/downloads/pk-<digest>.sock`: any process of the
same OS user can connect to it (the folder is `0700` and the socket `0600`, so no other user can). That is "use", above.

**GAP — SAML single sign-on.** An organisation that enforces SSO needs the key authorised once on GitHub before a push
to its repositories works; Ferretry cannot do that for the person. Each project has its own key, so it is one click per project on such an organisation (the key list at `github.com/settings/keys` has an "Authorize" button beside each). The account and project screens say so: "Ferretry made a key for this project on @login. On SAML-SSO orgs, authorise it once."

## An SSH key for any server (W3-3b: `accounts`)

**The owner adds (or Ferretry makes) an SSH key for a server; a ferret can `ssh deploy@box` and it works, and the private key never
leaves the machine's agent.** The kind is `ssh-key` (an account of its own: no password, 2FA keys or sign-ins ride on it, and a merge
that would join one with a note, recovery codes or another key is refused in words).

- **The key.** Pasted into a write-only box (an unencrypted OpenSSH or PEM private key) or **made here** (ed25519, made in the
  daemon). It is **sealed** with the account's other secrets (`ssh.seal`, role `SSH`, a masked-output role like any other). The
  public key and its fingerprint are shown and copyable; there is no route, command or log that returns the private half. It reaches
  exactly two places: `ssh-keygen -y -f /dev/stdin` (to derive a pasted public key, on stdin) and the daemon's own
  agent, over a connected descriptor authenticated against the exact spawned pid (Linux `SO_PEERCRED`, Darwin `LOCAL_PEERPID`).
  Replacing the pathname cannot redirect that established channel. Never a file, argument, environment variable or log line.
- **Servers.** `user@host[:port]` (a DNS name or an IPv4 address; port 22 is written as none) and the server's **pinned host key**.
  The owner presses "Look at its host key" (the daemon runs `ssh-keyscan` and shows each type with its fingerprint), compares a
  fingerprint with one they trust, and presses the one that matches: the daemon scans again and pins **only the key with that
  fingerprint**. **A ferret never pins a host key, never adds a server and never trusts on first use**: every one of these routes
  is a person's (`owned`), and a server with no pinned key is not usable.
- **Delivery, "through the machine".** A ferret's launch gets an `ssh` shim first on its `PATH` (the `gh` shim's pattern: a static
  `sh` script that runs `fy ssh-plan -- "$@"` and then the real `ssh` with the plan's words). The daemon decides from the ferret's
  own credential. For a destination that is a **pinned server of an account the ferret may use**, the real `ssh` runs as
  `ssh -F none -o IdentitiesOnly=yes -o IdentityAgent=<that grant's socket> -o IdentityFile=<public key file> -o
StrictHostKeyChecking=yes -o UserKnownHostsFile=<the server's pinned file> -o GlobalKnownHostsFile=none -o PasswordAuthentication=no
-o ForwardAgent=no -l <user> [-p <port>] …`. Any **other** host runs plain `ssh` with the ferret's own arguments and **no Ferretry
  identity**, so a password prompt keeps today's proved-prompt request. A pinned-server connection accepts only a small set of options
  (`-p -l -4 -6 -q -v -T -t -n -x -C -N -s` and `-o` for `ConnectTimeout`, `ServerAliveInterval`, `ServerAliveCountMax`,
  `BatchMode`, `LogLevel`); anything else (`-J`, `-F`, `-i`, `ProxyCommand`, `-L`…) is refused in words, because it could send the identity
  somewhere the owner did not pin.
- **The account switch governs use.** **Ask first** raises one just-in-time request (`accounts.ssh-grant:<ferret>:<server>`; ids and
  `user@host` only, never the account or the key); the owner's **Yes** lasts until the ferret stops, 8 hours at most, for **that one
  server**; the ask approves nothing by itself, and the answer carries the revision the request showed so one that moved grants
  nothing. **Never** and **archived** refuse in words **without asking**. No passkey is needed to use (the key is already sealed in
  the machine's agent). Owner routes: `GET /v1/ssh-grants`, `POST /v1/ssh-grants/:ask/answer`; the plan is `POST /v1/ssh-plan`
  (a ferret's, outside `/v1/accounts` because every write there is a person's).
- **Agents.** One foreground OpenSSH agent per owner-approved (ferret, account, server) grant, in a fresh daemon-created
  `0700` directory. Only the daemon chooses the path. The daemon sends the standard ADD_ID_CONSTRAINED message with
  the pinned host keys, one user and destination, and a lifetime no longer than the grant. OpenSSH 8.9 or newer is required;
  an agent that rejects the destination extension fails closed, with no unconstrained fallback. The exact child is killed
  at expiry, ferret stop, archive, deletion, key/server/pin changes, explicit switch change and daemon stop.
  A file reload refuses new grants from its start and stages Never until the old agent's exit is confirmed after TERM,
  socket unlink and KILL (250 ms grace); each retirement settles or the 2-second deadline passes before Never publishes.
  `accounts.ssh-agent-exit-unconfirmed` records incomplete cutoffs with account, server, ferret, pid and separate exit/socket
  confirmation flags, without subprocess output. Only confirmed exit guarantees an
  in-flight signature cannot finish after publication; a rejected or failed reload restores grants under the effective policy.
- **Consent.** SSH keys are Ask first / Never only. A website's automatic permission never skips the SSH grant. Website
  sign-ins cannot be added to SSH-key accounts; even an inherited automatic website rule still requires an SSH yes.
- **Audit.** `accounts.ssh-plan-issued` records a plan, never a successful SSH connection. The agent records
  `accounts.ssh-agent-started` after constrained loading and `accounts.ssh-agent-ended` at teardown, with account,
  server, ferret, reason and the number of successful signatures (zero means never signed; `unknown` when the installed
  agent's debug marker cannot establish the count). Raw debug output is drained in memory, never written, logged or audited.
  A peer mismatch refuses before the Vault opens and records `accounts.ssh-agent-refused` with names only.

**GAP — same UID.** while a grant lives, a same-user process can reach that grant's agent socket and get signatures for the ONE approved destination only; it cannot extract the key or sign for another host.

The owner-only directory prevents access by other UIDs; it does not isolate a ferret running as the daemon's UID.
The OpenSSH restriction binds the server's pinned host key and user, rather than an independently proved DNS name or TCP port:
servers intentionally sharing that host key cannot be distinguished by the agent alone. The shim still pins the configured host/port.
Interactive SSH is preserved: the ferret runs the real ssh, and the audit never claims the remote command succeeded.

**GAP — the host-key look can be intercepted.** `ssh-keyscan` runs from this machine; an attacker on the path between the machine and
the server shows the attacker's key to the daemon too. The owner's defence is to compare the fingerprint with one from a trusted
source (the server's console, a provider's page) before pressing it, and the screen says so.

## A Git account's GPG signing key (G8: `git-accounts`)

An account can sign its commits with **a GPG key instead of an SSH one** (an account signs with exactly one key; GitHub's
"Verified" badge accepts either). `POST /v1/git-accounts/:id/keys` takes `{purpose: "signing", format: "gpg"}` (Ferretry makes
an ed25519 key) or adds `keyBlock` (an armored OpenPGP secret key the person hands over, one key, no passphrase). The answer is
`{format, publicKey, fingerprint, registered, source}`: the PUBLIC armored block, never the secret one. `DELETE
…/keys/signing` stops local signing first and then removes its registration at GitHub (`DELETE /user/gpg_keys/<id>`).
The Git accounts page offers **SSH or GPG** before consent, and offers creating or changing the connected account's signing
key. SSH consent asks for no GPG permission. GPG consent adds `admin:gpg_key`, because GitHub requires that scope to delete
a GPG key (a write-only token can only add one). The consent says this permits managing all GPG keys on the account;
Ferretry only deletes its own registrations. An SSH-only connection must reconnect with GPG consent to create a GPG key.

- **No key at rest outside the sealed vault.** The private packets are generated, imported and used by OpenPGP.js in daemon
  memory. The only persistent private copy is ciphertext in `keys.json`, under `<account id>:gpg`, with the same vault
  boundary as SSH. No unsealed private key is written anywhere, including during generation or import. No route, port,
  log, audit row or environment variable carries it. A refused request never quotes the pasted key. The vault's existing
  same-user limitation still applies: someone who can read both its ciphertext and its encryption key can decrypt it.
- **An account socket and a public-only keyring.** A launch receives `gpg.format=openpgp`, `gpg.program` pointing to a tiny
  signing shim, `user.signingkey` (the public fingerprint), `commit.gpgsign` and `tag.gpgsign`. The shim forwards Git's
  payload over `<state>/git-accounts/downloads/<provider>-<id>.gpg.sock` to the in-memory signer and returns only its detached
  signature and Git's status line. The socket lives in the same private `0700` parent as SSH's sockets. It exposes signing,
  never export, and bounds request bytes, time and concurrency. A same-user caller who can open it can ask it to sign,
  just as with SSH; it is not a per-process sandbox. `GNUPGHOME` names `<provider>-<id>.gpg-public`, which contains public keys only;
  `git verify-commit` delegates to the real GnuPG with that keyring. GnuPG never imports a private key or starts a private
  key agent. The person's keyring is not used.
- **The key's user id is the account's noreply address** (`<id>+<login>@users.noreply.github.com`, which is also `user.email`):
  that is how GitHub decides a commit is Verified. A key handed over that lacks the address gains it before it is registered.
  A key that needs a passphrase, or cannot sign, is refused in words and nothing is registered or kept.
- **`gpg` and `curl` are found like `ssh-add`**: real programs outside the state home, by absolute path; without them the
  signer refuses to start. GnuPG sees public packets, curl sees signing payloads and signatures. A key already on the
  account at GitHub is recorded without its GitHub id, so
  removing it here never deletes what was not ours.
- A recorded key that cannot be served at launch switches signing off for that ferret and says so, never falling back to the
  machine's own signing key (the same rule as the SSH key).

- **Revocation survives failure and restart.** The account records removal intent before deleting its sealed entry; startup
  refuses to reload a key marked for removal. Remote failures retain the public registration id for retry, and public-file
  cleanup failures are reported. Disconnect stops local capability before contacting GitHub and names remote keys the owner
  must remove manually when remote cleanup fails. Connect, create, format selection, launch and disconnect share one account
  lock; an SSH-only reconnect cannot replace the GPG grant while its key still needs revocation. An upload is preceded by a
  non-signing registration intent: a final-record failure rolls back its known remote id, or retains that id for cleanup.
  An upload with an unknown outcome is never deleted by fingerprint alone: the app asks the owner to check the key on
  GitHub and establish ownership first. Disconnect lists those public fingerprints separately from confirmed keys that
  need removal; an uncertain upload title is never an instruction to delete a key.
  The narrowed `gh` seam refuses account-key endpoints and raw GraphQL mutations; ferrets cannot use the admin scope to
  delete other account keys. A clean daemon stop closes the sockets, drops the memory keys and removes public signer files.

The earlier GNUPGHOME design was never merged or installed; no migration needed.

## A ferret pushes and signs as the Git account its project is linked to (B4: `git-accounts`)

A ferret whose work folder is inside a project linked to a Git account (Projects keeps the link) is started with that
account's **agent socket and git settings**, and only then. One resolver decides which account
(`git-accounts/daemon/lib/account-for-folder.ts`): the folder's project, then the repository the folder is in and that
repository's own account, else the project's first account. A link to an account that no longer exists gives **nothing**
(never another account). A folder outside every project, or an account with no key Ferretry made, changes nothing.

**A folder that is no repository itself** (the project's folder above its repositories, a notes folder beside them, an empty project;
the ownership table's lines 8a and 8b, `packages/plugins/projects/contract/resolver.ts`). What Git gets is fixed when a ferret starts, so the
folder it starts in decides:

- **One account:** the repositories below the folder all have it, or (none below) all repositories of the project, attached ones
  included. The ferret gets it as if it worked in one of them: same key, same `gh`, same check of every push, the same question before the
  default branch. An empty project gives its first account.
- **Different accounts:** the ferret starts and Ferretry does not guess. Git stays the person's own, but **a push to a linked repository is
  closed**. One sentence names the repositories and says to start the ferret in the repository's own folder. `gh` is decided anew at every
  call, so it works inside one of them.
- **A folder with no account of its own above linked repositories** (a "code" folder; a project whose repositories below belong to other
  projects): the same, a push to a linked repository is closed, everything else stays as it is.
- Git over ssh to **another host** is refused in the first case, as from inside a linked repository: only the account's host goes through
  the helper.
- **Not** for a project with no linked account, for the home project, nor in the home folder itself or above: Git there stays the person's own.
  The same for any folder outside every linked project with no linked repository below it. A ferret there pushes as the person, also
  into a linked repository it walks to.

**How a push is closed** (`daemon/lib/closed-pushes.ts`): the ferret's Git reads one more settings file, which sends a push to any repository
linked on this computer to a path that cannot exist, `/dev/null/start-this-ferret-in-the-own-folder-of/OWNER/NAME`. It fails at once, before a
program or the network is asked. The person's own Git settings stay and count as before. The file is written at a start and when a project changes, so a
repository linked later is closed too. More than about 200 linked repositories: no identity instead, and the ferret is told that `git push`, `pull`, `fetch` and
`clone` over GitHub do not work there, a public repository included; a ferret that runs already keeps the list it had. A repository the scan of its
project never listed (it stops at 500 repositories, at its folder limit and at its time) is not known, so it is not closed.
**The file gone or broken while a ferret runs:** nothing opens. The start itself forbids Git ssh and https, and only the file allows them again
(as the person has them), so without it every push and fetch ends with `transport 'ssh' not allowed`; a broken file ends every Git command with
`bad config line`. The ferret is told what that means. The next start, or the next change of a project, writes the file again.
It stops a **mistake**, not a program that means to get round it. Not caught: a remote with a `pushurl` of its own, an address with a
name or token in it (such text is never written down), other capital letters or an extra slash, rare spellings without `.git` (`github.com:`, `http://`, port 443), an
`insteadOf` in the repository's own settings or in an `includeIf` of the person's, and a repository of a linked project on another host than GitHub. Closed too much: a repository called `app.git…` beside a linked `app` (names with `.github`, `.gitlab`
and `.gitops` are not), and, when the person's own settings put a token into the address, every name that begins with a linked one.
Ferretry's `gh` has no account in such a "code" folder, as everywhere outside a linked project: it says so and does nothing.

- **A ferret that runs gets the account at once, without a restart.** Every ferret has ONE settings file of its own
  (`ferret-<id>.gitconfig` in the plugin's private folder, `0700`, the file `0600`), and its start hands Git one line,
  `include.path`, at the end of `GIT_CONFIG_PARAMETERS`. A ferret of Claude is given the same words a second time, as `GIT_CONFIG_COUNT` with its
  numbered pairs, for Claude's sandbox puts its own `GIT_CONFIG_PARAMETERS` in the place of ours. No other harness is: a shell that takes every variable with
  `KEY` in its name away (dsh's always, Codex's when its person asked for it) leaves the count without its names, and Git then stops at every command. Ferrets
  puts our words behind a login's or a shell's own settings, so all of theirs stay. Git reads the file at every command. Ferretry writes it at a start and again
  whenever a project, a link, an account or a key (a GPG key too) changes, once after the daemon started, and once when a ferret's start is
  through. What could not be told then is asked again after 1, 2, 5, 15 and 60 minutes, and every hour from then on, for
  that ferret alone and by a count of its own: one that stays open for hours holds no new one back. A new ferret in a work tree outside its project's folder that starts while Git gives no answer has the person's own Git
  until that second look, about a minute: before there were files it kept it for life. It is written whole or not at all, a link in its
  place is refused, and it holds names, addresses and paths: no key and no token.

  | The folder now               | A ferret that has a file                                                             | One without a file            |
  | ---------------------------- | ------------------------------------------------------------------------------------ | ----------------------------- |
  | an account                   | that account                                                                         | that account, from now on     |
  | no account                   | no identity if it ever had an account, else the person's own Git                     | nothing: the person's own Git |
  | claimed twice, or not listed | no identity                                                                          | nothing                       |
  | above linked repositories    | the closed pushes (above), by an include in this file; the last account's name stays | nothing                       |
  | cannot be asked right now    | stays as it is (Git gave no answer about the folder, or a key is late)               | nothing                       |

  **No identity:** ssh is the managed helper, which refuses in a sentence; nothing is signed, and `git commit -S` is refused too (it would take
  the person's key); the commits keep the last account's name and address. The first line of the file says that the
  ferret once had an account, and it stays through every later state, after Restart CLI too, so a ferret whose account was taken away never
  goes on as the person. A ferret that only ever had the closed pushes has no such line: when the links go, it has the person's own Git back
  at once. Where its file cannot be used at that start, it gets no
  identity by its environment instead. (If the private folder itself is refused and the file cannot even be looked for, nobody can tell that there
  was one: the start is then that of a folder without an account, and the log says so.)
  A ferret that runs is told ONCE, when its file goes over to no identity (the second line of the file says so, and a file that is only written
  anew says nothing). One at work gets a notice of Ferretry (Git accounts) at the end of its turn. One at rest gets the sentence under its next
  message, whoever sends it: no turn is started for it. When Git works there again, one sentence says so in the same way, never as a turn, and takes
  the place of the first where that still waits. Nothing is said when an account comes to a ferret that had none, or changes.
  **The file gone:** a start with an account, with no identity or above linked repositories forbids Git ssh and https first and the file allows them
  again, so without it nothing is pushed. Where the file names an account the same words take the name away first: without the file Git makes no commit
  either, never one of the person.
  Nothing removes the small files: one stays after its ferret is gone, and holds no secret.
  The words in `GIT_CONFIG_PARAMETERS` have key and value in one pair of quotes, the spelling that a Git before 2.31 reads too.
  Names and nicknames are words of strangers, and the same file can name a program: every value goes through one writer that quotes it by Git's rules.
  **What it cannot do:** a ferret whose login sets `GIT_SSH_COMMAND` itself and that started without an account keeps that ssh until its
  next start. A ferret started before this version has no such line: it needs one restart. A ferret that started without an account has no forbidding
  words, so its file removed by hand means the person's own Git. A ferret with full access can write the file, as it can the person's own Git settings.

- **What the account is, for Git** (in the ferret's settings file; only where that file cannot be written, in the pane's environment,
  the same way as the line, and then fixed for the ferret's life). The pane itself gets `SSH_AUTH_SOCK`,
  the line and `GIT_SSH_COMMAND` (a `pane-env` launch part, `core/ferrets`' seam; plain names and paths, never a value read from anywhere). The settings: `user.name`,
  `user.email` (`<id>+<login>@users.noreply.github.com`, an address GitHub counts as verified), and, for what is
  registered: `gpg.format=ssh`, `user.signingkey=<public key file>`, `gpg.ssh.program=<a small program that names the signing-only socket itself>`, `commit.gpgsign`, `tag.gpgsign`, and
  `core.sshCommand=<managed git-ssh helper>`, `GIT_SSH_COMMAND` with the same helper, and `ssh.variant=ssh`,
  with `url.git@github.com:.insteadOf=https://github.com/`. Recorded nickname hosts are rewritten too. The helper
  calls `fy git-ssh -- <args>`, which asks `POST /v1/git-accounts/ssh/check` on the ferret's own credential.
  The daemon resolves that ferret's project and permits only exact Git pack or LFS remote commands. Fetches and LFS
  downloads may name any repository the account can read. Pushes and LFS uploads must name a recorded project repo;
  a repo's account pin must match too. Unknown commands and unresolved repos are refused, with no default repo.
  On approval the client streams git's protocol directly through SSH with the same pinned public key, agent socket,
  known-hosts file, `IdentitiesOnly=yes`, `StrictHostKeyChecking=yes`, `GlobalKnownHostsFile=none` and `-F none`.
  When SSH exits 0 for a push (`git-receive-pack`), the helper tells `POST /v1/git-accounts/ssh/pushed` (same rule, two
  seconds at most, its failure never changes git's exit status) and the daemon pokes the PR tool for that repository.
  SSH does not carry the branch, so the look reads every open PR of the repo.
  `-F none` means the person's `~/.ssh/config` (a
  `ProxyCommand`, an `IdentityFile`, `ForwardAgent`, a host alias) is never read, and `IdentitiesOnly` with that one
  public `IdentityFile` offers exactly this account's key from the agent and no key from the host.
- **In Claude Code's own sandbox** neither the account's key nor the managed helper answers: for a ferret whose Git is an account or was one,
  `git push` and `git fetch` over ssh have to run outside it. Where the settings of the launch turn that sandbox on, the ferret is told so in one sentence.
  Claude Code keeps `~/.ssh` from sandboxed commands by itself since 2.1.341. Ferretry's launch settings say the same to an older one, beside the
  person's own lists, from the ferret's next start. Outside the sandbox nothing changes, and a ferret that never had an account is as it was. This is
  no promise about a key that comes from anywhere else, and it has not been tried on macOS.
- **No secret is in the environment.** The socket path and the public key file are not secrets; the agent signs and
  authenticates and cannot hand the key over. A `pane-env` part may not name `PATH`, `HOME`, a harness home, any
  `FY_*`, `GH_TOKEN`, `GITHUB_TOKEN` or `GH_ENTERPRISE_TOKEN`, nor carry a `${secret…}` value; the launch is refused
  naming the plugin and the variable.
- **Signing shows "Verified"** because the key is registered as a GitHub _signing_ key and the committer address is the
  account's noreply address; a test proves the rule against a fake GitHub with real `git` and `ssh-keygen`
  (`unsigned`, `unknown_key`, `bad_email` are the failures). The real GitHub is owner step 5.

**GAP — a process of that ferret can push and sign as the account while it runs.** That is "use". Every ferret that
shares the project is given the same account's socket, and the key opens every repository the account can reach.

**Unlinking a project cuts a running ferret.** Its settings file says "no identity" (above), the project's key is retired and its agent ends, and the
signing-only socket in front of it then refuses. The socket is at a stable path on purpose (a ferret that outlives a daemon restart must keep its
`SSH_AUTH_SOCK`), so linking the same account again opens it for older ferrets too.

**A key that cannot be started is said in the pane, and the pane is given no identity.** When the account has a key
Ferretry made (a push key or a signing-only one) but its agent cannot be served for a launch (the agent fails to start,
or the recorded key's sealed entry is gone), the ferret still starts, with one instruction sentence that its Git account
key is unavailable; no error text is put in it. Its settings file says "no identity" (above) with the account's own name, and ssh is the
managed helper, so a push works as soon as the key does. Only where that file cannot be written, the pane's environment is given the no-identity ssh command (no
agent, no default key file, no password) as `GIT_SSH_COMMAND` AND as `core.sshCommand`, and `https://github.com/` is
rewritten to ssh so a host credential helper is not used; signing is switched off: every Git setting that makes Git
sign by default (`commit.gpgsign`, `tag.gpgsign`, `tag.forceSignAnnotated` and `push.gpgSign`, the four git-config(1)
names that do so) is `false`, as settings and as the END of `GIT_CONFIG_PARAMETERS`, which Ferrets appends to a login's
own value and Git applies last, so a login's parameters cannot keep any of them on. Git reads `GIT_SSH_COMMAND` before
`core.sshCommand` before `GIT_SSH`, and the part is merged AFTER the login's environment, so a login's own
`GIT_SSH_COMMAND` or `GIT_SSH` does not win. A `git push` run with that environment over ssh therefore fails
instead of succeeding as this machine's own ssh identity. What this is not: it is the environment the pane is _given_,
not a sandbox. A process of the ferret can set its own environment or pass its own `git -c` or `ssh` options, and
an ssh agent socket a login set stays in the environment (ignored by `IdentityAgent=none`, not removed). A slot that
holds the person's OWN key is not blocked: it was never Ferretry's. An account with no key Ferretry made (none, or the
person's own) is launched exactly as before and gets no sentence. Only the unavailable-key case changes the
environment. A served push key sets both `core.sshCommand` and `GIT_SSH_COMMAND`, so a login's own command cannot
accidentally bypass the helper. Projects without a connected account, and plain folders outside every linked project, keep their own Git setup (a push to a linked repository apart, above),
unchecked, until setup.

P7 closes the linked-account gap by giving every linked project a Ferretry SSH key at link time and removing own-key
mode for linked projects. Until P7 is connected here, a linked account with an own key or no managed push key gets no
SSH helper and keeps unchecked Git. The pane still receives `SSH_AUTH_SOCK` for signing, and that socket is the
signing-only proxy: it lists identities and signs an SSH signature blob, and refuses SSH authentication, so a Git client that
uses it directly cannot push. The way past the helper is the declared GAP above (the real `.sock` beside the proxy's `.sig`).

**GAP — the folder is judged by its spelling.** The resolver compares paths as written; a folder reached through a link
is not matched to a project registered under the link's target.

**GAP — the host's own key.** An account whose key the person already had is not given to a ferret at all (the host's
agent is not inherited by a pane); such a ferret pushes with no key.

## Ferretry's `gh`: the connected account, used never read (B9: `git-accounts`)

A ferret's `gh` is a shim (B10, below) that asks the daemon to run the real `gh`. B9 is the daemon half:
`POST /v1/git-accounts/gh/run` `{argv, cwd, account?}` answers `{exitCode, stdout, stderr}` (both streams masked) or
`{refused: "<one sentence>"}`. The daemon starts `gh` with the account's token in **that child's** environment only, in
an empty private folder, with an empty `gh` config, through `GitAccountsApi.run` (the seam described under "A Git
account's token"). The token is never in the ferret's environment, never in a response, a log or the audit.

**What a ferret may do on GitHub: the rows (`acts` in `config/git-accounts.yaml`).** One table (`contract/gh-acts.ts`) names every
`gh` command and REST write, and each row stands at Off, Ask me or On: a row the file does not name stands at its start value, so a
machine with no file behaves as before. `gh api` follows the same rows as the command, and a GraphQL text needs every row that
looks. The rows bind **ferrets only**: the person's own `fy gh` keeps the start values. Three places ask them, and the seam
(`GitAccountsService.run`) is the authority: it reads the file in effect at each call, and again right before the send, so a row
changed to Off while a run waits is seen. Ask me asks the person (below), or is refused with a sentence where no question exists. `merge` has no row in the file yet
(its own consent gate decides), and Delete has no On.

- **A change towards On is a loosening, held for the owner**, judged on the value in effect: removing a line, the `acts` key or the
  file is a loosening for a row that stood at Off, and a first file that names a row above its start is held. The held change says which
  row and from what to what. A change towards Off applies at once.
- **A file that does not check** keeps its last good version, but never looser than the start value, row by row. With NO version in
  effect (damage) every row that writes is closed, a merge included, with a sentence naming the file; the rows that only look stand as
  they start.
- **What this does not stop:** a ferret's shell runs as the same user, so a `gh` started by its full path with the person's own sign-in
  on that computer, or the person's own SSH key, is outside Ferretry's `gh` and outside these rows, today and after.

**The question at Ask me.** A ferret's command whose row stands at Ask me goes to the person as one agenda question with `Allow this command` and
`No`. Asked for: `workflow run|enable|disable`, `release create|edit|delete|delete-asset`, `variable set|delete`, `secret delete`,
`label delete` and `issue delete`; and the everyday ones: `pr create|edit|comment|review|close|reopen|ready|update-branch|lock|unlock`,
`issue create|edit|comment|close|reopen|lock|unlock|pin|unpin`, `run rerun|cancel` and `label create|edit`. Refused at Ask me, with a sentence: `release upload`, `cache delete`, gists, GitHub projects, a new
repository, `secret set`, and `gh api` (the sentence names the plain command: one form is shown, bound and sent).

- **Nobody is asked about what is refused anyway**: folder, account, project, repository, flags and Vault values are judged first, and all of
  them again right before the send.
- **Shown = bound = sent.** The final command is made before the question: the repository, a release's target as a full commit, a workflow's
  branch or tag. That one is shown and bound by its full name (`refs/heads/…`) and sent by its short one, the only form GitHub's documentation
  names; a name that can mean two things is refused. `label delete` gets the `--yes` without which `gh` refuses it; an empty variable is refused. A release is refused while a draft has the same tag. That list is shown whole (a long text in a tab of its own; what cannot be shown whole is refused, never cut), and the yes is bound
  to its hash together with what GitHub had then: the commit of the branch or tag, the release and its files, the value and time of a
  variable, the label, the issue. It is read again right before the send; a difference is a new question. What a ferret wrote, and every name
  from GitHub, stands in code it cannot close, with unseen signs written out.
- **What nobody can take back stands first** ("This cannot be undone.", "Seen by everybody, at once."), and its `Allow this command` is drawn as a danger, `No`
  calm. A workflow says first that what it publishes or costs cannot be taken back, and keeps the ordinary button: the run itself can be stopped,
  and most workflows are tests, so a red button at each of them would soon mean nothing. The page knows it by the raise key (`right-questions.ts` in Asks), never by the words. A swipe or a key never answers a question.
- **The question stays open for up to 24 hours**, and closes when its ferret ends or takes it back (`gh ask` lists a ferret's open questions,
  `gh ask back A12` takes one back). At most three per ferret are open at once. The same command asked again is the same question, after a
  restart too.
- **A yes counts once, for 30 minutes from the press**, and only from a paired device; words beside it are no yes. It is written down as used
  before the send, so a send that failed is not repeated by it. A No holds 30 minutes. The ferret is told and runs its command again.
- **The seam stays the authority.** It opens the row for one pass that only the daemon can make, for this account and this very command, used up
  at the seam's last look at the rows. Off, or a file that cannot be read, closes the command whatever was answered.
- What is kept is one small file per ferret (`state/git-accounts/gh-asks/`): hashes, the question's number and whether it was used, never the
  command. A question with the long buttons also keeps the row, the repository, the account, the project and who can see the repository. A yes counts only
  through it. A file that cannot be read is no question: the person is asked anew.
- **"For 1 hour" and "For today"** stand under `Allow this command` and `No` where a later command can do little harm. They let the shown command through, and until
  they end also what the same ferret does later in the same row, project, account and repository. "Today" ends at the next midnight on that computer's clock,
  told on the page as the hour of the device that reads it when the two stand in different zones
  (not offered in the last hour before it). Only the commands of a closed list have them (`LEAVABLE`, `gh-ask/leave.ts`): the everyday ones, without
  `pr review --approve` and `--request-changes`, `pr close --delete-branch`, `pr edit --base` and `run rerun`; a command of two rows at Ask me is asked too. In a
  repository everybody can see, the question says that everybody reads what is written before the person does.
- **The leave is the person's answer, never the file.** At every command, and again right before the send, the agenda is asked: is this question about this
  ferret, does its raise key hold this row, repository, account, project and visibility, did a device that is still paired press a long button, and is
  now between that press and its end. All refusals run as before, and what is sent is the daemon's own plan of the command.
- **What stands allowed is shown** in Settings › ‹machine› › GitHub, above the rows, and above the message box of that ferret's chat: the row, the repository, until when, and
  "Take back" (`GET` and `DELETE /v1/git-accounts/gh-leaves`, `fleet.use`, a person's; it only takes away, so it asks for no passkey). The ferret is told.
- **What ends a leave early:** "Take back", its ferret ends or gives it back (`gh ask back A12`), the device that gave it is removed, who can see the repository changes,
  or its row leaves Ask me: that ends it for good, also when the row comes back. The security log has a line when it is given, when it is taken back and for each
  command sent under it. **GAP:** a row turned Off and back in the file while the daemon does not run is not seen.
- **GAP:** a workflow starts on a branch or tag, never on a commit, so a push in the moment between the last read and GitHub's start is not seen.
  The same holds for `pr create`, `pr review` and `pr ready`: GitHub takes the branch as it stands when the command arrives. With
  `pr close --delete-branch` a push in that moment goes with the branch.

**Which account, which repository.**

- The account is B4's one resolver (`accountForFolder`) on the `cwd`: folder → project → the repository's own account →
  the project's first account; above the repositories, the one account they all have. Outside a project linked to an account the call is refused with "This folder is in no
  project linked to a GitHub account… Link one on the project page." **The host's own `gh` is never a fallback.**
- **A ferret may only name its own folder (or one below it)**, checked against the folder Ferrets recorded for that
  ferret (its real path), so it cannot pick a neighbouring project's account by naming that path (but see the GAP below on a broad folder). The account is also resolved from the ferret's OWN folder, and a `cwd` that resolves to a different project or account (a project nested below the ferret's folder) is refused, so a nested project cannot lend a ferret another account. A ferret may not
  pass `account`; the owner's own shell may (by login or id).
- **The repository is the project's record** (`repos[].remote`, written by Projects' scan, `github.com` only), passed as
  `-R OWNER/NAME` unless the argv already names one, and filled into a `gh api` endpoint's `{owner}`/`{repo}`. **No file
  in an agent's folder is opened**: not `.git/config`, not `.git/HEAD`. So a repository's own git config (`core.fsmonitor`,
  `core.sshCommand`, filters) and hooks can never run with the token, and a remote an agent edited changes nothing. A
  consequence: above exactly one repository that one is taken by itself; above several the refusal names them (up to ten) with their
  accounts, and `gh` works inside one or with `-R`. `gh pr create` needs `--head <branch>` (the client fills it), and a folder the project has not scanned
  needs `-R`.

**The policy** (`gh-policy.ts`, pure) stands in front of the seam and says what to do instead:

| Form                                                                                      | Answer points to                                                     |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `auth` (anything but `auth status`), `auth status -t/--show-token`                        | "Ferretry's gh never shows its token"                                |
| `auth status`                                                                             | answered by the daemon from the account record; no run               |
| `--version`, `help`, `--help` anywhere                                                    | bound gh runs without a token or linked account, with empty config   |
| `config` (any)                                                                            | nothing to configure                                                 |
| `extension`/`ext`, `alias`, `codespace`/`cs`, an unknown top-level name                   | not available                                                        |
| `pr checkout`/`co`, `repo clone`/`sync`, `gist clone`, `run download`, `release download` | "use git: `git fetch origin pull/12/head:pr-12 && git switch pr-12`" |
| `--hostname` (any)                                                                        | github.com only                                                      |
| `--body-file`, `-F` with `pr` and `issue`                                                 | read on the ferret’s side and sent as text                           |
| any other `--body-file`, `-F`, `--notes-file`, `--input`                                  | pass the text itself                                                 |
| `--jq`/`-q` (including `--jq=…`, `-q…`)                                                   | separate bound jq/gojq; empty environment; JSON stdin only           |
| `--template`/`-T`                                                                         | use --jq instead                                                     |
| `pr create` without `--head`, or with `--fill`                                            | give `--head`, `--title`, `--body`                                   |

**The seam stays the authority.** `GitAccountsApi.run` (B1) checks every call again, the commands by the same table and the flags by its own
rule; its sentence is passed on when it refuses. Opening a row needs a security review of its own.

Bounds: 120 s per stage (gh and any tokenless formatter; a followed run, `run watch` or `pr checks --watch`, gets the seam's 300 s ceiling); at most 4 runs at
once per ferret (including help/version, even with no linked account); **4 MiB per stream, enforced where the output is read**: the seam runs `gh` through the kernel's
capped reader (`spawn.runBytes`, 4 MiB each for stdout and stderr), so a huge `run view --log`, `pr diff` or
`api --paginate` never sits whole in the daemon's memory. A stream that was cut ends with `[output cut]`, and the scrub
runs on the kept text AND drops any tail that could be the start of a token (the account's own, or a `gh?_…` /
`github_pat_…` shape the cut left too short to match), so a token split at the cut never reaches the caller. Governance: a ferret on its own session credential, or a paired device with
`secrets.use`. **Audit** `git-account.gh.run` (also for a refusal): the account id, the command as two plain words, the
repository, the exit code and the ferret id; no other argument, no body.
Each paired device has its own allowance of four concurrent runs, shared by its sessions. A ferret has its own four,
and the owner's CLI has a separate four, so one busy device cannot use up another caller's allowance.

**What it protects against:** a ferret printing, copying or keeping the token (`gh auth token`, `gh auth status -t`,
`gh config get oauth_token`, `hosts.yml`: the child's config folder is empty and removed); a token in a transcript; the
host's own `gh` sign-in being used by ferrets; a repository's own git config or hooks running with the token.

**What it does NOT protect against:**

- **Use.** Any ferret in a linked project can do whatever the `repo` scope allows through the commands that pass both
  lists, as the person: read every private repository, and comment, close or re-run in the project's repos, and merge only with consent (below). A
  prompt-injected ferret can use it the same way.
- **A child can still see its own environment.** The `gh` child holds the token, and so does anything `gh` starts. The
  known ways are closed (no extensions, aliases, editor, browser or pager; no `git` in the agent's folder; the daemon's
  `PATH`), but `gh` is a large program and a new flag on an allowed command is not checked here.
- **An agent reading the state home.** Like every holder here: a ferret's own shell runs as the same user.
- **The credential's scope is the whole account.** GitHub cannot narrow this account's credential to a project.
  Ferretry fences ferrets' SSH pushes and `gh` writes against the project's recorded repositories and their account pins.
  The person's own `fy gh` calls keep the account seam's checks but are not fenced to project repositories.
  `-R`, positional PR/issue URLs and non-GET REST endpoints are checked; fields without an explicit method mean POST.
  An unresolved write target is refused. Reads remain open to any repo the account can read.
  REST writes use a method-specific list of PR, issue and CI operations; forks, transfers, settings, hooks, keys,
  collaborators, contents and Git refs are refused. GraphQL queries remain readable; raw mutations remain refused by
  the account seam. SSH compares the requested repository name; it does not verify where GitHub redirects that name
  after a repository transfer.
  **This stops accidents, not a hostile ferret using the person's own keys by full path**, or deliberately invoking
  SSH itself with an already available agent socket. It is an application check, not a process sandbox.
- **GAP: a folder decides the account, and a ferret's folder can be broad.** A ferret may name only its own work folder
  or one below it, and `gh` runs as the account of the ferret's **own** work folder (the first account the resolver
  finds for it), the same as B4's SSH. A ferret whose work folder is a **parent of several projects** cannot select a
  nested project's account by naming that project's folder: when the named folder resolves to a different project or
  account than its own folder does, the run is refused. A child ferret **started in another project's folder** still
  gets that project's account for its own folder. Ferretry does not claim a ferret cannot use another project's
  account: it claims a ferret cannot pick one by naming a path other than its own work folder's.

**One table says what a ferret may do on GitHub** (`packages/plugins/git-accounts/contract/gh-acts.ts`): every command and every REST write has a
row, and the sentences, the seam and the project fence ask the same table, so `gh api` follows the row of the command, reading and writing. A
GraphQL query can ask for everything at once, so it needs every row that looks. Of headers a ferret sends `Accept`, `X-GitHub-Api-Version` and
`If-None-Match` only. **What no row names is
refused**: a command a later `gh` adds, an unknown path, a GraphQL mutation, commit statuses and check results. Open by itself: pull requests, issues
and CI as before, marking a draft as ready, updating a branch, labels, pin and lock, and all reading (variables, the NAMES of secrets, workflows, rules,
caches, gists and projects too). At Ask me from the start: starting a workflow, releases, a new repository, setting a variable or a
secret, and deleting; Off: gists and GitHub projects. The refusal names the row. Never: the token, `gh`'s config, extensions, aliases.
**Updating a branch** writes the pull request's own branch, so it is read right before: a branch in another repository is refused, and one that is its
repository's default branch is a push to it, which only the person lets through; GitHub gets the commit that was read and updates no other. **A text from a file** (`--body-file`, or `-` for standard input, up
to 65,536 characters) is read by the ferret's own process with its own rights and sent as text; the daemon opens no file a ferret names. A command
that holds a value of the Vault is refused, wherever in it the value stands. **GAP:** `gh pr close --delete-branch` deletes a branch and is open, as a
`git push --delete` is.

Followed runs are capped at the seam's 5 minutes, not 15. The repository comes from the last scan, so a folder
whose remote changed since reads the old one until Projects rescans.

### A ferret merges only with consent (owner, Q4 and point 21: `git-accounts`, `pulls`)

**Only a LEAD ferret merges, never a helper, and the lead decides when: the owner is asked only where he wrote "Ask me first" on the
project or on the pull request’s TOPIC, or where that cannot be read.** **The judge's pass on the head is no condition of any of it** (the lead decides when a pull request is merged and whether anybody reviews it; the rounds are a tool it may use). `gh pr merge` and REST writes to merge resources are **a ferret's merge**. P8's project
repository fence runs first; ambiguous merge writes and raw GraphQL merge mutations are refused. The consent gate constructs
the dispatched command from the checked repository, PR number, method and full SHA. Consent is checked in one place
(`GhRunner` asking `MergeConsent`), on the PR as GitHub has it right now, in this order, and the first answer wins:

1. **`never`** in the project's settings (`consent.merge`) refuses, whatever else says. Nothing else is read. This and the helper
   rule (2) are the FIRST checks of the `gh pr merge` gate, before any flag is judged and before GitHub is asked anything about the
   pull request, so a helper whose PR GitHub cannot find is still told to hand it to its lead. Taking an auto-merge back
   (`--disable-auto`, strict argv) is its own path and needs no consent. Raising it
   (never < ask < always), including deleting `never`, is a **loosening** held for the owner's confirm (`docs/config-files.md`).
2. **A helper refuses.** A ferret that has a lead (Ferrets' lineage: it has a parent) is refused before anything is read or
   asked, with a sentence telling it to hand the PR to its lead (`fy send <lead> …`). Nothing outranks it: not `always`, not a
   CLAUDE.md line, not a grant on file. A ferret Ferrets cannot place is not read as a lead. The refusal is audited like every
   merge refusal, with `reason: helper`. Cancelling a queued auto-merge merges nothing and stays allowed.
3. **The judge's pass is not asked for.** Nothing in this list reads it: not the topic grant, not the owner's yes, not the last
   look before a send, and no other reviewer is asked for in its place. A pull request whose task never ran rounds, or that no
   task links, is decided by 4 and 5 like any other. The one place that still reads it is the merge box (`GitAccountsApi.mergeReviewed`,
   `daemon/lib/merge-grant/review-proof.ts`), which tells the person whether the rounds passed this head.
4. **The owner's topic grant** (source `topic-grant`, D18). "Keep experimenting, running specs and merging on its own" on a topic
   (`autonomy: own`; `fy topic autonomy <id> own|ask`, or his answer on the topic's agenda) is the grant. Git accounts stores
   nothing: the rule (`daemon/lib/merge-grant`) reads it at the moment of the merge and again as the last step before the send.
   It covers a pull request only when all of this holds:
   - every task on the board can be read, and at least one open task links the pull request (Board's merge gate);
   - **every** open task linking it is on a topic that runs on its own, so linking a pull request to a task of a granted topic
     does not carry another topic's work in with it;
   - the lead holds each of those tasks (owner or assignee), or the task above it.

   Anything missing, unread or switched off is not a refusal: 4b says whether the owner is asked (5). A task on no topic is under no grant. Inside the grant there are no further rules: the lead decides when a change is risky enough to ask him anyway. The
   merge goes out as the **same immediate, head-checked REST merge as the owner's yes**: never `--auto`, never a queue, and a
   head named with `--match-head-commit` is a precondition.

   **The old per-session grants have ended** and nothing is migrated: a yes to one ferret for one session is not a yes to a
   topic. `fy merge grant` (and `PUT /v1/git-accounts/merge-grants/:ferret`) refuses and names the topic verb;
   `fy merge grants` lists the old records only to say they allow nothing; `fy merge revoke <ferret>` deletes one.

4b. **Nothing written: the lead decides** (source `lead`, no question, with or without a task on the board). It holds when the
project's setting is `always` or says nothing (an absent setting reads as `always`), no topic of the pull request carries the
owner's word "Ask me first", and every task that links it can be read (no task, or no board, is nothing written). The merge goes out
as the same immediate, head-checked REST merge as a topic grant: never `--auto`, never a queue, and a head named with
`--match-head-commit` is a precondition. A direct push to the default branch is decided the same way, except that **deleting it, or a push that overwrites what it holds, is deleting for good and asks the owner always**: a push overwrites when its old commit is no ancestor of the new one, read with one git call in the ferret's folder (`merge-base --is-ancestor`), and a commit the folder does not know, or a failed read, counts as overwriting. The topic's word is read only
while Topics is on for the ferret. **GAP, going live:** no setting says that merging here makes something go live, so none is read and
nothing is guessed; `ask` on the project or the topic is how the owner keeps such a merge for himself.

5. **The owner's yes to this one merge**, where 4b did not hold (the project says `ask`, a topic says "Ask me first", or something that
   might say so cannot be read): one yes/no question on the agenda ("<ferret> wants to merge <repo>#<n>"), bound to the
   requester, PR and full head commit. One-time consent sends an immediate REST merge pinned with that full SHA; caller pins
   are replaced. It cannot enable auto-merge or join a queue: use GitHub to queue it. The deadline is 30 minutes from the
   ask's creation; expired asks close and a new ask has a new id. An atomic persisted claim spends the answer BEFORE dispatch,
   even when delivery fails or is uncertain, and survives a daemon restart. A spent yes buys nothing more: the next run asks
   him anew. A new head asks again. The ferret's call waits for the answer and
   otherwise says "still waiting"; it runs the same command again. Only an answer from the owner (the host or a paired device)
   counts. `--auto` is never a ferret's. Raw API merge commands go out only where 4b or the topic grant holds. Cancellation is exempt only with strict cancellation-only argv.

**Standing consent allows and refuses nothing.** `consent.merge: always` and a plain "may merge" line in `CLAUDE.md` or
`AGENTS.md` on the repository's DEFAULT BRANCH (read through the account seam, pinned to the branch head's commit, cached for a
minute for display) are **standing consent**: the project page shows them with their file, line and commit, and the status read
(`GET /v1/git-accounts/merge-consent/:project`) names them, and they change nothing: the lead decides with or without them (4b). A file in a ferret's folder or branch is never read, because a ferret can edit it. The reader fails closed: only a
plain grant counts (`you may merge`, `ferrets may merge`, `agents may merge`, `AI may merge`, `Claude may merge`, `Codex may
merge`, `assistants may merge`); a line addressed to maintainers or contributors does not count. A line with a condition it cannot
check (`only`, `if`, `after`, `ask first`) does not; one line that says no (`never merge`, `may not merge`) anywhere in either file
vetoes it; text in a code fence or an HTML comment or a quoted block is an example, not a rule; GitHub unreachable is "no
standing consent". The original line is shown.

**Never over a block.** Every ferret merge is pinned to the head commit it was decided on (`--match-head-commit <full sha>`, or the
REST `sha`): GitHub refuses it if the PR moved on, so what merges is what was checked or shown, and a branch's own rules (required
reviews and checks, queue) still apply because `--admin` is never a ferret's.

Every ferret merge is audited with the source of its consent (`topic-grant` with the task, `lead`, or `owner-yes` with the ask; ids only).

**A person's merge** is a different act: `POST /v1/pulls/:project/:repo/:number/merge`
(person only, `secrets.configure` step-up, once per request id, recorded BEFORE it is sent and again with GitHub's answer, pinned
to the head the page showed) through `GitAccountsApi.mergePull`, the seam's one `PUT`. Nothing counts as merged until GitHub
says so; GitHub's refusals are re-worded ("needs another reviewer", "checks have not passed", "stale head").
A press on a **merge box** is the same act with more to match: the branch it goes into travels with it, and the daemon reads the pull
request again right before it sends (project's switch, open, head, branch, way of merging, checks, reviews, order). **GAP, GitHub's limit:** it takes only the
head with a merge, so a pull request turned to another branch in the moment between that read and the merge is not caught.
Person merges through `fy gh` / `POST /v1/git-accounts/gh/run` also require `secrets.configure` and an atomic passkey claim;
they record a merge intent before sending and the result afterward.

**A person's queue join** is the same kind of act: where the branch has GitHub's **merge queue**, the Merge button means "join the
queue" and sends `POST /v1/pulls/:project/:repo/:number/enqueue` (same guards, same two audit lines, with `queue: true` in the
detail) through `GitAccountsApi.enqueuePull`: the one `enqueuePullRequest` GraphQL mutation, whose text is fixed in Git accounts
(`api()` still refuses every merging mutation, this one included) and pinned to the head the page showed. The queue spot comes from
`GET …/merge-state`. A required review the account cannot give (it wrote the pull request) shows as "needs another reviewer".

**GAPS.** The queue spot is read when the page opens and when it changes; it is not polled on its own (no new poller, Q5). The
suggestion from `CLAUDE.md` is only as good as the default branch's protection: anyone who can push to it can write the line (it allows nothing by itself now). A project with
several repositories gets one standing answer per repository from `CLAUDE.md`, and one setting for all. A lead that may attach its own task to a granted topic has that topic’s grant for it (the topic’s word is read, not who put the task there). A push straight to the default branch has no pull request, so no topic covers it: it asks him where the project says `ask` and for a deletion or an overwrite, and the helper asks only once Git has finished listing what the push changes.
SSH write access can still integrate code by pushing to the default/base branch or change its consent file; protect those
branches and require review in GitHub. P8's REST allow-list refuses repository settings, contents and git-ref writes.

## The `gh` on every ferret's `PATH` (B10: `git-accounts`)

B9 is the daemon half of Ferretry's `gh`; B10 is what makes a ferret reach it. **Every** ferret gets an empty managed
`GH_CONFIG_DIR`, linked project or not, so the host's GitHub sign-in is ignored everywhere. When shim repair fails,
unlinked panes still receive that closed config; linked launches refuse. If the closed config cannot be prepared,
the launch refuses too. A successful repair supplies:

- **A shim first on its `PATH`.** `<state>/git-accounts/agent-homes/gh/shims/gh` (`0755`, in the plugin's own private
  folder; repaired at every daemon boot and before each ferret launch) executes the canonical installed client,
  followed by `gh -- "$@"`. System clients and every canonical ancestor must be root-owned
  and not writable by the daemon's user (ACLs included). The product client beside the running daemon's canonical
  executable is also trusted, supporting the installer's user-owned `~/.local/bin`; it is bound to its file identity.
  The real `gh` and its `git` dependency have the separate fixed package-manager exceptions described below.
  Group/world write is refused except on root-owned sticky
  directories such as the multi-user Nix store: those protect root-owned entries and must still be unwritable by
  the pane user. The canonical basename must retain the client name: a planted client-name link to a system shell
  or interpreter is refused too. An executable planted in a worktree, downloads, a state
  folder or `/tmp` is refused unless it is the running daemon's own install. A preview pane need not find that client on its own PATH. `fy gh` sends the argument list and the folder to
  `POST /v1/git-accounts/gh/run` on the ferret's own credential and prints the masked answer with `gh`'s exit code. It
  has **no policy of its own**: the daemon (B9, then the seam under it) decides, so nothing here can widen what runs.
  Outside a project linked to an account the shim answers with B9's sentence and starts nothing, except local help and
  version requests. Those invoke only the bound gh, without a token, in the private empty config; help flags are
  rebuilt as `gh help` with plain topic words so no unrelated option or command runs.
- **An empty `GH_CONFIG_DIR`** (`…/agent-homes/gh/pane-gh-config`: no file in it, mode `0500`, emptied again at every launch), so a
  _real_ `gh` reached by accident (a shell rc that rewrites `PATH`) finds no sign-in and has nowhere to save one, instead
  of reading the host's `~/.config/gh`.
- **It fails closed for linked projects.** Discovery or repair failure refuses a linked pane launch with **GitHub client unavailable**. This
  also covers an old shim already on the inherited PATH. An unlinked project launches normally without adding a shim.
  Each invocation checks the canonical client's device,
  inode, size, nanosecond modification/change times, owner and mode using the daemon's own Bun runtime and no-follow
  `fs.lstatSync` before exec; no external `stat` executable is required, including on NixOS. The daemon's checks use
  its in-process filesystem adapter. The shell shim must recheck after launch on every invocation, so it invokes that
  same absolute runtime with `BUN_BE_BUN=1` (also for compiled `fyd`), independent of the pane's PATH;
  a mismatch, a missing client or a symlink replacement refuses with the same sentence and executes no client.
  The shim and config have separate exact managed directory scopes. Publication cannot follow a link into a sibling;
  **Known gap — cleanup races:** config cleanup validates a directory, lists it, and removes its entries with separate
  path resolution. It does not hold that directory's identity through removal; a same-user swap between validation and
  removal can redirect cleanup. On macOS `setMode` also has a path-based fallback. Closing these races requires the
  shared kernel identity-bound removal work (K1); the separate managed scopes alone do not close them.
- **One instruction**: `gh` here is Ferretry's; it acts as the linked account; it refuses `auth`, `config`, extensions,
  aliases, codespaces and commands that check out or clone; use `git`.
- **A computer without `gh` gets Ferretry's own** ("Ferretry's own `gh`", below): nobody is asked, and nobody installs anything.

**The pane never holds a token.** The part sets no `GH_TOKEN`, `GITHUB_TOKEN` or `GH_ENTERPRISE_TOKEN`, and the launch
refuses any `pane-env` part that names one (or `PATH`, `HOME`, a harness home, any `FY_*`, a `${secret…}` value). The
only way a part changes `PATH` is `pathPrepend`: absolute folders put first, then the `PATH` the pane already has (its
login's or a shell part's, so a devshell's tools stay), else the daemon's own `PATH` (the system folders when it has none). A relative folder, a `:`, a control character or a `..` step refuses the launch naming the
plugin.

**A project shell goes in front of the pane's `PATH`, never in its place.** A launch that enters a built shell (Shells' `shell`
part) has the shell's folders first, then the `PATH` the pane would have had without it (its login's, else the daemon's, else the
system folders), each folder once, an empty entry dropped. A nix shell's `PATH` holds `/nix/store/…` folders only, so replacing
the pane's with it left the ferret with no `fy` (no tool server, no `fy signal done`) and the launch with no `tmux`. `tmux`, which
the launch hands the ferret's whole environment to, is started by the absolute path the daemon's own `PATH` gives
(`kernel.paths.which`), never found on the shell's: a shell that carries a `tmux` of its own can not become the server that holds every
pane. A launch that fails on a thrown error logs one line: the step it was in and the error's class, never its text.
**GAP — a shell with its own `fy`:** the shell's tools win, so a program named `fy` in the shell is found before the ferret's own
client and `fy signal done` reaches that program. The cure (a folder in front of the shell holding only the ferret's own client) needs
a file the `sessions` root can not make executable (it keeps `0600`) without `permissions.setMode` for Ferrets: a contract change,
tracked as its own branch. **GAP — the limits wrapper:** the ferret's `env` and `systemd-run` (the limits wrapper) are found by the
pane's `PATH`, shell first, so a shell that brings its own runs that one in its pane.

`fy gh` also names the ferret's branch for `gh pr create`: it reads `.git/HEAD` as _text_ from the ferret's own folder
(it runs as the ferret) and adds `--head <branch>`. In a linked **worktree** `.git` is a file; its `gitdir:` line is read
as text and the `HEAD` there is the worktree's own branch (never the main checkout's). Each of those files is `lstat`ed
first and read only when it is a regular file (a symbolic link counts when it points at one): opening a FIFO named
`.git/HEAD` would block the verb for good, so such a name adds nothing and the argv goes on unchanged. **GAP — `lstat` then
open:** the ferret can swap the file for a FIFO between the `lstat` and the `open`, and that one `fy gh` then blocks. It
is a self-denial of service (the ferret hangs its own verb, which runs as the ferret; the daemon and every other caller are
unaffected, and no data is read from anywhere the ferret could not already read), so it is declared rather than closed.
The daemon never opens a file in an agent's folder.

`fy gh` sends the daemon `gh`'s argv alone: its own `--account <login>` and the outer `--` are removed, and everything
after the first `--` is passed byte for byte. It waits for the daemon's own budget (5 minutes for a followed
`pr checks --watch`, plus a margin), not the CLI's default 60 s.

**Which `gh` gets a token.** The daemon never starts `gh` by bare name. Both `gh` and `git` are selected in fixed order:
`/opt/homebrew/bin`, `/usr/local/bin`, `/home/linuxbrew/.linuxbrew/bin`, Ferretry's own Nix profile
`~/.local/share/ferretry/nix/now/bin` (only for the daemon of the default home), the owner's `~/.nix-profile/bin`,
`/etc/profiles/per-user/<OS username>/bin`, `/nix/var/nix/profiles/default/bin`, `/run/current-system/sw/bin`, then
`/usr/bin` and `/bin`. Arbitrary pane/daemon PATH entries do not enter that list. Canonical Homebrew/Linuxbrew targets
must stay in the fixed prefix's bin or the matching gh/git Cellar package; Nix profile links must resolve into the store.
Those package-manager installs may be user-owned. System installs otherwise require a root-owned, non-writable chain.
Links into worktrees, downloads, state, temporary or arbitrary project folders are refused. Immediately before exec it rechecks both programs'
device, inode, size, nanosecond modification/change times, owner, mode and
the canonical installation location (and the non-writable chain for ordinary system installs); a mismatch refuses
without starting a credential-bearing child. The reason: a ferret pane's `PATH` starts with the shim folder, a file the
ferret can rewrite, and `fy daemon start|restart|update` run from a pane would write that `PATH` into the service unit.
The CLI therefore also drops every state-home folder from the `PATH` it writes into the unit, plist or direct-start
environment. The `gh` child gets only the canonical bound `git` and `gh` directories, then `/usr/bin:/bin` (deduplicated).
The bound git directory comes first so a different git beside gh cannot shadow it. This supports separate Nix-store
packages and user-owned Homebrew locations without inheriting pane/profile directories. User-owned programs outside the
fixed package-manager locations are refused. The service-unit filtering and execution-time binding cover different starts.

**Ferretry's own `gh`.** Where the computer has no trusted `gh` of its own, Ferretry brings GitHub's release: one version, pinned per system
by size and SHA-256 (`daemon/lib/gh-release.ts`, never "latest"), from github.com and its two file hosts alone, with no token in the request.
It is fetched without a question (about 15 MB) once a project is linked to an account: at the daemon's start, when a project is linked, when a
ferret starts in one and when its `gh` finds none; that call waits up to a minute. One download at a time; after a failure the next try
waits 1, 5, 15, then 60 minutes, and the project's GitHub settings say why, with "Try again". It lies in this plugin's own folder, which is on
nobody's search path and is **not** put into the `PATH` of the `gh` child: a `git` planted beside it is never found.
`gh`'s own usage numbers are switched off (`GH_TELEMETRY`) wherever the daemon starts a `gh`, the computer's own included.
A ferret can write in that folder, so the place proves nothing: the whole file is compared with the SHA-256 compiled into the daemon right
before EVERY start, never remembered by time or size, and one that differs is thrown away and fetched again. **What this claims is only that the
program is the right one, never that the token is safe from a ferret:** between the look and the start a process of the same user could change
the file, and such a process can read the token from the `gh` child's own environment anyway. A sealed copy in memory (Linux) would close that
moment and is worth it only once the token leaves the environment. A trusted `gh` of the computer comes first however old it is. A new version
of ours, its security fixes included, comes with a Ferretry release; a nightly row reminds us when the pin is older than 60 days.

**`fy gh-doctor`** (run in a pane) warns when `command -v gh` is not the shim (the first `gh` on `PATH` is somewhere
else: a shell rc moved `PATH`), when the pane was not started with the shim, or when a GitHub token variable is set in
the pane. It prints the variable's NAME and never a value.

**What it does NOT protect against:**

- **A ferret can run the real `gh` by absolute path** (or after rewriting `PATH`). It then has no sign-in (empty config)
  and no token, so it can do nothing as the account; it can still use the _host's_ `gh` sign-in if the host's `gh` reads
  a token from somewhere Ferretry does not set (`GH_TOKEN` exported by a login or a shell rc). Ferretry cannot stop a
  process of the same user from reading the user's own files; `fy gh-doctor` says when it happens.
- **Files.** `fy gh` sends the argument list and the folder only. The text of a `--body-file` is read by `fy gh` itself, from the checkout the
  ferret stands in (never a whole home folder) or a temp folder (a link in either is refused) or standard input, and sent as an argument: a guard against a slip, not a wall. Every
  other flag that reads a local file is refused.
- **The client must be discoverable in a trusted install.** Discovery runs no client and excludes
  state-home folders. The installed client is pinned to its real path and rechecked before exec. A missing or
  untrusted client refuses linked launches; the next launch tries again. **GAP:** the shim itself remains a same-user file,
  so editing the shim after launch can affect already-running panes until the next launch or restart. Identity
  checks are a pre-exec check, not an open-descriptor exec; the root-owned, non-writable canonical chain prevents a
  pane from swapping a system client in that interval. The product's own install and the fixed package-manager
  exceptions may be user-writable: same-user edits before binding are trusted at those explicit install locations,
  and a same-user process can race the pre-exec check. These exceptions are identity-bound, not a filesystem sandbox.
  A privileged installer can still change a system client in that interval.
  The shim's runtime is the daemon's own executable; a user-writable daemon install shares the same-user install trust
  described above. Same-user filesystem writes are not a sandbox.
- **GAP: the harness's own shell tool.** Whether Claude Code's and Codex's shell tools keep the shim first after they
  read the person's shell rc is **not measured here** (it needs a real signed-in harness; a test daemon refuses to start
  one). `fy gh-doctor` is the pane-side check, and the first real-machine check is owner step 5/6.

## A tool's own process gets an install's secrets (REG-W4b: `tools`)

A **tool** is a package (a locked Nix flake and a skill) installed per project; each **install** maps the tool's secret slots to
`${secret:NAME}` pointers in `config/tool-installs/<project-id>.yaml`. `fy tool run <tool>[:<install>] -- <args>` asks the daemon
to run the tool, and a small wrapper named after the tool's program, first on every ferret's `PATH`, calls it. So `aws s3 ls` in
a ferret goes through the daemon, and **the ferret's own shell never holds a value**: `env` shows no token.

- **Use, never read.** The slots go to the Vault as `${secret:NAME}` references (`VaultApi.childEnvironment`). The Vault hands the
  kernel an opaque handle, and the kernel opens it as the tool's child starts. The Tools plugin never holds a value. The Vault
  lets a plugin use only the names its manifest or its credential records (the install files) name in effect, so a pointer
  someone else wrote and the owner has not confirmed is a refusal that names the secret, never a value.
- **One function.** `runToolCommand` (`packages/plugins/tools/daemon/lib/run-command.ts`, `ToolsApi.runCommand`) is the only way a
  tool starts with secrets: argv only (no shell), one install's slots, the child's environment only, output masked by the Vault's
  redaction (a stream cut at the byte cap loses its last 16 KiB first, so a value cut in two is never shown half), a timeout and a
  `quiet` mode for background runs (the time-left check) that names no ferret in the daemon's log.
- **Which program.** The daemon builds the package's pinned flake (`nix build`, the reference locked by its `narHash`, written
  before any `#attribute`; never `nix search`) and starts `bin/<program>` from it. **The build runs AHEAD, in the background**: when
  an install is added or changes, and at boot for the installs that exist, one build per locked flake however many installs name it.
  A run never waits for a build: one that arrives while its tool is still building is refused at once ("… is still building: try
  again shortly", naming the tool), a failed build is said in the same style and started again, and a built path that stops
  working (a nix garbage collection) is forgotten so the next run builds it again. The kernel may start that one path only while the run
  lasts (the `tool-programs` spawn resolver); the plugin can otherwise start `nix` and nothing else.
- **A project may run a later nixpkgs (update and undo).** A tool whose flake is one attribute of nixpkgs can be updated per
  project: the project's tools file pins a nixpkgs revision and its hash, never an address, and the address is built from the
  package's own attribute. A pin changes which program is handed the secrets, so one that a person did not make through the daemon
  (a ferret editing the file) is HELD for the owner. The version before keeps running until the new one has built, and
  `fy tool undo` goes back to it. A ferret asks (`fy tool need <tool> --update`) on the same ask as below. GAP: a revision is
  checked only for being 40 hex characters; GitHub serves commits of forks through the parent repository, so an owner who
  confirms a hand-written pin trusts that revision.
- **A run lasts at most 240 s** (`MAX_RUN_MS`; 120 s unless the caller asks for more). A run is answered inside one HTTP request,
  and the daemon's loopback listener resets a request idle for 255 s (its Unix socket, 10 s: `fy` does not use it) with the output
  lost, so the cap stays under that limit.
- **A ferret asks, the owner allows.** `fy tool need <tool> --why "<reason>"` raises ONE permission ask on the owner's agenda (about
  that ferret; a repeat while it is open is the same ask) and installs nothing. Allowing it reaches the Tools plugin before Asks marks
  it answered (`registerSource`): only the owner's answer counts (not a lead ferret's), and it installs the tool into the ferret's
  project under the tool's own name through the same add as `fy tool add`. A tool that is not a package on this machine is refused at
  `need` time, so the owner is never asked to allow what would do nothing. The ferret needs no new grant: the install is the owner's.
- **Known print commands are refused**, best effort, in a sentence before anything starts, whether or not the install has secrets:
  `aws configure export-credentials`, `aws sts get-session-token`, `aws ecr get-login-password`, `gcloud auth print-access-token`,
  `gcloud auth print-identity-token`, `gh auth token`, `az account get-access-token` and `kubectl config view --raw` (a short list of
  argv words per program, found anywhere in the arguments). The Vault masks only the values it holds, so a credential a tool
  derives itself would reach the output unmasked.
- **Refused before anything starts**, each in a sentence: the install's sign-in is `needed`; a slot names a code-running variable
  (`LD_PRELOAD`, `PATH`, `NODE_OPTIONS` …); a pointer is not a pointer; a pointer names a secret the store does not hold; the
  tool has no install in this project; **a shell or language runner** (`bash`, `python`, `node`, `bun` …) when the install has
  secrets, because a token handed to a runner is handed to whatever it runs.
- **Which project.** The calling ferret's own work folder decides, never the request, so a ferret cannot use a neighbouring
  project's tools by naming its path. The tool starts in the folder the ferret stands in, held inside its own work folder.

Declared gaps: output is returned whole when the tool ends, not streamed, and a run is cut at 240 s; standard input is not sent; a
person's own run (not a ferret's) starts in the daemon's folder, not theirs; a run during a build (up to 20 minutes, the first after
an install) is refused, not queued; a wrapper of a tool removed from a project is deleted at the project's next launch, not at once;
the list of known print commands is best effort — another spelling, an alias or a wrapper script is not caught, and where a print
command is not on the list the value reaches the tool's own output with only the Vault's mask (which knows only the values it holds)
in the way; programs that run code from their arguments (`git -c alias.x='!…'`, `sed` `e`, `find -exec`, `make`) are not blocked, only
the shell and language runners are; a run request that is resent while it is still running is refused from an in-memory guard
(nothing about a run, its output included, is written to disk by the kernel's receipts).

## Export selected accounts

`POST /v1/accounts/export` takes `{ accounts: [id, ...], seeds: false, recoveryCodes: false }`.
A governed paired device needs `fleet.configure` before the body is read. Its passkey proves
`export-accounts`, bound to the canonical selection digest and a single-use stage nonce;
changing an account or either inclusion tick requires another proof. The sheet lists selected
accounts and included fields before confirmation. Seeds and recovery codes start unchecked.

The dedicated `AccountExport` holder reads only selected sealed entries under the account lock.
It prepares UTF-8 CSV in memory and returns it as the no-store download response, with no plaintext
state, temporary file or agent folder. The browser creates a download Blob and revokes its URL.
The [Bitwarden individual-vault columns](https://bitwarden.com/help/condition-bitwarden-import/)
carry login fields, notes and extra fields; an opted-in first TOTP seed includes its parameters
in `login_totp`, further seeds go in custom fields, and opted-in recovery codes go in notes
(including their used marks). A missing selected field refuses the whole export.

CSV quoting preserves values, including formula-leading strings: this is a password-manager import
file, not a spreadsheet. Once downloaded, the plaintext file belongs to the owner and the app cannot
erase it. The export spends one slot of the same ten-per-hour ledger a reveal spends, before the holder opens anything, and is
refused if that ledger is full or unreadable. The export is audited per selected account by name and inclusion flags,
never by value or selection digest, and the owner's other devices are alerted.

## Worker proxy sign-ins

A proxy sign-in used by a remote browser is a **copy to another machine**. The daemon resolves it at launch and sends it
only inside the end-to-end session to the approved worker's device key, after recording the identity name and worker id
(no value). A machine-switch entry with a sign-in needs its own owner passkey act in Settings › Proxies for that exact
worker and current entry. An identity's own proxy retains its existing owner-approved placement requirement. A host admin
token, agent or YAML edit cannot approve a machine proxy pair. Edits or removal destroy consent permanently.

On the worker, the value lives only in the browser proxy relay's memory. It is never written to argv, environment,
profiles, logs, audit or a file. It is dropped with the relay on browser retirement, identity departure or link loss.
The standalone worker and browser host confirm hard and soft core limits are zero; Linux also confirms dumpability is
off before reading secret-bearing input. The daemon's existing core-limit guard stays separate: its descriptor-pinning
needs leave its Linux piped-core-dump limitation open.

**GAP:** the relay is a process of the same user as that worker's ferrets. A same-user process there could read its memory,
as with “In every terminal”. End-to-end transport and crash-dump guards do not protect a compromised worker user.

Worker proxy approvals are authenticated with Vault’s existing per-plugin sealed documents; a same-user process that can use the vault key, or restore an older sealed file, can restore consent here too (it can already read the store).

## npm: the account's token in the authenticated step (W3-3a: `accounts`)

**What works.** Run `fy account run npm -- whoami`, `ping`, or
`fy account run npm -- publish /absolute/prepared.tgz`. The token is the password of an **API key** account whose
credential-destination domain exactly matches the registry host (default `registry.npmjs.org`). Site-association metadata never authorizes sending a token. Name another host with `--registry <host>`
on `fy account run`. The result contains the program's masked output, never a credential.

**Prepare first, without the token.** Run package preparation, lifecycle hooks and `npm pack` in the normal working
folder before this command. The authenticated phase accepts only an absolute prepared `.tgz`, never a directory,
workspace, URL or package script. The daemon reads a regular gzip file of at most 64 MiB (128 MiB unpacked) through the kernel fence and snapshots it in the private run folder before opening the token; swapping the original path afterward changes nothing. It always passes `--ignore-scripts=true`, pins the HTTPS registry, and runs in a private
empty folder. The npmrc contains a reference (`${NPM_TOKEN_0}`); only that child's environment holds its value.
Before token access, the daemon rejects any package.json `publishConfig` (npm lets it change transport/configuration), duplicate paths, links and PAX/GNU extensions. Only ordinary ustar files/directories with an unambiguous `package/package.json` are supported, with at most 10,000 entries. Remove `publishConfig` and run `npm pack` again when refused.
Supported publish options are `--tag <tag>`, `--access public|restricted`, `--json` and `--dry-run`.
Queries accept only `--json`. Every other command, option, alias or abbreviated spelling is refused.

**Who decides, at use.** Never refuses without opening a token. Ask first raises a just-in-time request for the calling
ferret and registry sign-in. Its approval prompt names only the exact registry host receiving the token, and both its grant and
the final spawn lease carry that host. A yes for one host cannot authorize another host on the same saved sign-in.
Use automatically also requires the approved rule to cover that exact registry and the
ferret's **stamped project**, with its current revision, proof, account pins and lifetime still valid. A folder or a
caller-supplied project never grants that scope. An automatic rule outside that scope refuses; the owner can approve
the right scope or choose Ask first. **GAP:** the account switch is read last, just before exec; a flip in the milliseconds between that read and the spawn is not seen, and the run then follows the switch as it was (never a state nobody chose). Vault's existing use executor opens the masking lease, mints the opaque child
environment, and captures bounded output. This constrained child gets no daemon environment or configured recipes.
For a standard Node/npm installation (`bin/npm` links to `lib/node_modules/npm/bin/npm-cli.js`), the kernel binds both
the canonical script and the same installation's Node runtime. Vault preserves that executable identity through spawn;
the script's `/usr/bin/env` shebang never selects another Node from PATH. Other script layouts fail closed.
This bundled-script binding is opt-in for the registry runner. A general program-limited Vault use never accepts its
Node runtime as a plain Node match while dropping the fixed npm entry point.

**Transport.** Before reading the token, the daemon writes a `0600` transport preload in the isolated run folder and
passes it as Node's own `--require` argument before the pinned npm entry point. Failure to load it stops Node before npm
runs. It refuses every 300–399 response before npm can follow it, and every credential-phase request outside the exact
approved HTTPS origin (scheme, host and port), with a clear refusal sentence. Use the final registry address directly.
The isolated step sets `NPM_CONFIG_FETCH_RETRIES=0`: it fails fast instead of retrying a refused transport request.
A transient network error also gets one attempt; the failure sentence tells the caller to try again if it was transient.

**Revocation.** The approval is checked again after preparation, after Vault opens its mask source and after program
lookup, immediately before spawn. A synchronous final check makes a revoke or ferret stop win over an asynchronous
check already in flight. A new approval does not revive that old use. Revocation prevents a pending authenticated
step from starting; it cannot undo a request already sent or remove a token from an already running npm process.
The current run finishes or times out; rotate the registry token to invalidate a credential already delivered.
Docker uses the same authority and revocation through a different delivery: [the docker section below](#docker-push-and-pull-through-the-attested-credential-helper-w3-3a2-accounts).

**Audit.** One `agent.tool` record per attempted authenticated run: ferret, account id, tool, registry and outcome.
No token, child environment or internal exception is included.

**Declared gaps.**

- The preload guards the Node `http`/`https` request layer used by the installed npm transport. If npm moves to another
  transport, that new layer needs its own enforced boundary and installed-CLI proof before credential use is supported.
- A same-user process can inspect the running npm child's environment, as the general use boundary already declares.
  Masking does not protect against transformed output or an approved program deliberately exfiltrating a credential.

## docker: push and pull through the attested credential helper (W3-3a2: `accounts`)

**Off by default.** Docker sign-in does nothing until the owner turns it on: `dockerSignIn: true` in `accounts.yaml`, or the 'Docker sign-in' switch on Settings › Accounts. Off means off everywhere: no helper, no channel, no run folder; the setting is read before anything is made and again right before docker starts, and a missing, broken or unreadable setting is off. Turning it on is a loosening, held for the owner by the same rule as any other (the screen says it waits); turning it off is a tightening, written at once. The screen says the same-user limit in one line ('Another program running as your user could catch the login while docker signs in.'; the declared gap below says how: through `/proc/<pid>/fd`, `ptrace` or memory) and that it is Linux only for now. The screen also says, beside the switch, 'Some dockers add settings of their own (the Nix package does). Ferretry gives those no login.' On macOS the switch is disabled and the daemon refuses to turn it on: use docker's own login on that machine. A device that may not change secrets settings sees the switch and cannot move it; a change is recorded as a `secrets.changed` audit entry, like the account switch.

**What works.** `fy account run docker -- push <image>` and `fy account run docker -- pull <image>` (with `--quiet`, and
`--platform os/arch` for a pull). The account is chosen and approved exactly as for npm (an **API key** account whose
credential-destination domain matches the registry, Docker Hub by default as `index.docker.io`; the image reference
must name that registry, and a Docker Hub reference with no host is Docker Hub). The account also holds the **username**
Docker sends with the token. Every other command or spelling is refused by never being listed: `login`, `logout`, `run`, plugin
commands (`buildx`, `compose`), `--all-tags`, and every host, context, config and TLS option.

**How the token reaches Docker without being in its environment.** Docker starts in a private run folder with `PATH` set to
that folder's `bin/` alone, `DOCKER_CONFIG` set to a config holding exactly one entry, `credHelpers` naming the product
client (`docker-credential-<client>`, a link in `bin/` whose text is the channel's own descriptor of the bound client,
`/proc/<daemon pid>/fd/<m>`) for that one registry — no `auths`, no
`credsStore`, no `currentContext`, no `proxies` — and `DOCKER_HOST` set to the local Engine socket
(`unix:///var/run/docker.sock`, never a TCP, SSH or context address). The only variable naming the daemon is
`FY_HELPER_SOCKET`, the path of a `0600` socket in that folder. When Docker needs a credential it runs the helper, which
connects to that socket; the daemon gives the credential to **that peer only**, over [the kernel's helper
channel](#the-helper-channel-a-one-shot-socket-the-kernel-checks-the-peer-of) (peer uid, a direct child of the exact
Docker the daemon started, running the bound client, an environment of only the names it was given, `get` for the approved registry, at most four
deliveries). Docker's output is masked for the token even though it is in no variable. The `config.json` is not written by the caller: the kernel makes it a sealed memory file and the
folder's `docker-config/config.json` a link to it, so it cannot change after the seal (one more name in the folder, or a
changed one, fails the seal and the run).

**Revocation.** The approval is checked after program lookup, after the channel opens, right before spawn (synchronously, so
a revoke or ferret stop wins) and at each delivery; a delivery after a revoke is "not found" to Docker and the run fails
with a credential error. A connection the channel refused (a sibling process, a swapped helper link, a reused pid) gets
nothing and is recorded by reason code only.

**Audit.** One `agent.tool` record per run, as for npm, plus `deliveries` (a count) and, when any connection was refused, the
`helperRefusals`: every distinct reason code with the last count the kernel told (`code:count`: the kernel tells the first refusal and then each power of two, 1, 2, 4, 8 …, so the real number is at least that; `uid`, `unreadable`, `early`, `parent`, `reused`, `executable`, `request`, `server`, `deliveries`, `closed`, `arguments`, `environment`, `folder`, `busy`, `timeout`, `unserved`), each with its count, comma-joined in first-seen order, Never a token, a username or an environment.

**Declared gaps.**

- **Same-user ptrace / memory read.** On Linux with Yama `ptrace_scope=1` (this box: `1`) an unrelated same-user
  process cannot attach to docker or the helper. With `ptrace_scope=0`, or on macOS for non-hardened binaries, it can
  read the token from the helper's or docker's memory. Not fixable from user space; same class as npm's readable child env.
- **docker CLI memory and the Engine.** docker holds the token in memory and sends it to `dockerd`. The channel protects
  the **delivery**, not what docker or the Engine do with it.
- **The run folder after the seal.** `config.json` is a sealed memory file and the helper entry the channel's own descriptor of
  the bound program, so neither can be swapped; a name replaced inside the folder is seen as `folder` at the next look. What stays
  declared: the looks are points in time, a docker that adds an environment name or writes a name into a sealed folder fails
  closed, and the daemon must stay dumpable so docker can open `/proc/<pid>/fd/<n>`.
- **Which docker runs, and a docker that adds settings of its own.** The program is found by the lookup of plain `docker` on the daemon's own search path (never a path in the command, never a state-home folder), the first one wins, and it is bound by identity. One addition, decided by **location alone** (the wrapper is never read, guessed or run): when that docker resolves to exactly `/nix/store/<one package folder>/bin/docker` and the same folder holds `libexec/docker/docker` as a regular file with no link on its way, **that plain client** is bound (root-owned file and folders, identity re-checked) and started instead, because the Nix wrapper adds `DOCKER_CLI_PLUGIN_DIRS` and a `PATH` entry. A plain client that is there but cannot be bound is **refused, with no fallback to the wrapper**; a missing client, a link, another folder or a look-alike outside `/nix/store` leaves today's lookup as it was. Any other docker that still adds a name is refused by the channel with `environment` and gets no login; the run's error text then ends with: 'Ferretry gave this docker no login: it adds settings of its own when it starts (the Nix package of docker does). Install your system's docker client package (on Ubuntu: docker.io) and put it first on Ferretry’s path, or sign in with docker's own login in a terminal on this machine.' The environment check is never loosened, and the screen beside the switch shows which docker would be used, by path. The trust is the Nix store's own: any package folder of that shape with such a file is taken, as any `/nix/store` docker is today.
- **A run is stopped after 4 minutes (240 seconds).** `fy account run` has one cap of 240 seconds, as `fy tool run` has, under the daemon's loopback listener's 255 s idle limit (a longer request would be cut with its output lost): docker's default is that cap, npm keeps 120 seconds, a larger `timeoutMs` is refused by the schema, and the CLI waits 10 seconds longer than the run it asked for. When a run is stopped for its time, docker is killed, its channel and run folder are closed once it is seen to have ended (the runner waits at most 2 seconds for that and logs a code if it passes), and the CLI says in words that the run was stopped after N minutes and that the push or pull may be incomplete. If 240 seconds is too short for a real image, the answer is a later design (a run that outlives its request), not a longer request. The screen beside the switch says: 'A push or pull is stopped after 4 minutes.'
- **Revocation after delivery.** Same as npm: a token already given cannot be taken back; rotate it.
- **`docker` itself pinned, not trusted.** We pin its file identity; we do not audit what a given docker version does.
- **Engine address.** This build runs Docker against `unix:///var/run/docker.sock` only. A rootless Engine, or another
  socket the owner would approve in the Accounts config, is not supported yet: Docker then fails to connect, and nothing
  is delivered. (The owner-approved socket setting was left out of this build; adding it is a config-schema change.)
- **Refusals reach the kernel log and the audit record, not a kind of their own.** A refused helper connection is in the
  run's `agent.tool` record as reason codes and in the kernel log by plugin and code; a Gate audit kind of its own
  (`helper.refused`) is not built.
- **Proof.** The installed-docker fixture (real `docker` CLI, real product helper, real channel) runs where `docker` is
  installed, and its Engine half only where an Engine answers; this is **Linux only**: nothing of this is run on macOS (the channel refuses there, and the `kernel-darwin` step runs none of these files).
