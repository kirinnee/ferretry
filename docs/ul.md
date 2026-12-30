# UL: the words of a text, explained where they stand

UL (ubiquitous language) keeps what the uncommon words of a text mean. On the page each use of such a word is dotted; a tap or the keyboard
shows its meaning and, on a line of its own, where it comes from. It is a plugin of its own (`packages/plugins/ul`): switched off, every text is
plain, nothing is read, no ferret is told about words, and no page knows the difference.

## A word

`{ term, aliases?, meaning, from }`: at most 80 letters for a name, 8 other names, 400 letters for the meaning. A plural a reader would write
is added to the other names when the words are read, because a page marks whole words only. `from` is `item`, `topic` or `project`.

## Namespaces

A word lives in a **namespace**, `{ kind, id }`: an item, a topic or a project. A read walks an ordered list of namespaces, nearest first, and
the nearest that names a word (by its term or one of its other names, in any case) keeps it. UL says nothing more about what a namespace is: a
later one (a bounded context, say) puts itself into the same list.

| A text on a page | The namespaces it reads, nearest first                                              |
| ---------------- | ----------------------------------------------------------------------------------- |
| item             | the item, its topic, the project of its ferret                                      |
| topic            | the topic, the project of its lead                                                  |
| task             | its topic, its project (a task's own terms are Board's and stand first on the page) |
| a ferret's chat  | the project of the ferret's folder                                                  |
| project          | the project                                                                         |

A namespace that cannot be found (Projects or Board off, a ferret with no project) is left out. The text still reads.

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
