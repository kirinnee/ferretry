# UL: the words of a text, explained where they stand

UL (ubiquitous language) keeps what the uncommon words of a text mean. On the page each use of such a word is dotted; a tap or the keyboard
shows its meaning and, on a line of its own, where it comes from. It is a plugin of its own (`packages/plugins/ul`): switched off, every text is
plain, nothing is read, no ferret is told about words, and no page knows the difference.

## A word

`{ term, aliases?, meaning, from }`: at most 80 letters for a name, 8 other names, 400 letters for the meaning. A plural a reader would write
is added to the other names when the words are read, because a page marks whole words only. `from` is `item`, `topic` or `project`. A word of one part of a project (below) has the optional key `space`, the part's name, and `from` stays `project`: a page that does not know the key says "From the project", one that does says "From Orders".

## Namespaces

A word lives in a **namespace**, `{ kind, id }`: an item, a topic or a project. A read walks an ordered list of namespaces, nearest first, and
the nearest that names a word (by its term or one of its other names, in any case) keeps it. UL says nothing more about what a namespace is: a
later one (a bounded context, say) puts itself into the same list.

| A text on a page | The namespaces it reads, nearest first                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------ |
| item             | the item, its topic, the parts it belongs to, the project of its ferret                                      |
| topic            | the topic, the parts it belongs to, the project of its lead                                                  |
| task             | its topic, the parts it belongs to, its project (a task's own terms are Board's and stand first on the page) |
| a ferret's chat  | the project of the ferret's folder                                                                           |
| project          | the project                                                                                                  |

A namespace that cannot be found (Projects or Board off, a ferret with no project) is left out. The text still reads.
A task that Board has not filed on a project yet (it files a new task a little after it is made) is read in the project of the ferret that holds it; a task with no ferret, or a ferret in no project, has no project words.

## The parts of a project

A project may have parts with a language of their own (a bounded context, a team, a service). The words of a part stand in the project's
`UL.yaml`, at the same four places, under `parts:` and the part's name; the whole project's stay under `language:`:

```yaml
language:
  seedling: { desc: A young plant not yet in the bed. }
parts:
  Orders:
    basket: { desc: What a customer has picked and not paid for. }
```

UL does not know what makes a part. A plugin that does (the one that keeps the bounded contexts of a project) contributes to the hook
`ul.spaces`: an item `{ names(thing) }` that answers, for an item, a topic or a task (`{ kind, id }`), the names of the parts it belongs to,
nearest first. UL names nobody and imports nobody: with no contributor a read is what it was, and a contribution to a UL that is off is inert.

- **Rights first**: UL decides whether the caller may read the text, and only then asks for names. A ferret that may not read A12 hears
  "not there" and the hook is not called. Nor is it called for a text with no project (there is no file to read the parts in).
- **One question, bounded**: at most 5 names are taken, in the order the contributors answer, 200 ms is waited for each, and an answer that is
  late, throws or is not a list of texts gives no names; the log says whose.
- **Order**: the item, the topic, the names given (each: the repository's file, then the project folder's), then the project's `language`.
  The nearest that names a word keeps it, so a word in both `Orders` and `language` means "Orders" in an Orders text and the project's elsewhere.
- **Spelling**: a name is compared as the contributing plugin does it: runs of blanks are one space, the ends are trimmed, upper and lower
  case are the same. Two keys that become one: the first counts. A name over 40 letters or with a control character in it is no name; a file
  names at most 40 parts. The words of `language` are bounded (200) and the words of all the parts together are bounded (200) on their own, so a full `language` leaves the parts theirs.
- **Rename**: renaming a part needs the same rename in `UL.yaml`; a mark kept under the old name keeps it until it is set again.
- **Gap, and it is a wrong meaning**: for a topic only the names of the topic's own mark are given, never those of its tasks, and for an item its
  own mark or its tasks'. An item about a task of ANOTHER project than its ferret's gets that task's part name looked up in the item's own
  project's `UL.yaml`, so a part of the same name there gives a wrong meaning; nothing yet tells the two projects apart.
- **When a page sees a change**: a mark set while a page is open shows its words when the page is looked at again, not at once (nothing is
  published when a mark changes).
- **Not in it**: the words of a part in a ferret's chat (a ferret has no one part), and a page to write them.

## Where the words live

- **Item and topic**: one small file each, `state/ul/words/<kind>-<id>.json` (format 1, `0600`, at most 100 words, 512 KiB). A damaged file
  takes only its own words away: its own read answers 503 and is never written over, and as a farther namespace it is left out and logged.
- **Project**: the `UL.yaml` of its repository, never written by Ferretry. Four fixed places and no crawl: `UL.yaml`, `docs/UL.yaml`,
  `docs/standards/UL.yaml`, `docs/domain/UL.yaml`, the first nearest. Each is opened through the Kernel's `project-files` reader (no link, nothing
  outside the project), at most 64 KB, and read again only when its size or time moved. A file with a secret in it, a broken one or a
  large one gives no words. The text goes through the one bounded YAML reader (`@ferretry/std/yaml`: a budget for aliases, no tags, a limit
  on directives and nesting), never a parse of its own. The form is `language: { word: { desc, aliases?, status? } }`.

## Who reads and writes

The rule is Asks': a ferret reads and writes the words of an item or topic that it raised or that a helper of its own raised; anybody else is
told "not there". The owner reads and writes all. A topic is read by every ferret (as `fy topic show` reads any topic), so a topic's words come
with an item or a task whoever leads it. A project's words are the repository's and are read by every caller; nobody writes them here.

`GET /v1/ul/words/:kind/:id` (kind `item | topic | task | ferret | project`) answers `{ words }`. `PUT` (item and topic only) takes
`{ set: [{ term, aliases?, meaning }], remove: [names] }`, a word is taken off by any of its names, and publishes the event `ul.words-changed`
(`{ kind, id }`, no word in it) once the write landed.

`fy ul show|set|remove <^A12|T12>`: an item as it is cited in a text, a topic as it is written (a topic is kept under an ask's number, so on the wire it is A12 too); words are written `"WORD|other name=meaning"`.

## What a ferret is told

Three short texts, each only while its plugin runs and only to a lead: the item's (with Agenda), the topic's (with Topics) and the project's, which
shows the form of `UL.yaml`.

## The door

A page says only what it shows (an item, a topic, a task or a ferret) and the shell reads the one app hook `ul.words`, provided by this plugin
and named in its contract. With nobody behind the hook, or a page that says nothing, no request is made and no word is dotted.
