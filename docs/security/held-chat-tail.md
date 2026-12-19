---
title: The chat's held tail on this device
summary: The chat's transcript tail, send ledger and queue held on this device.
---

# The chat's held tail on this device

So a chat opens on a bad link, the chat's three reads — the transcript tail
(`GET /v1/ferrets/:ferretId/log-page`, the tail only; an older page is never held), the send ledger (`…/sends`) and the
queue (`…/queue`) — are `keep: true` reads held in the device's held store (above: sealed, a speed bump, wiped on
unpair, `4403`, a changed standing and a grant refusal (a `403 grant_*` other than a step-up request: the held read is dropped
from the store and the chat stops drawing it, however the refusal and the first paint ordered), bounded). They were `noStore`; each dropped it and says why in its manifest entry.
The chat draws them with "As of 3:42 PM" (Pacific) until the live read lands. **A return reads only what is new:** the first
live read starts from the held tail and asks for the records after its `end` (`?from=<end>&file=<token>`, the daemon's own
earlier answer, which the daemon proves again: another file or a place past its end is a `409` and the whole tail is read);
the tail it then holds again is the held one joined to what came back, written to the same sealed key (so every wipe above
drops it). **Declared gap:** that return skips the whole-tail read whose tag changes when a Vault mask changes, so a value
masked AFTER a line was held is not re-masked in that line until the next whole-tail read; the held text was already drawn
from the store before this, so no new text reaches the screen. **What is at rest is the transcript as the chat shows it, not only text:**
the daemon's redacted tail (only values the Vault already knows are masked), so tool-call and tool-result rows, a
ferret's replies that **quote anything the ferret saw**, and the words of your sent and queued messages are in it. That is
wider than the 50-text-message copy it replaces (no tool output); it is bounded by the entry limit (a tail over 512 KiB is
not held) and it is the same text you can read in the chat. **Accepted risk:** your own messages hold whatever you typed
or pasted into them; **don't paste secrets into a chat.** Not held: questions, permission or sign-in prompts, input
requests, attachments or images, terminals, vault material, and never the words you typed that have not been sent yet
(the outbox, a separate store, not encrypted, wiped only by your own unpair). **Held rows are display only:** nothing
drawn from the store is ever sent or queued again — the outbox is the only sender — and a held ledger row still open is
marked unread from the moment the store saw it, so it never claims the daemon's current word. **It also stays readable, read-only, on a locked machine:** the chat drops its held tail only on a grant refusal, never on a lock.
