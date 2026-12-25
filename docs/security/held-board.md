---
title: The Board's held pages on this device
summary: The Board's lane pages, lane counts and one task's read held on this device, and why that may be held.
---

# The Board's held pages on this device

So the board opens on a bad link, four Board reads are `keep: true` reads held in the device's held store (see
[the device's held reads](held-reads.md): sealed per machine, a speed bump, wiped on unpair, `4403`, a changed standing and
a grant refusal, bounded). They were `noStore`; each dropped it and says why in the manifest entry beside `keep`.

- `GET /v1/board/find` — one **page** of tasks: a lane of a project, a task's live children, or the tasks some ferrets own
  or hold. Only a page is held. The same route with `since=` is a delta: it names a moving version, answers no tag, and is
  read live, so the device holds nothing for it.
- `GET /v1/board/counts` — the header's numbers and each lane's count.
- `GET /v1/board/tasks/:taskId` (and its former path) — one task in full. **Tag only today:** it answers an etag and a
  `304`, but the app reads it with a plain read, so the device holds no copy of it yet (declared gap, rv1 L1).

- `GET /v1/board/projects` — **the names only**: each project's id and name, in their order, so a held task does not stand
  under a bare id. The app cuts them out of the answer before it keeps them; the folder and the merge order are never on the
  device. It is sent no tag: the list is always read whole. A grant refusal leaves an empty list behind.

**What is at rest** is the authored text of tasks as the board draws it: titles, summaries, now / done / next, PR links and
their state, lanes, who owns a task, the text of an ask a task shows, and each task's structural history plus its newest
five entries. A history entry can be a note, and a note can quote something a ferret saw; that is the same accepted risk
[the Inbox's held roll-up](held-inbox-roll-up.md) names. The routes are built under the text guard: **no pane, page or vault
text is ever in them**, and the counts hold numbers and the ids of tasks that could not be read. **Don't paste secrets into
a task or a note.** A task's older history (`GET /v1/board/tasks/:taskId/history`) is a child page that is **never held**.

**How stale it can be.** The tag of a held answer is a digest of the exact body, so anything a task says moving (activity
going stale with time, an ask changing) changes the tag. The device draws the held copy at once, marked as of its time,
then the live read replaces it or confirms it (`304`). Every write reads the task itself, never the held copy. A held
page is **display only**: nothing drawn from the store is sent again.

**Declared gap.** A held page is the page at the moment it was read; a task that moved out of a lane after that is drawn
in the old lane until the live read lands (a moment on a good link; the "as of" marker says how old it is).
