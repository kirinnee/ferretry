# Tags on a ferret

A **tag** is a short word on a ferret, to find it again and to hold the ferret list to it. A tag gives nobody anything: it says
nothing about what a ferret, a device or a person may do.

## Setting one

- **In the app:** a ferret's menu › **Tags…**. Each tag has its own button that takes it away, and the words other ferrets
  carry stand there to tap.
- **At a terminal:** `fy tag add garden shop`, `fy tag rm shop`, `fy tag ls`. Inside a ferret they act on that ferret; `-s <ferret>` names
  another. `fy tag ls` outside a ferret lists every tag on the machine with its ferrets.
- **The list:** a ferret's first two tags stand small behind its title, with how many more it has. The list's ⋯ menu offers **Only
  garden** for each tag that is there; while the list is held to one, a line above it says so and lets go. The choice belongs to the
  device. `fy ps --tag garden` does the same.

## The rules

- **One spelling.** Letters and digits of any language with single hyphens, in lowercase, at most 24 characters; a space between two words
  becomes a hyphen. A ferret has at most eight.
- **Who may.** The same as a rename: a person any ferret, a ferret only itself and its helpers.
- **Who set it is remembered**: the host, which device, or an agent and its ferret. A ferret cannot take away a tag a person set. A word a
  ferret set becomes the person's when a person sets it too; the other way round changes nothing. The app is told only which words an agent
  set, never which device.
- **A tag is one ferret's own.** A helper does not get its lead's tags, and a fork starts with none. A move to another login keeps them, for
  it is the same ferret.

## Where they live

`state/ferrets/tags.json`, by ferret id, beside the records and never in a ferret's own files. A daemon that does not know the file leaves it
alone. A file that cannot be read shows no tags, and nothing is written over it: a change is refused (`503 tags_unreadable`). The entry of a
deleted ferret goes with the next change of any other.

There is no route of their own: they are changed on `POST /v1/ferrets/:ferretId/rename` with `{ "tags": { "add": [], "remove": [] } }`, on
their own and never together with a name or a title, and read as `tags` (and `tagsByAgents`) on the ferret and `tags` on its row of the live
list. A list of tags a page cannot read is no tags; the ferret is still there.
