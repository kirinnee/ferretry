# DDD: a project's contexts, on its tasks and in its plans

A **context** is a part of a project with a meaning and a border of its own: Orders, Stock, Payments. The plugin `ddd`
(`packages/plugins/ddd`) shows which one a task, a topic or an item stands in, puts the border into the plan, and tells it to the ferret that
does the work and to its reviewer. It is told and checked, it is **not a lock** on files.

**It starts off** (`startsOff`, [plugin-system.md](design/plugin-system.md) §4.4): `fy plugin on ddd`, or its switch in Settings › Plugins. Off, no file
is read, no tag is drawn and no ferret is told a word.

## The contexts file

One `CONTEXTS.yaml` for the whole project, a file of the project like any other. It is looked for in the ferret's work folder, then in `docs/`,
`docs/standards/` and `docs/domain/`; the first one found counts. Ferretry only reads it: a ferret writes it as ordinary work.

```yaml
# A made-up shop.
contexts:
  Orders:
    desc: What a customer asked for, from the basket to the delivery day.
    folders: [services/orders, web/checkout]
    uses:
      Stock:
        for: the free amount of a thing
        through: services/stock/api
  Stock:
    desc: What lies in the warehouse and what of it is still free.
    folders: [services/stock]
```

- The key is the **name**, at most 40 letters.
- **`desc`** is one sentence of at most 240 letters, and needed. A context without it is left out, and the ferret is told.
- **`folders`** belong to the context, from the project's folder down. Of two that overlap the longer one counts (`web/checkout` before `web`). Exactly
  the same folder in two contexts belongs to the first one in the file, and one line says so.
- **`uses`** says what it may take from another context: `for` what, `through` what. What is not written there is a **crossing**.
- A folder of **no** context (root files, docs, shared tools) is no crossing, and no finding by itself.
- Fields it does not know are passed over.

A file that is broken, larger than 64 KiB or looks as if it holds a secret gives no context and one plain line. A project with no file gets one
piece of advice after a triage, once while the daemon runs. Nothing waits for either.

## Naming the context of a thing

The ferret names it; the owner sees it in the plan and says in words when it is wrong. There is no form.

- `fy ddd`: the contexts of the project it works in. `fy ddd F12`: what stands on a thing.
- `fy ddd set F12 Orders --cross "Stock=needs the free amount"`: at most two contexts and five crossings.
- `fy ddd remove F12`.

After `fy task triage`, and after a plan, a ferret whose task names none is asked for one. Only the ferret that works on a thing, or its lead, sets it.

## What it adds

The plan, the ferret and the reviewer hear it through the general places ([places.md](places.md)); a page shows it in a slot it offers to every
plugin. So Board, Agenda and Topics do not know this plugin, and with it off no page asks for anything.

| Place       | What stands there                                                                                                    |
| ----------- | -------------------------------------------------------------------------------------------------------------------- |
| Tag         | the context's name, on the row and the page                                                                          |
| Page        | a small section on a task, a topic and an item: what the context is, its folders, what it may use, each crossing     |
| Plan        | "Stays in Orders.", or one line for each crossing: a **new decision**, so that the owner's yes covers it             |
| Ferret      | where it stands, what it may use, what is agreed, and how to say a crossing before the yes                           |
| Reviewer    | the same border: a change in another context's folder that is no named crossing is a finding                          |

An item with no mark of its own shows the contexts of the tasks it is about; a topic, those of its tasks. A tiny task that crosses a border stays
tiny: its result says so.

### The section on a page

The section is the plugin's own panel (`app/views/mark-panel.tsx`), placed in the slot each page offers to every plugin: a task's `card.detail`,
the topic page's `topics.notes` and the item page's `agenda.item-notes` (the last two are general notes slots under the facts at the head of the
page, named for the page and not for this plugin). It reads `GET /v1/ddd/marks/:id` once when shown, and again when the page's stamp or subject
changes or the page comes back into view; it never polls. It shows the tag as a pill (the sentence behind it is its name and hint) and the lines as
plain text, a crossing in a heavier weight and no button: a person says a change in words. With no line, an unknown thing (404), an older computer
or an error it draws nothing, not even an empty box. With the plugin off no panel is placed, so no page asks and nothing is drawn.

## What is stored

`state/ddd/marks/<id>.json`, one small file for each thing: the contexts **as they read when it was marked**, its crossings, and the topic of a task.
Nothing is added to a task, a topic or an item, so switching the plugin off or going back to an older build changes none of them. A damaged file
takes only its own mark. A later change of `CONTEXTS.yaml` reaches a thing when it is set again.

## Declared gaps

- A ferret that works in a folder below the project's own finds only a file in or below that folder.
- A crossing named after the plan was written stands in it only once the plan is written again; `fy ddd set` says so.
