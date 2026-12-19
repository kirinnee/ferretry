# Exactly once

One model for every mutating call: **a client sends one id per logical call, the kernel owns it, and an effect that was
applied once is never applied again** — across a retry, a reconnect and a crash. The code is
`packages/core/kernel/contract/once.ts` (the rules), `host/receipts/exactly-once.ts` (the kernel's side) and the worker-db
`requests` table (`packages/core/kernel/worker-db`). Nothing else spells the rule.

## The id

- The client sends `x-fy-request-id` (1–128 of `A-Za-z0-9_.:-`), the same value on every retry of that call.
- A call to an `idempotent` route without a usable id is `400` (`missing_request_id` / `invalid_request_id`) and did nothing.
- The kernel derives **who** from the credential (never a header) and a **digest** of the request: method, path, query and
  the raw body bytes. The same id with another digest is `422 request_id_reused`.

## Two stores, one contract

A route declares `idempotent: { via, reconcile, windowHours? }`.

| `via`      | When                                     | Where the id is recorded                                                                       |
| ---------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `'store'`  | the route's data is in a worker-db store | in that store's **own transaction**, atomic with the effect, off the main thread               |
| `'kernel'` | any other store                          | the kernel's own receipt, a `requests` row in `state/kernel/receipts.db` (also a worker store) |

**`via: 'store'`.** The handler gets `call.once` (`caller`, `requestId`, `digest`) and passes it as the `request` of its
store's `mutate` (`requestStamp(call.once, storeResult(answer))`). The transaction checks the id, runs the statements and
writes the request row together: they commit together or not at all, so there is **no unknown outcome** (a crash leaves
both or neither). A repeat answers `replayed: true` with the stored result (`replayedResponse`), and the handler returns it.
A worker `timeout` is the one outcome-unknown: `dbFailureResponse` (from `@ferretry/kernel/worker-db`) answers `409 outcome_unknown` naming the route's
`reconcile` read.

**`via: 'kernel'`.** The kernel writes the receipt `in-flight` BEFORE the effect and settles it after:

| What happened                                             | What a repeat of the id gets                                                |
| --------------------------------------------------------- | --------------------------------------------------------------------------- |
| the effect answered 2xx                                   | the same answer, `x-fy-replayed: true`                                      |
| 2xx but the answer is over 200 KiB (or binary, or `late`) | `200` + `x-fy-reconcile`, the body says so; never "unknown"                 |
| the first attempt is still running in this process        | waits up to 30 s, then `409 in_flight`                                      |
| the process died between the effect and the settle        | `409 outcome_unknown` naming `reconcile`: **the effect is never run again** |
| the handler threw, or answered 5xx                        | `409 outcome_unknown`                                                       |
| another caller using the same id                          | its own request (a different key)                                           |
| a call while `receipts.db` cannot be used                 | `503 receipts_unavailable`, nothing applied; the sentence names the file    |

The in-flight write and every settle are worker calls with a deadline (2 s); the main thread only hashes the body. A begin
that times out may have written its row, so the kernel releases it once and answers `409 outcome_unknown` naming the `reconcile` read, never a false "no effect" 503. The handler did not
run. The release can only take back the row THIS attempt wrote: the begin puts a per-attempt nonce in its in-flight text and the
`settle` carries an exact-result guard (`AND result = ?`), so a repeat whose begin merely replayed an older `done`, `in-flight`,
`unknown` or `unkept` row (and then timed out) never deletes it, and the effect is never run twice. A begin whose id was already used for another request answers every waiting repeat `422 request_id_reused` too.

## The 4xx rule

**Only a 2xx answer, or an outcome-unknown (a throw, a 5xx, a worker timeout), is kept for an id. A 4xx refusal is never
kept**: the id is released, so the same id may be sent again once the cause is fixed (the CORE-6c finding: a refusal kept as
"the answer" made a fixed retry impossible).

**Handler duty.** A 4xx means "nothing changed".

- `via: 'store'`: a refusal inside the transaction (`stale`, an `OpFailure`) rolls the effect AND the request row back; a 4xx
  after a `mutate` that succeeded would be a bug (the effect is recorded, so the repeat replays the 2xx). Answer 4xx before
  the `mutate`, or from its failure.
- `via: 'store'` **must** make `mutate` the sole effect of the handler (two concurrent calls with one id both run the handler's code before
  the store picks a winner), pass `call.once` to it, and copy the `LedgerReceipt` from its answer onto its 2xx (`ApiResponse.ledger`).
  A 2xx without the receipt for THIS call's caller and id is answered `500 receipt_missing` by the kernel (`requireLedger`): a handler
  that ignored its ledger has no exactly-once, and the sentence says so.
- `via: 'kernel'`: a handler that changed state and then answers 4xx will run again on the retry, because the kernel cannot
  see the effect. It must not. (No dev-mode assert: the kernel cannot tell a handler that changed state from one that did not.)

## Caps: per caller, never global

A caller holds at most (counted inside every worker-db `mutate` over the caller's window):

| Caller                                          | Ids    | Kept bytes | Window (counts against the cap) |
| ----------------------------------------------- | ------ | ---------- | ------------------------------- |
| a ferret, the warden, a connector, anyone else  | 4,096  | 1 MiB      | 24 h                            |
| a person (`host`, a paired `device:…`, `owner`) | 20,000 | 32 MiB     | 168 h                           |

Over its cap a caller's NEW id is `429 receipts_caller_full` with a sentence ("… other callers are not affected"), and
nothing ran. An id it already holds still replays. **There is no store-wide cap and no refusal for everyone** (the old
200,000-row `receipts_full` 503 is gone). The figures are G (a ferret at one write a minute holds 1,440 ids a day); the
10,000-caller test is measured (M): `tests/integration/host/receipts-caps.test.ts`.

**The byte half is enforced where the bytes arrive.** A kernel receipt's begin row is a few bytes; the answer lands when the row is
settled. So the store applies the byte cap at `settle` too: the caller's other rows plus the new result must fit, else the
settle is refused `caller-full` and the kernel keeps the answer as `unkept` (the effect is known to have worked; a repeat says
so, `answerKept: false`, and the client reads the route's `reconcile`). N concurrent ids therefore cannot hold more than the budget.
A state marker (≤ 1 KiB) always settles. Bytes are bytes (`octet_length`), never characters.

**How the check stays cheap.** The store keeps a RUNNING total per caller per hour in `meta` (`held\n<caller>\n<hour>` = `{r, b}`),
changed in the same transaction as the row (add, settle, release, sweep). A check reads at most 24 (ferret) or 168 (person) small
rows, however many rows the caller holds. A counter is two non-negative whole numbers; anything else (not a number, malformed
JSON, a negative total) is DAMAGED and fails closed for that caller only: its NEW ids answer `503` with a sentence naming the
damaged counter (ids it already holds still replay; other callers are untouched), and nothing is clamped. The 7-day sweep skips a
damaged bucket instead of stopping, and the kernel logs it once after a sweep. A store that predates the counters can show a
damaged total for a caller whose old rows settle inside an hour that also holds new ones; it fails closed the same way until the hour leaves the window. Measured (M, a person with 19,950 rows / ~32 MB, box load ~15): summing the rows took
37-57 ms per begin; the running total takes about 2 ms. The window is whole hours; rows that predate the totals are not counted.

The cap counts per STORE, not globally per caller: a caller may hold its cap in each worker-db store it writes.

A write a store makes for itself (`SELF_CALLER`) is never capped. Rows leave by age: the store's chunked 7-day sweep (the
kernel runs it hourly for `receipts.db`), plus a receipt past its own window is replaced by the next call that uses its id.
The doctor warns when `receipts.db` passes 1 GiB.

## The old file

`state/kernel/receipts.sqlite` (the previous receipt model) is **never opened, converted or deleted**. There is no migration.
The doctor and `fyd --check` say once that it is unused and may be deleted; a request that was in flight when the daemon was
updated is unknown (its repeat finds no receipt and is a new request, so read the route's `reconcile` first when it matters).

## Natural idempotence

A route that dedupes in its **own ledger** declares `naturallyIdempotent: '<reason>'` and names the ledger in the reason (Ferrets'
start, move, handover and send are the examples, CORE-6c). It is not converted to `idempotent`: a second receipt over a ledger that
already answers a repeat adds a second source of truth.

## The Process bus

CORE-30a's request ids follow the same rule: one id per logical call, the kernel hands it to the owning store when that store is
worker-db and keeps its own receipt otherwise, only a 2xx or an unknown outcome is kept, caps are per caller.

## Asks v2: what A1b must do

Asks v2's `InMemoryReceipts` (`packages/core/asks/contract/v2/receipts.ts` on the `train/asks-v2` branch) is a third mechanism that
is **lost on restart**. A1b must delete it and answer through this path: `via: 'store'` with the stamp handed into the asks
store's transaction when asks is on worker-db (the intended shape), or `via: 'kernel'` while it is not. No receipt of its own.
