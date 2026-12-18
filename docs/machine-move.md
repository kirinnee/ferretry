# Move a ferret to another machine

A ferret can move from one machine you have paired to another: **Actions › Move to another machine…** on its page. This page is
the contract of that move: what crosses, what never does, who carries it, who may do it, and what each machine keeps.
The code is `packages/plugins/relocate` (`contract/wire.ts` holds the table below as data); the acceptance that proves it
against two real daemons is `packages/plugins/relocate/tests/sit/two-daemons.sit.test.ts`.

## 1. Who talks to whom

**No machine talks to another machine.** The app holds a session on both and carries sealed bytes between them, over sessions it
already has (the same precedent as the secrets clone, [cross-daemon.md](cross-daemon.md) §4). Nothing is paired by a move
([pairing.md](pairing.md) is untouched), no peer credential exists, and no bearer value is made.

| Step | Machine | Route                                              | What it does                                                                                                           |
| ---- | ------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1    | target  | `POST /v1/relocate/offers`                         | Opens a one-time X25519 key, signed with the target's daemon identity, good for five minutes to begin, in memory only. |
| 2    | source  | `POST /v1/relocate/:ferretId/preflight`            | Says what would move, what stays, what the target must have, and why a move cannot start.                              |
| 2    | target  | `POST /v1/relocate/offers/:offerId/preflight`      | Says whether it has the project, a login for the harness and the secret **names** the ferret needs.                    |
| 3    | source  | `POST /v1/relocate/:ferretId/export`               | Stops the ferret politely at its prompt, snapshots it and seals it to the target's offer.                              |
| 3    | source  | `GET /v1/relocate/exports/:exportId/chunks/:index` | One sealed chunk (ciphertext).                                                                                         |
| 3    | target  | `POST /v1/relocate/offers/:offerId/begin`          | Checks the source's signed header against the offer and binds the transfer to this device. Safe to repeat.             |
| 3    | target  | `PUT /v1/relocate/offers/:offerId/chunks/:index`   | Authenticates the chunk against that header and its place, then keeps it, in memory only.                              |
| 3    | target  | `GET /v1/relocate/offers/:offerId/chunks`          | The numbers of the good chunks it holds: where an interrupted carrier resumes.                                         |
| —    | target  | `POST /v1/relocate/offers/:offerId/cancel`         | Gives the transfer up: its key and ciphertext are forgotten and the offer is spent.                                    |
| 4    | target  | `POST /v1/relocate/offers/:offerId/import`         | Verifies every hash, builds the working tree and restores a stopped ferret.                                            |
| 4    | target  | `GET /v1/relocate/offers/:offerId/outcome`         | Looks up the original import's outcome for the same device after a lost answer; never imports again.                   |
| 5    | source  | `POST /v1/relocate/exports/:exportId/complete`     | Durably fences the source read-only and records where the ferret went.                                                 |
| 6    | target  | `POST /v1/relocate/imports/:ferretId/start`        | Resumes the imported ferret on its own login, only after the app confirms step 5.                                      |
| —    | source  | `POST /v1/relocate/exports/release`                | Person-initiated reconciliation: confirms the named source is stopped or fenced, then discards its held export.        |
| —    | source  | `GET /v1/relocate/moved`                           | The stub ledger (ids and instants), so the fleet list can say "Moved to <machine>".                                    |

### Over a relayed session, and resuming

A phone reaches a machine through a carrier whose session is bound to its sockets ([relay-protocol.md](relay-protocol.md) §9): when one
drops, what was in flight is lost and the next call is a NEW session. So a move does not trust the session; it resumes.

- **A chunk is checked as it arrives.** `begin` verifies the source's signed header against the offer, then every `PUT` opens the chunk
  under the bundle key with the header and its own index as associated data. A tampered chunk, a chunk of another transfer or one
  moved to another place is refused at upload and never kept, so a chunk the target holds is a good one.
- **A transfer belongs to the device that began it.** Both machines stamp the transfer with the session's own device id (never a name in
  a body): another device cannot begin, feed, read, cancel or spend the offer, nor fetch an export's chunks or complete it.
- **Resume from the last good chunk.** When a call dies on the carrier the app waits (one second, doubling, at most ten), asks the target
  which chunks it holds and carries only the rest. A refusal from a machine is not a drop and is never retried.
- **A lost import answer is reconciled.** After reconnect the same device asks `outcome`: `pending` waits for the original import,
  `imported` returns its original receipt and continues with A's fence then B's start, and only `not-started` permits retrying the
  import. A spent/unknown offer is never permission to retry. Receipts contain no key or file content, are bounded to 128, and
  expire two hours after import finishes; new imports refuse rather than evict a receipt in doubt. The import POST stays one-shot.
- **The lease lives as long as the transfer, not five minutes.** The offer's five minutes are the time to _begin_. After that each good
  chunk (and each chunk the source hands out) renews a ten-minute idle lease, never past two hours in all. The offer ends when the
  import spends it, when the person cancels (or the app gives up), or when it sits idle: its key is wiped first, then its chunks. A
  source that has handed out a chunk still never resumes by itself (see §5); it waits for completion or an explicit release.
  Expiry drops the source ciphertext too, retaining only the small held handoff record for completion/release. Completion's
  idempotent receipt is bound to the original device even after a source restart.

The app's own flow is `app/lib/move.ts` (`review`, then `carry`); the dialog (`app/features/move-machine.tsx`) only draws it. The
SIT drives the same two functions against two real daemons.

## 2. What moves, and what does not

| Moves (hashed per file, sealed)                                                                             | Does not move                                                          | Why not                                                                      |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Its name, role, harness, runtime **name**, model, effort                                                    | `environment.json`, `tokens.json`, the ferret's session credential     | credentials: the target mints its own                                        |
| Its **turns**, queued messages and **attachments**, byte for byte, into the new ferret's own session folder | `auth.json`, `session-env`, `paste-cache`, `shell-snapshots`           | secret-bearing                                                               |
| Its conversation, in its own harness's format, re-keyed to the target's working tree                        | Ignored files (`node_modules`, `.env`, build output)                   | `.env` is a secret and the rest is rebuilt; the preflight lists them by name |
| Its branch as a git bundle, uncommitted tracked changes as a binary patch, new files git does not ignore    | New files **named like a secret** (`.env.local`, `*.pem`, `id_*`)      | a name that says secret never travels, even when git does not ignore it      |
| The `${secret:NAME}` **names** its launch refers to                                                         | Any secret value, any runtime login                                    | no secret crosses; the target uses its own login and its own secrets by name |
| —                                                                                                           | Browser pages, identities, cookies                                     | logins are per machine                                                       |
| —                                                                                                           | Background jobs, terminals                                             | a move refuses while one is running                                          |
| —                                                                                                           | Conversation's delivery record, agenda items, board tasks, the journal | they stay on the source with the stub; the conversation carries the words    |

A bundle over **500 MB** is refused at preflight, naming what is large.
A move also refuses if another ferret shares its folder; put the ferret in a separate folder first.

## 3. What a person is asked

1. **Pick** a usable paired machine. Offline machines and machines without the required authority are omitted.
2. **Review**: both machines' answers as one table: what moves, what stays, what is left behind by name, and every refusal with the
   machine that said it. A missing secret is named, never shown. Nothing has been sent yet.
3. **Move**: progress through _stopping and sealing_, _carrying_ (chunk _n_ of _m_), _setting it up_ and _leaving a note_. A device
   that wants a passkey is asked **on each machine** (`press` on that machine's session): the move is a fleet write
   (`fleet.configure`) that also reads one working tree and writes another (`filesystem.use`) on **both** machines.
4. **Open on <machine>** when it is done.

## 4. Who may do it

Every relocate route that moves a ferret is a person's (`caller: 'person'`) and needs `fleet.configure` and `filesystem.use` on **both** machines. The recovery check (the explicit held read, then Release) concerns only the source: it needs those two on the source machine alone, and works while the target is offline or the only paired machine. A
governed device steps up with its passkey, as for any `fleet.configure` act, **and always proves a fresh `relocate-ferret`
passkey on each machine before the move opens there** (the target's `POST /v1/relocate/offers`, the source's
`POST /v1/relocate/:ferretId/preflight`), and the source's passkey is enforced at the step that stops the ferret too: the
preview takes the target's SIGNED offer, verifies it, and mints a one-use authorization (five minutes, in memory) bound to that device, that ferret and that exact offer (its id and signature, so a second offer from the same machine is another key and does not spend it), and
`POST /v1/relocate/:ferretId/export` spends it, or else proves a fresh `relocate-ferret` passkey of its own — a direct export, or one
with a different offer than the one previewed, with neither is refused `403 grant_step_up_required` before anything is stopped. All three routes name the act in their
capability demand, so the app's FIRST challenge already asks the right proof. Whatever the unlock and per-act step-up settings say (lead ruling 2026-12-18: a
move is a cross-machine act, one of the lasting acts in [grants.md](grants.md)). The machine's own owner is asked nothing. A limited device is refused on both. A ferret can
never move itself or another ([grants.md](grants.md)). Reading the stub ledger needs only `fleet.use`.

## 5. What is guaranteed

- **No secret value, key or plaintext crosses where the app can see it.** The app carries AES-256-GCM ciphertext sealed to the
  target's one-time key; the target's private key never leaves its memory. Before sealing, the source checks every byte against
  the daemon's known secret values and refuses the move naming only the secret's **name** and the file.
- **The sender is proved.** The target is told which machine the app chose as the source, and the sealed header is signed with the
  source's daemon identity; the two must agree before anything is written.
- **The target writes nothing until everything is proved**: the offer is open and spent on first use, every chunk authenticates, every
  hash holds, the harness, the login, the secret names and the project are all there. A project is cloned only from an approved
  `https` or `ssh` address, with git's filters, hooks and local config switched off, and the tree and patch are audited (no path
  outside the tree, no `.git/`, no escaping link, no submodule) **before** any persistent git write.
- **A failure takes back exactly what this import made and nothing else**; the moved working tree is written only through the
  kernel's `worktrees` root, which refuses a `..` or a link out.
- **The source keeps every original byte.** Completing a move permanently protects its stopped source copy. The daemon refuses
  mutations (including send, resume, rename, new starts in its folder or subfolders, terminal and shared-draft socket writes,
  worktree move/removal and runtime repoint) with
  “This ferret moved to <machine> and is read-only here.” This survives a daemon restart and turning Relocate off. The app hides
  mutation actions, the composer and terminal modes, and shows “Moved to <machine>” with “Open there”. The original worktree,
  transcript, turns and attachments remain untouched; a separate daemon-owned fence records the destination. There is no
  owner-remove exception or resume action for this stub.
- **At most one copy runs.** Import restores B without launching a process. A must confirm its durable read-only fence before
  the app starts B. If that confirmation is interrupted, B stays imported and stopped, and the app says “Moved, not started”,
  why it stopped, and to confirm A's fence before explicitly starting B. Once any ciphertext chunk is handed out, expiry never
  resumes A; it retains completion for retry. A lost completion reply can be retried with the same export id and destination,
  including after A restarts following durable completion. A different destination is refused. An unconfirmed receipt says
  A's current state is unknown, since a restart can forget a transfer before its fence was written.
  **Check for an interrupted move** explicitly asks A, including after reopening the dialog or choosing Start over; a required
  passkey or refusal is shown, and the check can be retried. No recovery check runs automatically. A's Actions entry remains
  available when B is offline or no other machine is paired, with recovery only; it then reads “Check for an interrupted move…”. **Release this move** appears when A confirms a held export for this ferret
  (never another ferret's): it confirms A is stopped or fenced
  before freeing the export slot, never resumes A, and removes the completion retry for a released transfer. It does not
  cancel or delete a partial import on B; check both machines before deliberately resuming either copy.
  A lost start answer reports B's state as
  unknown and keeps A fenced. While moving, Escape, the backdrop and Close cannot dismiss the receipt.
- **A damaged fence refuses writes.** Fence loading or corruption returns `503 fence_unavailable` for mutations. Ferret,
  transcript and terminal reads, and other features, keep working. A missing fence is never inferred from a damaged file.
- **A partial import is a recovery receipt.** If turns/attachments or origin could not be recorded during import, B stays stopped; the app shows
  the recovery message, the target's actual running/stopped/unknown state, its ferret id and its folder, with an Open action.

## 6. Declared gaps

- **The journal** (`history.jsonl`) is sealed and verified but is not replayed into the new ferret's own journal: it stays with
  the stub on the source, and the conversation carries the words.
- **A restart forgets an unfinished transfer or import receipt.** Offers, exports and outcome receipts are in memory only. If B
  restarts after committing but before the app learns its receipt, lookup refuses: A stays held, B's imported copy stays stopped,
  and the app asks the person to check both machines and release explicitly. It never guesses a negative outcome or starts B.
  The state-loss case is tested in `tests/unit/app/resume-flow.test.ts`. Do not resume both copies.
- **The relay acceptance runs the real rendezvous in process.** `tests/integration/relay/resume.test.ts` carries a 2.5 MB move
  through the browser's real connector/session, the production rendezvous Worker and daemon RelayLink/session layer. Real
  session loss during upload and after import commit opens a fresh session, imports/starts once and preserves the file bytes.
  Sockets and Workers runtime APIs are in-process test adapters; no Cloudflare deployment is claimed. The neighbours use the
  same real git/import/export fixtures as the unit acceptance. Grants use the real relocate routes with `carried` arrival
  (`tests/unit/resume-routes.test.ts`); two real daemons over the direct carrier remain in `tests/sit/import.sit.test.ts`.
- **Automatic Cancel across machines** is deferred: it would have to fence B before restoring A. Keep the receipt, confirm
  A's fence, then start B explicitly, or retry completion. If A restarts before completion, its in-memory export is lost and
  the stopped imports need explicit reconciliation; B is never started automatically without confirmation of A's fence.
- **Overlapping folders**: preflight refuses exact shared folders; nested source folders are not yet excluded.
- **Symlink twins**: folder comparisons normalize paths but do not resolve filesystem symlinks.
- **Audit naming**: the imported-start route retains the cosmetic `imported` audit label.
- **The fleet list's "Moved to" mark** is drawn only for a row that has a runtime, as every list-row mark is.
- **The real Claude or Codex resume on the target** is the owner's walk; the acceptance runs a scripted harness CLI.
