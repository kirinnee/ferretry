# UL: the words of a text, explained where they stand

UL (ubiquitous language) keeps what the uncommon words of a text mean. On the page each use of such a word is dotted; a tap or the keyboard
shows its meaning and where it is explained. It is a plugin of its own (`packages/plugins/ul`): switched off, every text is plain, no ferret is
told about words, and no page knows the difference.

## A word

`{ term, aliases?, meaning, from }`: at most 80 letters for a name, 8 other names, 400 letters for the meaning. A plural a reader would write
is added to the other names when the words are read, because a page marks whole words only.

## Where a word lives

A word lives in a **namespace**: an item, a topic or a project. The nearest one wins. Each namespace is one small file,
`state/ul/words/<kind>-<id>.json` (`0600`, at most 100 words); a damaged file takes only its own words and is never written over. Nothing is
added to Asks' or Board's records, so an older build opens every item as before.

Built today: the words of an **item**. Those of a topic and a project are stored and served by the same routes, but nothing merges them into an
item's list yet.

## Who writes them

- A ferret, when it raises an item: `fy agenda add … --term "WORD=meaning"`. Asks keeps no words; it hands them over (`agenda.words`).
- The ferret that raised an item, or the owner, later: `fy ul show A12`, `fy ul set A12 "WORD|other name=meaning"`, `fy ul remove A12 WORD`.
- Another ferret is told that the item is not there. Only the owner writes for a whole project.

With UL off, the advice an item gets on its writing still names unexplained capitals, because nobody would show their meaning.

## The door

A page says only what it shows: `<ShownTextProvider shown={{ item: 'A12' }}>` (`@ferretry/app`). Every prose text below asks
`useShownWords`, which reads the one app hook `prose.words`. The words a page hands over itself (a task's own terms) stand first. With nobody behind the
hook, or a page that says nothing, no read is made. The list stays the same object until a word changes, so a long text is not read again.
