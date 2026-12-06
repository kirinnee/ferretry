# Agenda

What waits on you: the ferrets' asks, the Inbox that lists them and the tasks you answer them with.

## On a slow link (high performance mode)

Two pieces in the app half keep the Inbox usable on a slow, lossy phone link.

- **Text first** (`app/lib/saver-mode.ts`). When the device's link mode (read from
  `@ferretry/plugin-connections/contract`, never published here) is `saver`, the Inbox and the nav count read only the
  machine's roll-up (`GET /v1/agenda/open`, paged) and draw each task from the roll-up's item: title, body, options,
  `askVersion`, `waitingSince`. A ferret's whole board (`GET /v1/ferrets/:id/agenda`: resolved records, history, versions,
  over a megabyte for a lead) is read when you open that task, once. The machine's own ledger is still read. No new route.
  What waits for the tap: the history and versions of an item, the conversation, and the title of an item merged into
  another (the bare id shows until then). In the normal mode nothing changes.
- **Offline copy** (`app/features/offline-copy/`). After each roll-up read that landed to the end, the open items on the
  machine are kept in the browser's IndexedDB `fy-agenda-offline`, one sealed row per machine. When the machine cannot be
  reached (its roll-up failed, or has been pending for 1.5 s) and the Inbox holds nothing live for it, the copy is drawn under
  "Can't reach <machine>" with "Offline copy, as of 3:42 PM" (Pacific time) until the live read lands. **It is read only:**
  an answer is never given from a copy, because the ask may have changed while this device was away.
  - **What is kept:** `select-items.ts` is a whitelist, rebuilt field by field: the title (`subject`), the body (`why`, at
    most 2,000 characters), the labels of a multiple-choice ask's options, whether it is an open item or a notice, and when
    it began waiting. At most 100 items per machine. Never kept, by construction: history, versions, answers, replies,
    delivery state, attachments, related tasks, an `input` ask (a secure entry's target and form), a parked (snoozed or
    replied) item, an item on the ferret's turn. Agenda items are authored text: the roll-up route's guard says it holds "no
    pane, page or vault text" (`manifest/actions/10-roll-up.actions.ts`).
  - **Wipe:** the person's own unpair (the shell's `forget`) AND a `4403` refusal (the shell's `refused` hook) delete a
    machine's row and key; the database itself goes with the last machine. The answer outbox (`fy-agenda-outbox`) is wiped on
    the person's own unpair only, **never** on a refusal, which a relay can forge. The refusal wipe happens when this device
    next reaches the machine and is refused; a device that never comes back online keeps its copy, as any offline copy does.
  - **THE HONEST LIMIT.** Each row is sealed with AES-GCM under a non-extractable WebCrypto key, but the browser keeps that key
    in the same database as the data. The seal stops a casual read of the raw IndexedDB files and a page-less backup. It does
    **not** stop script running on this origin, or anyone holding the unlocked phone. It is a speed bump, not a vault. A ferret
    can quote anything it saw in an ask's words, and that text is in the copy: an accepted risk (100 items per machine, text
    only). See [docs/security.md](../../../docs/security.md).
