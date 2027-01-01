---
title: The device's held reads
summary: What this browser keeps of the last answer of a read, sealed, and when it is wiped.
---

# The device's held reads

So a screen can draw what this phone already has before the machine answers, the app
keeps the last answer of each read a plugin's route opts into (`keep: true`), per machine, in this browser (`fy-held`,
IndexedDB), and asks the machine only "has it changed?" next time. **Which reads:** only a `GET` whose manifest entry says
`keep: true`, that is not `noStore` (the manifest's word for "may carry credentials, working-tree bytes or a live
feed"), and whose family is not one of `secrets`, `pair`, `pairing`, `passkeys`, `unlock`, `auth`, `logins`, `accounts`,
`git-accounts`, `grants`, `input-requests`, `phone-approvals`, `security`, `audit`, `push`, `tunnel`, `connector`,
`vault`, `config`, `mcp`, `terminals`, `shells`, `browser` — a second lock the manifest cannot open
(`packages/app/src/client/held-routes.ts`, one test per family). A route that is `noStore` today and wants to be held must
drop `noStore` and write why a sealed copy at rest is acceptable beside `keep`. **The ferret list** (`GET /v1/ferrets`) is kept: it holds each ferret's name, title, folder, state, notice, login, runtime, harness conversation (resume) id, transcript path, provenance, quota and waiting condition (no tokens, no pane, vault or credential text), so a held list shows those to anyone who can open the browser's files and the key; a grant refusal (`403 grant_*` other than a step-up) drops it. Beside them, under names of their own, rest [the last answers a page shows at the press](kept-answers.md), by a rule of their own. **How it is stored:** one row per read,
`{ etag, body }` as JSON sealed with AES-GCM under a non-extractable key per machine, additional data = the machine's id
and the read's key; the row's name is a hash, so the route and its parameters are not in the clear (the machine's id is,
to find its rows). **It is a speed bump, not a vault:** the browser keeps the key beside the data, so it stops a casual
read of the raw browser files and a backup taken without the page, and does **not** stop code running on this origin
or anyone holding your unlocked phone. **A read verifies, never trusts:** any page on this origin can write IndexedDB, so
a row that is of another format, names another machine, does not open under this machine's key and this read's
binding, or opens to something that is not `{ etag, body }` is treated as absent and deleted; and a key row that is
not a non-extractable AES-GCM key (a page replaced it with its own) wipes the machine's rows and key, and a fresh key
is made. That stops a row written **without** the key: an edited or backed-up file, a row swapped between reads or
machines, a foreign format. **Declared gap:** a script running on this origin can ask the stored key to seal a row of
its own, and that row **is** drawn (as it can ask the key to decrypt). The client hands a plugin only a guarded view of
the store, which refuses a read of a route that is not kept. **Declared gap:** an
older, valid copy of the same read, put back whole, opens (nothing signs the moment); the live answer then replaces it
by its etag, and the "as of" time it shows is the one stored beside the row, clamped to now. **Bounded:** per machine
256 reads, 4 MiB sealed, 512 KiB each, oldest-saved first out; an answer over the entry limit is not held. **Wiped**
(the machine's rows and key, and the database itself when it was the last machine): when you unpair, forget or remove the
machine or pair it again (`packages/app/src/shell/runtime.ts`, `#drop`); when it refuses this device (`4403`) or the
daemon at its address is not the one paired (`#refuse`); and whenever a plugin's standing on the machine changes (the
standings handler in `#open`). A plugin list read that got no answer (no connection, a timeout, a `5xx`, a damaged
answer: a daemon restarting after an update) is not a standing change; the next real answer is compared with the last
one. A refusal (`401`/`403`, a locked device included) and another protocol are answers, and wipe. A read that
began before a wipe cannot write itself back. Clearing site data does the same
by the browser's own hand. A narrowed device grant that leaves every plugin's standing alone is **not** a wipe trigger: the
held body is drawn until the live read is refused (a declared gap).
