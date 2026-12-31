# DDD: a project's contexts, on its tasks and in its plans

A **context** is a part of a project with a meaning and a border of its own: Orders, Stock, Payments. The plugin `ddd`
(`packages/plugins/ddd`) keeps which one a task, a topic or an item stands in, puts the border into the plan, and tells it to the ferret that
does the work. It is told, it is **not a lock** on files.

**It is on** until the owner switches it off (`fy plugin off ddd`, or its switch in Settings › Plugins; a switch written by hand stays off, over an update too). Off, no file
is read, no tag is drawn and no ferret is told a word. Where a project has no `CONTEXTS.yaml` a plan and a page look as they did before. A ferret's start does not: with the plugin on, every ferret's start text holds the short section about a review in a project with parts (`instructions/borders.md`), and a lead's the section about the parts of a project too (`instructions/ddd.md`), about 830 letters together, with a contexts file or without one. The ferret that triages a task in such a project also hears one line about it, once for each line while the daemon runs: after a restart it comes again.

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
piece of advice after a triage, once while the daemon runs. Nothing waits for either. To set the parts up, ask a ferret for it: `fy ddd` shows it the
form of the file while there is none, and what was left out once there is one.

## Naming the context of a thing

The ferret names it; the owner sees it in the plan and says in words when it is wrong. There is no form.

- `fy ddd`: the contexts of the project it works in. `fy ddd F12`: what stands on a thing.
- `fy ddd set F12 Orders --cross "Stock=needs the free amount"`: at most two contexts and five crossings.
- `fy ddd remove F12`.

**A review started by hand** (`fy new … "review the last commit"`) has no task that names a context, so every ferret is told at its start: where
the project has a `CONTEXTS.yaml`, a use the file does not allow is a finding of its own, never minor, and the one who asked passes it on in its
first words. A reviewer had found such a crossing, called it minor, and it sank to a second page.

## Which imports cross

`git ls-files | fy ddd check -` (or `fy ddd check src/a.ts src/b.ts`) names each import that steps from a file of one context into a folder of another
that its `uses` does not name, or past the door `through` names. **It tells and stops nothing**: its exit code is 0 either way.

- It reads import lines only, at most 5,000 files of 256 KiB, on the ferret's side: no route, and the daemon opens no file.
- A `through` that is no path in the other context ("the order event") is a sentence: nothing is held against it.
- A file or an import of no context is passed over.
- A crossing a task named is still told until `CONTEXTS.yaml` names the use: that is where an agreed one stands for the next ferret.
- A name of one bare word (`events`) is a package, also where a context has a folder of that name. A quoted word that nothing takes in is no import.
- A line that is a comment is passed over; one behind code, or a comment block without a star before the line, is read.
- Gaps: a call over HTTP, a shared table, an import over several lines whose path stands alone on its line, an alias of a bundler (`@/stock`), PHP's `__DIR__ . '/…'`, and a
  package name that does not hold the folder's path are not seen. "No import crosses" is no proof.

After `fy task triage`, and after a plan, a ferret whose task names none is asked for one. Only the ferret that works on a thing, or its lead, sets it.
An item Ferretry itself asks about a ferret (a permission, a merge) takes none and shows none: no ferret's words stand beside that yes.

## What it adds

The plan, the ferret and the reviewer hear it through the general places ([places.md](places.md)); a page shows it in a slot it offers to every
plugin. So Board, Agenda and Topics do not know this plugin, and with it off no page asks for anything.

| Place        | What stands there                                                                                                                                                                                               |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page         | a small section on a task, a topic and an item: what the context is, its folders, what it may use, each crossing                                                                                                |
| Plan         | under "Where it stands", behind the goal: "Stays in Orders: <its sentence>", or "Stands in Orders: …" and for each crossing a **new decision** (so the yes to the plan covers it) with the door it goes through |
| Ferret       | where it stands, what it may use, what is agreed, and how to say a crossing before the yes                                                                                                                      |
| Reviewer     | the same border; a crossing is agreed only when the plan somebody said yes to names it, else a finding of its own                                                                                               |
| Verbs        | after a triage or a plan of a task that names none: which contexts there are and how to name one                                                                                                                |
| `fy ddd F12` | what the context is, its folders, what it may use, each crossing                                                                                                                                                |

An item with no mark of its own shows the contexts of the tasks it is about, with each of their crossings; a topic, those of its tasks. No page says
that a thing stays inside: the plan of a task does. A tiny task that crosses a border stays tiny: its result says so.

With UL on, the names of a thing's contexts, letter for letter, are the parts whose words UL shows under a word (`parts:` in `UL.yaml`, [ul.md](ul.md)): a task gives its own, an item its own or its tasks', a topic only the mark of its own. Without UL nothing is asked.

## What is stored

`state/ddd/marks/<id>.json`, one small file for each thing: the contexts **as they read when it was marked**, its crossings, and the topic of a task.
Nothing is added to a task, a topic or an item, so switching the plugin off or going back to an older build changes none of them. A damaged file
takes only its own mark. A later change of `CONTEXTS.yaml` reaches a thing when it is set again.

## Declared gaps

- A ferret that works in a folder below the project's own finds only a file in or below that folder.
- A crossing named after the plan was written stands in it only once the plan is written again; `fy ddd set` says so, and a plan that lost one says so.
