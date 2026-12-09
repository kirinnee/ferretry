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
  another (the bare id shows until then). In the normal mode the boards are read as ever (see the held roll-up below).
- **The held roll-up** (`app/features/held-inbox/`, `app/lib/agenda-rollup.ts`). The Inbox reads the roll-up as list rows
  (`GET /v1/agenda/open?view=summary`: the item without the long prose a list row never draws; a lead's ten long asks go from over
  a megabyte to a few kilobytes) through a held read, and the route is `keep: true`: each page is held in the device's sealed
  store (docs/security.md "The Inbox's held roll-up"), asked for again with its etag, and answered `304` when nothing moved. A new
  page draws the held rows at once, read only and "As of 3:42 PM" when old, until the machine's own read lands and replaces them;
  held rows are never counted and never make "Nothing needs you" true. In the normal mode the tasks are drawn from the
  roll-up's rows until a ferret's board lands, as the high performance mode always did. With no view the roll-up answers every item
  whole, which `fy agenda open` and the connector read.
  - **What is drawn** (`held-rows.ts`) is a whitelist, rebuilt field by field: the title (`subject`), the body (`why`, at most
    2,000 characters), the labels of a multiple-choice ask's options, whether it is an open item or a notice, and when it began
    waiting; at most 100 per machine; no `input` ask, parked item or item on the ferret's turn.
  - **Wipe** is the shell's: an unpair, a `4403`, or a narrowed standing wipes the machine's held reads. The answer outbox
    (`fy-agenda-outbox`) is wiped on the person's own unpair only, **never** on a refusal, which a relay can forge.
  - **The honest limit** is the held reads': sealed under a key the browser keeps beside the data, so a speed bump, not a vault,
    and a ferret can quote anything it saw in an ask's words. See [docs/security.md](../../../docs/security.md).
