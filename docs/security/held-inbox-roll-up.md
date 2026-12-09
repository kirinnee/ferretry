---
title: The Inbox's held roll-up on this device
summary: The Inbox's open and parked asks held as summary rows, and why that may be held.
---

# The Inbox's held roll-up on this device

So the Inbox draws what waits on you before the machine has answered, the roll-up
read (`GET /v1/agenda/open`, `keep: true`, no longer `noStore`) is one of the device's held reads (above). The app asks for it
as `view=summary`: every open and parked ask as a list row, which leaves off the long prose a list row never draws (premise,
decided, still open, impact, context, the main tab, the ferret's own tabs, the folded detail), on the item and in each
revision's record of what it said before. **At rest, then, is whatever else a row carries:** the title, the reason, the ask
and its options, the questions, form field definitions, steps, links, the ask's history entries and your replies, answer
receipts, and who raised it and when. An `input` (secure entry) ask already arrives with the list's fixed sentences, so a
secret's name, length and origin are never in a row. **Why that may be held, where `noStore` said it may not:** the route
serves authored ask text only (its guard: no pane, page or vault text); nothing in it is a credential, a working-tree byte or
a live value whose worth is freshness, because the next read confirms or replaces it by its etag (`304` when nothing moved)
and an answer is always sent with its ask's version, so the machine refuses one that was shaped from a changed ask
(`ask_changed`). **A ferret's ask can quote anything the ferret saw**, and that text is in a row: an accepted risk, the same
one the Inbox's old offline copy carried. What is **drawn** from a held roll-up is a smaller whitelist than what is held:
title, reason (2,000 characters), option labels, when it began waiting, for an open item or notice on your turn, newest 100
per machine, read only with no answer control, under "As of 3:42 PM" when it is more than 10 seconds old, and gone the moment
the machine's own read lands. **A machine that wants its unlock (the 8 h ended) still draws its held rows,** read-only, beside its one Unlock: the owner's ruling is that reads are not what is risky, writes are, and every act still needs the passkey. Held rows are never counted and never make "Nothing needs you" true. Bounds and wipes are the
held reads' own (unpair, `4403`, a narrowed standing); the old `fy-agenda-offline` database and its own key are no longer
written or read. The answers you gave and have not got through are a separate store (below), never wiped by a refusal.
