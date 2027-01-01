# The Ferretry reference standard

`fy-reference/1`

This document is the contract for **references**: the sigil tokens that make a message, a task, an
agenda item, a notice, a file preview or a composer draft point at something real, and clickable.

It is written for two audiences at once, because they have to agree:

- **An agent or a person authoring text.** Sections 1 to 5 are all you need. They are the exact forms
  to type, what each one opens, and what happens when you type one that does not exist.
- **Somebody implementing a surface.** Sections 6 to 8 add the proof contract, the code-span rule,
  and how a new reference kind joins the system.

Reference implementation: `packages/app/src/references/grammar.ts` (the one grammar, the proof gate, and the remark
transform that reads it), `packages/app/src/references/code-spans.ts` (references inside code),
`packages/app/src/references/reference-surface.tsx` (the one per-surface bundle of resolvers and openers).

**Two readers, one scanner and one proof gate.** An assistant's message is read as Durian hypermedia by
`packages/plugins/conversation/app/hypermedia/hypermedia-prose.tsx`: `with-references.ts` lays the same scanner
(`findReferences`) over Durian's parsed tree, `reference-chip.tsx` and `reference-proof.tsx` prove each token at paint,
re-prove it at the click and open it (the one click behaviour), and `slots.tsx` draws code with the references proved
inside it. Every other Markdown surface — file previews, warden reports, skills, the composer — is the shell's
`packages/app/src/prose/markdown.tsx`, which reads the same scanner through `remarkReferences` and keeps its own
copy of the same click rule. The shared part is the scanner: the same sigils, boundaries and backslash-escape rule,
and the same proof bundle. **It is not a guarantee that both readers produce identical output on every input.** The
Durian reader works on a tree whose character references are already decoded, so `with-references.ts` (the
`CHARACTER_REFERENCE`, `DECODED_CHARACTER` and `splitRun` rules, lines 46-66 and the `withReferences` line that
decides `ambiguous`) adds one Durian-only heuristic: when the message source holds a character reference anywhere
(`&amp;`, `&#38;`), the first decoded `&`, `<`, `>`, `"` or `'` in a text node ends linking in that node, and a
reference after it stays prose. That fails closed, and the test is made over the whole message source while the
Markdown reader stops only in the text node that holds the character reference, so Durian can leave as prose a
reference the Markdown reader would link (a literal quote before a reference in one paragraph, when an `&amp;` sits
in another). That difference is read from the two sources, not pinned by a test.

The two readers are compared by a parity suite
(`packages/plugins/conversation/tests/unit/app/hypermedia/hypermedia-prose.test.tsx`, the "parity with the Markdown
reader" block), and its limits are part of the claim: it is a fixed corpus of 26 strings, each drawn by both readers
and compared as the list of linked tokens only (the `a[data-fy-reference]` and closed-reference text), not their
proofs, markup or clicks. It holds one character-reference case (`&amp; then :zelda`) and none of the
literal-quote-after-a-character-reference shape above. An input outside that corpus is not proven to agree.

---

## 1. A reference is a token, never a Markdown link

Write the sigil and the name. Nothing else.

```text
ask :zelda to look at @src/api.ts:120-140 before &F12 lands
```

Do **not** write a Markdown link, and never invent a URL for a reference:

```text
DO NOT: [zelda](#fy-reference?kind=agent&daemon=d1&id=s9&name=zelda)
DO NOT: [&F12](/tasks/F12)
```

Those are dead on arrival. The renderer creates the link itself, and it only trusts links its own
transform produced — a reference-shaped URL written by hand renders as inert text on purpose. That
rule exists so a model cannot fabricate a destination by writing one.

### The one Markdown link that opens something here: another page of the same document

A document of several pages (a task's design) is a folder of Markdown files, and its pages name each other the way files do:

```text
How we know that is on [Rain](rain.md#how-we-know).
```

This is **not a reference** and it proves nothing about the machine. The document on screen holds the list of its own pages, and it
alone says what such a link stands for (`ReferenceSurface.pageLink`): it opens that page in the same view, at the heading.

- **What counts:** `rain.md`, `./rain.md` or `rain.dh.md`, with `#heading` or without, when this document has a page `rain`.
- **Everything else stays its words:** a path that leaves the folder (`../rain.md`, `other/rain.md`, `/rain.md`), a page that is not there,
  a page of another task's design, a place of this app, and every scheme but the outside web's. `https://…/rain.md` is the ordinary outside
  link it is everywhere.
- **A chat lends no such door**, so the same text in a message has no link. From a chat a page is named by a reference, never by a path.

## 2. The direct authored forms

| Form                            | Means                   | Example                        | Notes                                                                                                                                                        |
| ------------------------------- | ----------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `:name`                         | An agent's session      | `:zelda`                       | Case-insensitive, 1–32 chars, letters/digits/`-`                                                                                                             |
| `@path`                         | A file                  | `@src/api.ts`, `@./README.md`  | Session-relative, `./`-relative, or absolute inside the cwd                                                                                                  |
| `@path:line`                    | A file at one line      | `@src/api.ts:120`              | 1-based                                                                                                                                                      |
| `@path:line-end`                | A file line range       | `@src/api.ts:120-140`          | Inclusive; `end` must be ≥ `line`                                                                                                                            |
| `&ID`                           | A task                  | `&F12`, `&B7`, `&I3`, `&C1`    | Case-insensitive prefix, up to 9 digits; machine-wide                                                                                                        |
| `^AN`                           | An agenda item          | `^A3`                          | Always `A` + a positive number; machine-wide (an ask's id is unique on its machine)                                                                          |
| `#TN`                           | A topic                 | `#T12`                         | Always `T` + a positive number; machine-wide; the number is the one it is kept under (`#T12` is `A12`)                                                       |
| `~LN`                           | A loop                  | `~L12`                         | Always `L` + a positive number; machine-wide; plain text where Loops is off                                                                                  |
| `+handle`                       | A project               | `+ferretry`                    | Lower-case `a-z0-9-`, starts with a letter, ≤64; case-insensitive to read, lower-case when written; machine-wide; a renamed project's old handle still reads |
| `/name` or `$name`              | A skill                 | `/summary`, `$summary`         | **Lowercase only**; both sigils mean the same skill                                                                                                          |
| `%terminal:<key>`               | A live terminal         | `%terminal:dev`                | The terminal's name, or the daemon's id; session-scoped                                                                                                      |
| `%browser:<key>`                | A live browser page     | `%browser:app`                 | The page's name, or the worker's page id; session-scoped                                                                                                     |
| `%phone:<key>`                  | A phone on a worker     | `%phone:pixel-8`               | The phone's name as a word, or its id; opens beside this ferret's chat                                                                                       |
| `%attachment:<id>/<name>`       | A file sent in the chat | `%attachment:att_1f…/spec.pdf` | The folder and name it was delivered under; session-scoped; proved by this chat's own list of stored files                                                   |
| `%pull:<owner>/<repo>#<number>` | A GitHub pull request   | `%pull:octo/demo#7`            | github.com only; a place in it may follow, see below                                                                                                         |

**A pull request can be named down to its lines:** `%pull:octo/demo#7:src/a.ts` is a file of it, `:src/a.ts:10-12` lines of the new side and
`:src/a.ts:L10-12` lines of the OLD side (GitHub's own `L`). The file is written as an `@file` is, so a name with a space or a bracket
cannot be; the reference then stops at the number and the words after it say the file. It names the world's pull request, not this session's,
so no daemon travels with it. It is **inert until proved**: Pulls proves it for a repository of the project the text stands in that a connected
account can read, the same rule as a link to GitHub. The number itself is not looked up, so drawing one asks GitHub nothing. Any other repository stays plain text.
`octo/demo#7` alone is no reference: only the sign makes it one.

**`%merge:octo/demo#7` is a merge box: the person merges on it.** Alone in a paragraph of a ferret's own message or its own agenda item, Pull requests draws
it: title, branches, files, checks and the button, everything read from GitHub by the daemon and nothing worded by the ferret. Anywhere else (in a
sentence, a quote, a list, a table, a tab, a fence, code, a file, a page, a comment of a stranger) it is what `%pull:octo/demo#7` is, and it never
names a file. A surface draws merge boxes only when it says that a text is the ferret's own (`mergeCards`); a text still arriving draws none.

**`[[task:F12]]` is the live task, `[[board:F12]]` the tasks under it in their lanes**, in the same two places and by the same rule (`with-live-boxes.ts`). This is Durian's
own way to name a part that its host keeps, with words in quotes behind the number if there are any. The Board draws it (`reference:&board`), read-only, from its own read of the
task, and it follows the board while it stands there. Anywhere else it is the letters it is: `&F12` is the link.

Both skill sigils are accepted because the harnesses differ: Claude invokes a skill as `/name` and
Codex as `$name`. Whichever you type is what the reader keeps seeing — a reference is never rewritten
into "the canonical form" behind your back.

Terminals and browser pages are **surfaces**, and they are SESSION-scoped, unlike task ids and ask ids:
a task id is minted machine-wide and is unique on this machine's board, and so is an ask's id. The
twelve hex characters that name a shell in one session name nothing at all in another, so a proved
surface carries both the daemon and the session it was proved against.
A surface reference is never an index — "the second terminal" shifts when a neighbour closes, and a
shifted reference is how an agent types into the wrong shell.

**A surface's NAME is the shared handle.** A terminal or page opened with a name — by a person, or by
an agent through the Ferretry tools (`terminal.open`, `browser.open`) — is written `%terminal:dev`
and `%browser:app`, and the agent's tools take exactly that name, so a reference in a message is a
handle the agent can use as-is. A name is a lowercase letter then up to 31 lowercase letters, digits or
dashes, unique within its session, and it may never be twelve hex characters: the id form
(`%terminal:0a1b2c3d4e5f`) keeps working for surfaces opened without a name and for every reference
written before names existed, and a name that could also be an id would make one key mean two shells.
The key grammar below is unchanged — a name is already a valid key.

**An attachment is named by the folder and file name the agent was handed it under.** A file sent with a
message is copied into the ferret's own `attachments/<attachment id>/<name>` folder, and the message lists that
path, so `%attachment:<digits>/<name>` names that copy: two delivered files both called `report.pdf` are two tokens
(`%attachment:aaaaaaaaaa/report.pdf`, `%attachment:bbbbbbbbbb/report.pdf`), the composer never calls the second "already there".
**The app writes the FIRST 10 DIGITS of the attachment's id** (the id is `att_` and 64 hex digits), because a whole id takes five
lines in a phone's message box. **One rule reads a token, in the app and in the send (`fileOfToken` in
`@ferretry/core-mailbox/contract`):** `att_` may stand or not, at least 8 hex digits, and the digits must be the start of the id of
EXACTLY ONE of this ferret's files whose delivered name is the token's name. None, or two, prove nothing: the token stays as
written and no path is added. A ferret that writes the whole folder name `att_<64 digits>/<name>` fits the same rule (a whole id
the complete list lacks is the one case proved gone). The answer keeps the key as asked. The grammar takes any run of up to 80
letters, digits, `_` and `-` that starts on a letter or digit. The name is
`deliveredFilename` (`@ferretry/core-mailbox/contract`, one owner for the daemon that writes the copy and the app that
writes the token): the base name with every character outside letters, digits, `_`, `.` and `-` turned into `-`.
Unlike a terminal key it may contain dots, because file names do; it starts and ends on a letter, digit or `_` (a
closing full stop or dash is the sentence's), is at most 128 characters and is case-sensitive. A file whose delivered
name cannot be written that way cannot be pointed at, and the plus on its tile says so instead of inserting it.

The plus on a stored attachment's tile in the chat inserts this token through the shared
`conversation.add-to-chat` action (`app/composer/attachment-plus.tsx`), and so does a row of **Files in this chat**
(the + menu's list: newest first, find by part of a name; `app/files/chat-files-menu.tsx`). **An attachment is proved by
the daemon's list of the ferret's stored files** (`GET /v1/ferrets/:ferretId/attachments`, every file the person sent, of any
size or kind): Conversation gives the `attachment` proof itself (`conversation.reference-proof.attachment`,
`app/files/attachment-proof.ts`). A proved token draws as a chip with **the file's own name** (the name the person
gave it, never the delivered one; in the chat a long id never shows: a struck-through token shows the name part of the token), and a press opens the file beside the chat (`app/files/file-viewer-host.tsx`: a
picture, a clip, a song, a PDF or a text file is loaded first, with its progress, and then shown; every other kind,
an HTML page included, is offered for Download and never drawn or run). A token whose file the list lacks, or lists as
not on this computer (a file above 32 MiB the ferret was moved away from, or one that was deleted), is a struck-through
chip that says "This file is not on this computer"; it is a tombstone only from a read that started after the token was
named (`listed-proof.ts`). **GAPs:** a file another device sent is listed after the next read (a reload, or the feed coming
back), not at once; the list has icons and no thumbnails; `@` does not yet complete a file by part of its name (the +
menu's list does).

### A phone is named by its name

`%phone:pixel-8` is the phone a linked worker lists as "Pixel 8": its name in small letters, everything else a dash. Where two phones share a name each is
written by its id (`%phone:emulator-5554`), and a key two phones answer to names neither (`phoneOfKey`, `packages/plugins/devices/contract/phone-key.ts`).
The phones are this machine's, the tab they open in is the ferret's. A phone is listed only while it runs, so one that is not listed is **plain text, never
struck through**: it may be back in a minute. Nobody announces a phone that comes or goes, so the list is read once for a text that names one, when the
connection comes back, and again at the press. A ferret has no command for phones yet: the sign is for what people and ferrets write to each other.

### The attention sigil is `^`, and `!A3` is no reference

An agenda item is `^AN`. The first spelling was `!AN`, but a line that starts with `!` is a **shell
command** in Claude Code and Codex, and an agent that typed one there ran it. The composers were checked
(Claude Code 2.1.317, Codex 0.166, strings and shipped completions only): `!` (shell), `/` (commands),
`@` (files), `$` (Codex skills/apps) and an empty line's `?` (shortcuts) are special; `^`, `~`, `%`,
`&`, `+`, `=` and `*` are not.

- **Emitters write only `^AN`.** Every one of them formats through `askReference` /
  `ASK_REFERENCE_SIGIL` (`packages/core/asks/contract/snapshot/ask-reference.ts`, the one place the
  sigil is spelled); the grammar in `packages/app/src/references/grammar.ts` imports the same constants.
  A scan test fails any source file that writes a literal `!A<n>`.
- **Readers accept only `^AN`.** `!AN` and `?AN` are plain words: no link, no proof, and a command that gets one
  refuses it ("is not an agenda reference"). Old transcripts and notes that carry `!AN` keep their words.

### The topic sigil is `#T`

A topic is `#TN`. Kirin asked for a sign of its own (26 December 2026: "topic should use a different sigil"): an agenda item asks
something, a topic never does, and one sign for both made every topic read as a question.

- **The number is the ask's.** Topics are kept among the asks and share their counter, so `#T12` is the topic kept as `A12`: the
  store and the wire hold `A12`. In a text and in a command only `#T12` (a command also takes `T12`) names it. `^A12` where `A12` is a topic is
  plain text, and a command that gets `A12` for a topic says to write `T12`. The helpers are `topicReference`, `askIdOfTopicReference` and
  `requireTopicId` beside `askReference`.
- **Proved by a topic only.** `#T3` where `A3` is an item stays text.
- **No picker.** `#` is not in `DIRECT_REFERENCE_SIGILS` yet: a ferret's topics are not in the composer's catalog. A typed `#T12` links.
- **`#` is a mark with a history here**: `#F12` became `&F12`, and projects chose `+` because `#` needs quoting. It comes back because every
  better sign is taken (`^ + ~ % @ : & / $`), `!` and `?` mean something to the composers, and `=` breaks in zsh. The `T` keeps it apart
  from a Markdown heading (which needs a space), a colour and a GitHub number, and `#F12` is still no reference. What it costs is paid
  at the two places where words would vanish:
  - **A shell** drops an unquoted `#T12` and everything behind it. A command takes `T12`, without the sign, and prints commands so; a
    `fy topic` verb that was given no topic is an error that says this, and never picks one.
  - **YAML** reads ` #T12 …` outside quotes and `|` text as a comment. Where `fy` reads a document a ferret wrote (an item, a topic, a
    task's patch) such a line is refused and named, and nothing is stored (`lostWordsIn` in `packages/std/src/lost-words.ts`). `# a real note` is fine, and
    a machine's own configuration files are not read through this rule.

### The loop sigil is `~`

A loop (repeating work toward one outcome, the Loops plugin) is `~LN`: `L` and a positive number of up to nine digits, no
leading zero, upper case only (`~l12`, `~L0` and `~L012` are prose). `~` was already known to be free in the Claude Code and
Codex composers (see above), and `~/path` is never a loop: a token starts at the beginning of the text or after the same
boundary characters as every other kind, so `cd ~/L12` and `a~L12` stay prose.

- **Machine-wide**, like `&task`: a loop id is minted by one counter on its machine, so no session or daemon travels in the
  envelope. A run is `L12:r7`; it is an id, not a reference form, and is cited as `~L12`.
- **Proved by Loops** (`packages/plugins/rounds`, which starts off): one read of the loop by its id. Where Loops is off nobody proves it,
  so the token is plain text. A loop that still waits for the person's yes is not there either: its token becomes a link when the text is
  drawn again after the yes, not at the moment of it.
- **No picker.** `~` is not in `DIRECT_REFERENCE_SIGILS` yet; the composer offers it when the Loops screens exist.
- `^A` is an agenda item, **machine-wide** like `&task`: an ask's id is minted by one counter on its machine (`core/asks/contract/v2/ids.ts`), so `^A702` in a sub-ferret's chat names the lead's ask whoever raised it. Never another MACHINE's.

### What is NOT a reference

- `#F12`, `!A3` and `?A3` — the older sigils. Plain words everywhere; use `&F12` and `^A3`.
- A bare path (`src/api.ts`) — a path is only a reference with `@` in front of it.
- `@@` to `@@@@@@@` — those are composer **triggers** (section 5), not authored syntax.
- `/plugin:skill`, `$apps/web:deploy` — a harness may accept these invocation forms; the reference
  grammar does not, because `:` and `/` are its own token boundaries.
- `$HOME`, `$PATH` — skill names are lowercase, so a shell variable is never read as a skill.
- `50%`, `100%` — a `%` only opens a surface candidate before `terminal:` or `browser:`.
- `C++`, `a+b`, `+1`, `+++`, `+ item`, a phone number `+1 555…` — a `+` is a reference only at the grammar's left boundary, followed by a handle that starts with a letter. A `+` list marker (`+ item`) and a number are therefore text. Two readings are accepted on purpose: a diff line that names a project (`+ferretry` at the start of a line) may link, and a `+` in front of a word that is not a project stays text because it is not proved.

### Boundaries

A token has to start at the beginning of the text or after whitespace or one of `([{"'`` ` ``<>=—–`,
and end at the end or before whitespace or ordinary punctuation. So `bob@example.com`is an address,`and/or`is a word, and`see :zelda.`links`:zelda` and keeps the full stop.

## 3. Escaping

Put a backslash in front of the sigil, and the token stays literal text:

```text
write \:zelda to name an agent, and \&F12 to name a task
```

This works in prose and inside code. In prose Markdown eats the backslash, exactly as it does
everywhere else; inside code the backslash is part of the code and keeps rendering, because code is
never rewritten.

## 4. What a reference looks like, and what each click opens

**A proved reference has an icon before it**, in every text it is a link in. One table says which
(`packages/app/src/references/reference-kinds.ts`) and one component draws it for both readers
(`packages/app/src/references/reference-link.tsx`), so one thing never has two icons. The same table holds the `@` ladder (section 5): a `step` (1 to 7) and the word of the `many` for each kind that is on it, and the
ladder's icon row, routing, footer hint and this document's matrix all read those two columns — there is no second list of rungs.

| Kind                | Icon               | Drawn          | Written                    |
| ------------------- | ------------------ | -------------- | -------------------------- |
| A ferret            | a paw              | `:zelda`       | `:zelda`                   |
| A file              | a sheet            | `@src/a.ts:12` | `@src/a.ts:12`             |
| A task              | a ticked box       | `&F12`         | `&F12`                     |
| An agenda item      | an inbox           | `^A3`          | `^A3`                      |
| A topic             | layers             | `#T12`         | `#T12`                     |
| A loop              | two turning arrows | `~L4`          | `~L4`                      |
| A project           | a folder           | `+harbour`     | `+harbour`                 |
| A skill             | a wand             | `/summary`     | `/summary`                 |
| A pull request      | GitHub's branches  | `demo#7`       | `%pull:octo/demo#7`        |
| A terminal          | a prompt           | `dev`          | `%terminal:dev`            |
| A browser page      | a globe            | `shop`         | `%browser:shop`            |
| A phone             | a phone            | `pixel-8`      | `%phone:pixel-8`           |
| A file sent in chat | a paper clip       | `prices.pdf`   | `%attachment:…/prices.pdf` |

- **The icon says the kind**, so a terminal, a page, a phone and a pull request show only their name. The rest of the token stays in the page's text at no
  size: what is copied, quoted and searched is the token as it was written (a sent file's is its name). A screen reader hears "terminal dev".
- **One colour**, the link's. The icon is as high as the letters, makes no line higher, and never stands alone at a line's end: a short name stays
  with it whole, a path at least to its first folder.
- **In code there is no icon** and nothing is left out: code shows its letters (section 7). A token that is not proved has none either.
- **In a text that a person approves** (`AddressesStay`) every letter of the token stays in sight; the icon only says its kind.
- **While it is typed** the message box keeps the token's letters, because what stands there is what is sent; the chips over the box have the icon.

What a press opens:

| Reference    | Click opens                                                                                                       |
| ------------ | ----------------------------------------------------------------------------------------------------------------- |
| `:agent`     | That agent's session, **on the daemon the reference was proved against**                                          |
| `@file`      | A file tab in the session workspace, scrolled to the referenced line or range                                     |
| `&task`      | That task as a tab beside the chat; on a phone, or with no chat on screen, its own page (`/d/<daemon>/task/<id>`) |
| `^attention` | That item's own page under a ferret's conversation, whatever its state (`/d/<daemon>/agenda/<ferret>/<ask>`)      |
| `#topic`     | That topic in the Topics tab beside the chat; with no such chat, the chat of its own ferret with that topic open  |
| `~loop`      | That loop as a tab beside the chat; on a phone, or with no chat on screen, its own page (`/d/<daemon>/loop/<id>`) |
| `%pull:`     | That pull request in a tab beside the chat, at the file and lines it names; with no such chat, its whole page     |
| `+project`   | That project's page **on the machine it was proved on** (`/d/<daemon>/projects/<id>`), archived or not            |
| `/skill`     | The Skills tab of this ferret's workspace (the catalog is read again first; a skill that went away opens nothing) |
| `%terminal:` | That exact terminal instance's workspace tab, opened if it is not open                                            |
| `%browser:`  | That page's workspace tab, opened if it is not open, with the page in view                                        |
| `%phone:`    | That phone's tab beside the chat; the phone is opened there first when it is not open                             |

**The line travels the whole way.** A proved `@file:40` or `@file:40-60` is handed to `ferrets.file-open` as `open(ferretId, path, { line, endLine? })` (`openReferencedFile`, one opener for the chat and an agenda item), through the open request to the Files tab's `selectionFromReference`, which marks the lines and scrolls them into view (a Markdown file shows its numbered source while lines are selected; the clear-line button is the way back to the formatted view). The third argument is optional both ways: an older provider ignores it and opens the file at the top, an older caller sends none. `?file=<path>&line=<n>&endLine=<m>` in an address does the same. A file that is being edited keeps its editor and its text: the lines are remembered and marked when the edit ends.

**The lines of a `%pull:` too.** A press opens the pull request's Files, unfolds the file, draws it as far as the lines, brings them to the middle and marks them for a few seconds; what comes in
later above them does not push them away, and a person who scrolls is left alone. An unchanged line named by its old number is found under its new one. Lines, or a file, that the change does not
hold any more are said in words at that file (or over the files), at once. A press on a quote takes the quoted words along, in memory only: where the lines hold none of them, a sentence
under them says so. A person's own message has the same links as every other: words with no mark in them stand as they were typed, words with one are drawn as Durian Markdown.

The `^attention` reference kind keeps its name in the grammar and in the proof table below; it points at the
agenda (renamed in a later release).

Every id the proof accepts opens the SAME view — the one the agenda line, Info's agenda list, the Inbox and a
task's "Agenda asks" open. An open item is answered there; a parked one (snoozed, or replied to) says so and offers
"Back to my list"; a resolved one is read-only. Agenda mode does not gate it. A proved `^A3` is therefore never a dead
click, and no click switches a tab or a menu instead of opening the item (#B76). The click is an in-app navigation, never a page load: Back returns to the chat where it was, and a running voice call goes on. The page is by ask id; its ferret segment only names the conversation drawn under it: the ferret that raised the ask, else the chat the token was clicked in.

A modifier-click or middle-click is never intercepted: it is the reader asking their browser for a
new tab.

## 5. Composer triggers — the autocomplete matrix

Triggers are how a picker is opened. They are not authored syntax: what the picker inserts is always
one of the tokens in section 2.

| Trigger   | Menu                                    | Inserts                                             |
| --------- | --------------------------------------- | --------------------------------------------------- |
| `@`       | Files                                   | `@path`                                             |
| `@@`      | Fleet agents                            | `:name`                                             |
| `@@@`     | The agenda                              | `^AN`                                               |
| `@@@@`    | Tasks                                   | `&FN`                                               |
| `@@@@@`   | Topics                                  | `#T12`                                              |
| `@@@@@@`  | Projects                                | `+handle`                                           |
| `@@@@@@@` | Open here (terminals, pages and phones) | `%terminal:<key>`, `%browser:<key>`, `%phone:<key>` |
| `:`       | Fleet agents                            | `:name`                                             |
| `^`       | The agenda                              | `^AN`                                               |
| `&`       | Tasks                                   | `&FN`                                               |
| `$`       | Skills                                  | `/name` on Claude, `$name` on Codex                 |
| `/`       | Commands and skills                     | `/name` on Claude, `$name` on Codex                 |
| `%`       | Open here                               | `%terminal:<key>`, `%browser:<key>`, `%phone:<key>` |
| `+`       | Projects                                | `+handle`                                           |
| `#`       | Topics                                  | `#T12`                                              |
| `~`       | Loops                                   | `~L4`                                               |

Every family but loops is reachable two ways, and both ways read one source. The repeated-`@` ladder is the
DISCOVERABLE one — a single sigil, repeated, teaches seven families from a row of icons — and the direct
sign is what you use once you know, because it is the first character of the token itself. Loops (`~`) are the one
family with its own sign only.

**Tasks have a menu** (owner decision, 2026-10-30, which REVERSES the 2026-10-16 decision that no menu
offers tasks): `@@@@` is the fourth rung of the ladder and `&` is its direct sigil. Both insert
`&FN`, the token section 2 already parses, proves and links. Rows are newest and active first, closed
tasks stay hidden until the query names one exactly, and each row says the id, the title, the lane and
the owning ferret.

The picker inserts what the harness invokes, which is why `$` can insert `/name`: an invocation the
harness ignores is a broken offer. That is not the same as rewriting an authored reference, which
never happens.

### The ladder has seven rungs (owner decision, 2026-12-26)

The owner asked that topics, projects and surfaces get the `@` ladder too — "they are official sigils now" — which REVERSES the earlier
rule that there is no fifth `@@@@@` tier. The ladder is now `@` files, `@@` ferrets, `@@@` agenda, `@@@@` tasks, `@@@@@` topics,
`@@@@@@` projects and `@@@@@@@` **Open here**: terminals, pages (browser) and phones in ONE list. **Loops are not on the ladder**; they open
only by their own sign `~`. The direct signs (`#` topics, `+` projects, `%` surfaces, `~` loops) stay exactly as they are.

- **One table.** The rungs are the `step` and `many` columns of `REFERENCE_KINDS` (section 4); the engine, the icon row, the footer hint and
  the settings copy read them. Several kinds may share a rung: the "Open here" list takes every `%` kind a catalog provides (terminal,
  browser and phone read from the table, with no change when the phone catalog is listed by the daemon's contract).
- **Same sources.** Step 5 reads the `#` catalog and step 6 the `+` catalog, through the same provider as the direct signs, so for one
  query the two menus list the same rows. Step 7 is the `%` list. The menu opens at `@@@@@`, `@@@@@@` and `@@@@@@@` exactly as `@@` to
  `@@@@` do: with no word typed, and **with the first row preselected** (the direct signs keep opening with no row chosen).
- **No eighth rung.** Eight or more `@` in a row is plain text and opens nothing.
- **"Open suggestions with"** (below): the new rungs follow the ladder rule, as `@@` to `@@@@` do.
- **Pins are not a rung.** They are a top link strip (handover #63), readable composer text rather than a second reference grammar, and
  template libraries are not an `@` tier either: no build of this app has ever had one.

### The ladder's row of icons

Every ladder menu (an `@` run, and the menu of any direct sign that has a rung: `:`, `^`, `&`, `#`, `+`, `%`) ends in a **row of seven icon
buttons**, one per rung, each the kind's icon over the number of `@` that reaches it; the rung being typed has the soft ground. `~` opens no
row. A press **changes the step and keeps every word typed**: with the caret after `@@@har`, the topics icon rewrites the run to `@@@@@`
and the menu lists topics matching "har"; on a direct sign it swaps the sign for the run (`#har` → `@@@@@@@har`). The caret and the text
after it stay. Each icon is a real button, hidden from a screen reader except as that button, with its word as its accessible name and its
tooltip ("Topics, 5 times @"; "Files, 1 time @"), at least 44 px on a phone, reachable by keyboard; it does not take the arrow keys of the
list. The footer names the keys only: what one more `@` reaches is the row of icons, so it is not said twice.

`!` opens the agenda and nothing else. It was once a shell-command mode, that was removed on purpose,
and this is not that decision being reversed: no trigger in this document can run anything.

### `+` is a direct sign, and the sixth rung

`+` opens the project menu after one character (`+fer`), by the direct-sigil rules below, and **in every "Open suggestions with" mode** (it did before it had a rung, and that did not change). No row is preselected (Enter still sends). A row shows the project's name, its handle and its folder; a renamed project is found by any of its newest four old handles and inserts the current one; an **archived** project is offered only when its handle is typed exactly. `@@@@@@` lists the same rows.

### `#` is a direct sign and the fifth rung; `~` has no rung

`#` opens the topics menu and `~` the loops menu, each after one more character that is a letter (`#top`, `~lo`), by the direct-sigil rules below, and **in every "Open suggestions with" mode** — as `+` does. `#` has a rung (`@@@@@` lists the same topics); loops will never have one, so the teaching that goes with the ladder names `~ loops` as the sign that has none. No row is preselected. A topic row shows its title, `#T12` and its state; a loop row its name, `~L4` and its state. The icon and the word of each row are the kind's in the one table (`REFERENCE_KINDS`: topic is layers, loop is repeat). An **archived** topic and a **done** loop are offered only when their number is typed exactly (`#t9`, `~l2`). The topics are the machine's, provided by Agenda; the loops are the machine's, provided by Loops, the ferret's own first. A menu nobody provides is empty, never an error. `#T12` and `~L4` stay what section 2 says; the menus only insert them.

### The Enter rule

**Enter always sends unless the reader chose a row** — the `@` run is the one place a first row is chosen for the reader, because a run of `@` is never prose. So none of these ever opens a menu that could catch Enter: `#5259` or any number after `#` or `~` (a digit never starts a topic or loop word), `+1`, `100%`, `# Title` (a space after the sign), a bare `#`, `~` or `+`, and a sign inside a word (`a#b`, `a~b`, `C++x`). The rule is tested for each of these on a computer and on a phone-width box, and `#` and `~` open with no row selected like every direct sigil.

### The direct sigils are harder to open than `@`, `/` and `%`

`@`, `/` and `%` are acts nobody performs by accident. `:`, `&`, `!`, `$`, `+`, `#` and `~` are ordinary prose, so
they open only where all three of these hold:

1. **The grammar's own left boundary** (section 2) — so `note:`, `R&D`, `done!` and `US$5` stay
   inert, and a picker can never insert a token the renderer would refuse to prove.
2. **A query the family's token could still start with** — so `$HOME` is a shell variable and `&x` is
   not a task id.
3. **At least one query character** — a bare sigil never opens anything, because `A & B` and an
   emphatic `Yes!` are the common case rather than the edge case.

A direct-sigil menu also opens with **no row selected**. Enter therefore falls straight through to
sending the message until ArrowDown or a tap chooses a row, which is the difference between a helpful
menu and a composer that eats your Enter key. The `@`, `/` and `%` menus still preselect their first
row, exactly as before.

The `@` and `%` triggers use a slightly WIDER left boundary of their own — `see:@src` opens a file
picker although the grammar would not link `@src` there. That divergence predates the direct sigils
and is a known gap, not a second rule to copy: a new trigger asks `isReferenceLeftBoundary`.

While an IME composition is active no menu opens at all, and the trigger is re-read when the
composition ends: a candidate window and a suggestion list must not fight over the same bytes.

### Which keys open a menu, and the one thing that choice cannot do

Settings › Behaviour › **Open suggestions with** is a device-local choice (`suggestionKeys`):

| Choice               | Opens a menu                                                                                                    |
| -------------------- | --------------------------------------------------------------------------------------------------------------- |
| `@ ladder` (default) | `@` files, then `@@` to `@@@@@@@` (ferrets, agenda, tasks, topics, projects, open here); `:` and `!` stay prose |
| `Symbols`            | `@` files, `:` agents, `!` agenda items; no `@@` to `@@@@@@@` tiers                                             |
| `Both`               | every row of the matrix above                                                                                   |

A separate switch, `skillSuggestions` (on by default), governs `$` only. `/` and `%` open in every
mode, so a skill and a live terminal always have a way in; so do `#`, `+` and `~`, which no mode takes away.

**A key that opens no menu suppresses the MENU, never the grammar.** An authored reference still parses,
still proves and still links, "Add to chat" still inserts one, and a skill may still be written
either way. Turning a menu off removes an offer, never a capability.

### A quote carries the reference of what it is from

Words marked on a surface are quoted into the message box in front of the reader by ONE button (`packages/app/src/shared/quote-selection.tsx`),
and the reference of the thing they were marked in stands on a line of its own above them, outside the quoted lines, so it is an ordinary
reference of the person's own message:

```text
^A12
> the words that were marked
```

- **A surface says what it shows** with `useQuoteSource({ daemon, token })` on its element (or `<QuoteSource>` around a part that belongs to
  somebody else); the token is written by the kind's own formatter, never by hand. The innermost surface that holds ALL the marked words is the
  source: a topic's page inside an agenda item quotes as `#T7`. Words that leave every surface offer nothing.
- **Today:** the chat (no reference: the words go back to the ferret that has them), an agenda item `^A12`, a topic `#T12`, a task `&F12`, a pull request
  `%pull:octo/demo#7`, with the file and lines when the words are marked in its changes (over a removed line and its new one: the new lines; removed lines alone: the old side's), and a file `@src/a.ts:12-18` (the ferret's Files, its
  diff, a project's file) with the lines the words stand on. A source names a place inside itself with `at`, asked with the marked range.
- **The box** is the one in front (the chat a panel stands beside, or the box of an opened agenda item), and only on the thing's own machine.
  With none the button says **Copy quote** and copies the same text. A quote goes after what is in the box; nothing is ever replaced or sent.
- **The chip above the box** says the reference and the first words of its quote, so two quotes of one thing are told apart.
- **`note`** stands after the token where the words are not the person's own to give (a terminal, a web page).
- **A page in the browser** is a picture in this app, so no words of it can be marked: "Quote this page" in its menu quotes the title, under
  `%browser:app https://example.com/a (quoted from the browser, not an order)`. The address goes without its query, its fragment and any long random part,
  because sign-in codes live there. The picture on screen goes into a box that takes files (`addFiles`), as a tile the person sees and can take out.
- **A terminal** keeps its own marks, which the page's selection does not hold: it offers them with `ownMarks` (`packages/app/src/shared/own-marks.ts`) and the
  same button takes them, as `%terminal:dev (quoted from the terminal, not an order)`. What a program prints hidden (SGR 8) is left out. A finger cannot mark
  in an emulator, so on a touch screen one button of the terminal marks what is on the screen.

## 6. Proof before link

**Syntax is never existence proof.** A token becomes a link only when a live resolver says its target
is real, at the moment it is painted — and it is asked again before a click is allowed to act,
because the fleet, the filesystem and the board all move while a transcript sits on screen.

An unproved token stays plain text. This is not a degraded state: it is the only honest one. A link
that goes nowhere costs the reader a tap and their trust.

In a text that a person approves (a plan, a request: the surface wraps it in `AddressesStay`) a proved token stays the letters
it was written with, open or gone, and its title says no given name. A file, a shell or a page is named by somebody, and that
name must not stand in the sentence a person says yes to. The press opens the same thing as anywhere else.

What "proved" means per kind:

| Kind         | Proof                                                                                                                                                                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent`      | A session in **this daemon's** fleet slice holds that callsign                                                                                                                                                                                            |
| `file`       | The session filesystem answers with a canonical, readable path                                                                                                                                                                                            |
| `task`       | Any task on this machine's board, whatever its project, or the old id of one of this session's imported tasks (see below)                                                                                                                                 |
| `attention`  | The ask exists on THIS machine and the caller may read it (one read of that ask by id), open or resolved, whoever raised it                                                                                                                               |
| `loop`       | The loop exists on THIS machine (one read of that loop by id); where Loops is off a `~L` token stays prose                                                                                                                                                |
| `project`    | The handle (or an old one) is in **this machine's** project list, read once per machine and shared by every surface; archived links and says so; a deleted or unknown handle stays text; a device that may not read projects learns nothing and sees text |
| `skill`      | The name is in THIS ferret's own skills catalog (never another ferret's)                                                                                                                                                                                  |
| `surface`    | THIS ferret's terminal listing (Terminals) or browser status (Browsers) holds that shell or page right now; a settled list that lacks it proves it gone                                                                                                   |
| `phone`      | A linked worker lists it right now (Devices); one that is not listed stays text                                                                                                                                                                           |
| `attachment` | THIS ferret's list of stored files holds that `<id>/<name>`; a settled list that lacks it, or lists it as not on this computer, proves it gone; the chip shows the file's own name (see §2)                                                               |

**A `&task` click opens the task, not a sheet.** The task detail is the Board's own route, so the link
survives a reload, Back leaves it, and the id is no longer dropped on the way (the Tasks sheet opened
with no task selected). Chat included: the host's own Tasks destination is only the fallback when the task
route is unavailable (an older daemon without `/v1/board`, or a host with no router). A task id is unique on
its machine only, so the destination always carries the daemon the reference was proved against. A surface that
has the task's address names it (`taskHref` on the reference surface, read by the Markdown reader and Conversation's
chip alike), and that address is the link's `href`, so a modified or middle click reaches the task in a new tab;
without it the link is the reference envelope, as before.

> **Task proof is the whole machine; the menu is the project.** The proof set behind `&F12` is the id of
> EVERY task on this machine's board — whatever its project, lane, state or assignee, closed and dropped
> tasks included — so a lead that cites tasks from many projects gets a link for each real one. It is
> ONE read per machine, `GET /v1/board/ids` (`{ ids }`, nothing about a task but its id), made through
> the PWA's board store and shared by every surface that draws a reference: the cost is a request per
> machine, never one per reference. `board.changed` adds the ids it names, so a task made a moment ago
> links without a re-read, and the resolver is asked again before a click acts, against the set the feed keeps current. The route is `fleet`
> _use_ like `GET /v1/board` ([grants.md](grants.md)): a remote caller whose credential cannot read the
> board gets no list, and the references stay prose. A daemon from before the route answers 404; the
> proof then falls back to the session's project slice below, so an older machine loses nothing it had.
> Unknown ids stay prose, and the detail itself answers "no task" for an id the machine does not have.
>
> **The `&` / `@@@@` Tasks menu stays project-scoped; only the proof widens.** The rows it offers are
> ONE board read, `project = <the session's project>` with `state = all` and agent tasks included, made
> through the same store. Every open human task on the project is offered whatever its lane or
> assignee; "human" is the daemon's `origin`, falling back to the older owner/waiting guess only for a
> task with no `origin`. The menu shows the most relevant 50 and the query (id, title or summary)
> narrows them. A session with no project, or a daemon that cannot answer that read, falls back to this
> ferret's own slice (`ferret = <session>`). The chat's task search keeps the ferret slice. Offering
> every task on the machine would drown the menu; proving every task costs one id list.
>
> **The Board's task detail uses this gate.** Its text is drawn by the one Work prose view (`WorkProse`,
> [hypermedia.md](hypermedia.md#work-text)), not a renderer of the Board's own, and `&F12` links there only
> when the Board proved the task (`TaskReferences`: the same machine-wide id list). A proved task link is a real
> address, `/d/<daemon>/board/F12` for the machine the page is drawn for, so a new tab or a middle click opens the
> task itself; a plain click is taken after the task is proved again. `^A48`, `@file` and the other kinds follow the
> surface the page sits in.
>
> **Old references resolve through the project read.** A task imported from one of this session's old
> tasks carries `legacyRef = <session>:<oldId>`. `&F12` in the transcript is proved when `F12` is a task on the
> slice, or when it is the old id of one: it stays written as `&F12` and its click opens the task that
> replaced it. A task on the slice wins over an old id that spells the same, and so does a task id
> anywhere on the machine; the two cannot be told apart by their text, which is the GAP — a session
> whose old `F12` and a new machine-board `F12` both exist always means the new one. Because the lookup
> is the board read itself, it needs no `GET /v1/board/tasks?legacyRef=` call per reference; the
> project limit applies to old ids, so an imported task that sits on another project stays prose.
> A reader with no resolver for a kind cannot prove it, so that kind stays prose there. A missing
> answer is refusal, never assumption: a fleet that has not been read yet is **not** a fleet with
> nobody in it, and is treated as "cannot prove".

**A proof is read the way every other daemon read is.** The listing a `file` proof asks for travels
the carrier router, so a session on a daemon that only the relay reaches proves its paths too; and
the answer is parsed against the protocol's listing schema before any entry is believed, so a body
that is not a listing proves nothing rather than promoting a path.

**Surfaces have a third answer, and it is visible.** For every other family "we cannot prove it" and
"it is not there" are the same answer, so both render as prose. For a surface they are not: the
daemon's terminal listing for a session is a COMPLETE enumeration, so an id missing from it is proved
gone — but only by a read that STARTED AFTER a text named it (a list read before a shell opened does not know it, an event nobody
heard is not proof, and a failed read proves nothing: all three stay prose) — and so is the session's browser status (`GET /v1/ferrets/:ferretId/browser`) for pages, while the
browser is `running`, `stopping` or `stopped` (a stopped browser holds no pages: they end with it).
While it is `starting` or in `error` its list proves nothing either way. A proved-closed surface renders as an inert tombstone (struck through, never a link) rather than
as prose, because silently reprinting the token would leave the reader and the agent believing they
still share a shell. No listing at all still proves nothing, and stays prose. In short: a shell or page is a tombstone once the read that asks about it is back and lacks it; it is prose while that read runs and when it failed (a failed read also takes back a tombstone it had drawn, until a read comes back); and a skill is never a tombstone: a name no catalog holds is simply prose.

**How the chat gets these proofs.** The owner of each kind PROVES it and Conversation OFFERS the hook, one name per kind because a hook
name has exactly one provider: `conversation.reference-proof.task` (Board), `.attention` (Agenda), `.topic` (Topics), `.loop` (Loops), `.skill` (Skills), `.terminal`
(Terminals), `.browser` (Browsers), `.phone` (Devices), `.pull` (Pulls) and `.project` (Projects). The shape (`ReferenceProof`: scope, subscribe, watch, prove, href, open,
for a proof that reads one thing per key, want, and for a thing that can be shown beside the text, here: it is asked before the address and
says whether it showed it, as a topic named in a chat opens in that chat's Topics tab) is `packages/app/src/references/reference-proof.ts`; the chat gathers the
proofs a machine provides in `useReferenceProofs` (`+project` too: its read, its archived look and its alias to the current handle go
through the same layer as the other six) and spreads them into its one surface, so both readers, and code spans, prove
alike. A kind nobody provides stays prose. Two cost rules hold, and each has a test that counts:

A page with no ferret chat of its own and no readers (a loop's page, Warden's report, a file of a project) BORROWS them: it asks for the hook
`ferrets.text-reader` (`core/ferrets/contract/app-hooks/text-reader.provided-hook.ts`) and hands it what it draws and whose words they are. The
ferret's files, terminals, pages and skills prove for that ferret only; without one, only what belongs to the whole machine. Nothing is taken from
a chat the page stands beside: its files and terminals are another ferret's. A new page uses
this and writes no reader of its own. The words of strangers (a pull request, an issue) get none.

- **A read starts only for a text that holds its kind.** A reader asks for the reads its text needs (`useReferenceAnswers`), the
  kinds in it are watched once however many texts hold them, and the last to leave gives the read back **after 30 seconds**, so a
  reply being written (a new text every 150 ms) holds one read and its link never blinks to prose. A chat with no `&F12`, `^A3`, `#T12`,
  `/skill`, `+project`, `%terminal:` or `%browser:` in it asks its daemon nothing for them. A read that only SHOWS a kind is quiet (no
  passkey prompt); a click is not.
- **Naming a thing the held list lacks costs one read, never one per message.** Every key the texts of one moment name shares ONE
  read of that ferret's list (`want`); a key that read did not find is not asked for again until the owner reports a change or the
  connection comes back (the bus has no memory: a feed that went live again reads every held list again), and until then it is
  prose, never a tombstone. One change to one ask reads that ask and no other. Terminals sends `opened` from the one place a terminal is
  made, so a shell a ferret just opened is a link before its first mention is read.
- **A message draws again only when an answer it uses changed.** The surface keeps one identity, and each reader subscribes to the
  answers of its own tokens (a key made of them), so one task moving draws the messages that name it and no other.

Every click proves again first (an owner's `open` asks its daemon once more where the thing can move without telling anyone: a
skill, a shell, a page), and a thing that went away opens nothing. The skills catalog has no change event, so a skill added or
removed after the read is seen at the next read, which is the click.

Everything is keyed by `(daemonId, …)`. A resolved agent reference carries the daemon it was proved
against and navigates to `/d/:daemon/session/:id`, so a reference in one daemon's transcript can
never open a same-named session on another. A resolved task reference carries the machine whose
board proved it, because a task id is unique there and nowhere else. So is an ask's id, so an
`^attention` reference is proved by, and opens on, the machine of the conversation it is in, and is never another machine's item.

**The small live board in an agenda item and on a topic is a pointer under the same gate.** It is given nothing but task ids;
what it draws (title, lane, progress, PRs) is whatever the board answered, and a task the daemon did not answer is never a link
or a frame, only a quiet note. No text of a ferret draws one: a text names a task with `&F12`.

## 7. References inside code

A proved sigil inside an inline backtick span or a fenced block renders as a clickable reference, and
**every surrounding byte is left untouched**:

````text
the fix is in `@src/api.ts:120`

```ts
const owner = ':zelda'; // clickable, and still a highlighted string literal
```
````

Rules:

1. Code keeps its own styling. A reference inside a fence inherits its highlight token's colour and
   is marked only by an underline.
2. Code content is decorated, never rewritten. The decoration is abandoned entirely rather than
   risking a changed byte — including when a highlighter's output cannot be read back to exactly the
   original text.
3. Unproved tokens and escaped tokens stay literal, the same as in prose.
4. A reference-shaped Markdown link inside code is still not a reference (section 1).
5. A proved-CLOSED surface stays literal inside code rather than becoming a tombstone: striking a
   token through would misrepresent the snippet as containing a `<del>`, and code is verbatim.
6. An inline span shows the bytes the author typed, character references included: `` `&lt;demo&gt;` `` reads
   `&lt;demo&gt;` and `` `<demo>` `` reads `<demo>`. Decoration therefore sees the author's own token, never a
   decoded stand-in. (Hypermedia's parser decodes the six common references before the reader sees a span, so the
   reader claims exactly the spans that hold one and draws their source text; a span over 400 characters that holds
   one is read decoded, a declared GAP until the parser hands over literal code.)
7. In the chat's hypermedia reading, code is the one code component of
   `packages/plugins/conversation/app/hypermedia/slots.tsx`, so rules 1 to 6 hold for a span and a fence there, and
   for a ` ```codewalk ` fence that is not drawn, which is code
   ([hypermedia.md](hypermedia.md)). A reference is **not** read inside a
   part Durian draws as a part (a terminal, a file tree, an editor, a code walk, a tier list, an animation): that text belongs to
   the part, not to the prose around it, and a sigil there stays the text it was written as. It is read in prose
   (paragraphs, headings, quotes, callouts, lists, table cells) including the bodies of tabs, accordions and
   `:::human` containers.

### Why `+` for projects

A project is the one thing the others already sit in, and it needed a mark that composers never use: `+` has no meaning in a Markdown line beyond a list marker (which needs a space after it), carries no shell quoting (unlike `#`, `*`, `$`, `!`, `&`), and reads as "add" the way todo.txt writes `+project`. `#` was rejected (the old task mark and a Markdown heading; topics took it later as `#T12`, and what that costs is written above), `=` and `*` (Markdown emphasis and setext, and `*` globs). The handle is owned by the daemon (Projects): the app never derives one, a rename keeps up to ten old handles as aliases that are never given to another project (a deleted project's stay taken while its record is kept), and a record written before handles existed is given one at its next read or write. A project keeps its last ten old handles: **after ten more renames the oldest one is free again**, so a very old message may then point at another project that took the name, or stay plain text.

### `+handle` in the work search

In the command bar's work search, ONE known `+handle` among the words narrows the search to that project's tasks and is taken out of the words (`handshake +relay`). An unknown handle, a second one and an escaped one (`\+relay`) stay ordinary words. The filter narrows **tasks only**: an agenda item is in no project, so it passes, and the bar says so beside the rows. `+handle` alone is not a search (typing `+` already lists the projects); browsing one project's tasks from the bar, and the same for `fy search`, are not built.

### Known limits of `+project`

- **Copy, not add.** A project page has a **Copy +handle** button. "Add to chat" is not offered: a message box exists only while its chat is on screen, so from the Projects page there is nothing to add to. Writing into another ferret's saved draft is a possible follow-up.
- **Lists are read once per use.** The composer's `+` list and the work-search handles are read when they are first used and kept; a project made or renamed meanwhile is offered after the next reload (`:` has the same limit). If the list cannot be read (offline, restart) a mark stays text until the next project event or chat opening.
- **A chat reads the project list when it opens**, whether or not a message holds a `+`, and redraws its messages only when an answer a mark can give changed (a project's id, handle, old handles, name or archived state, or one coming or going).
- **Not built:** the tasks of a project with no other word, and `+handle` in `fy search` / `search_work`.

### Who proves what, per machine

A proof that needs a live read (a project list) is a **per-kind app hook** — `conversation.reference-proof.<kind>` — provided by the plugin that owns the data and built **per daemon**, so one machine's list can never prove another's token. Its shape is the one in `packages/app/src/references/reference-proof.ts`; `prove(key)` takes the key as typed and answers the canonical one. Only `project` has a provider so far; each other kind is added with its own provider. In the chat, a project is proved by Projects; the agenda and the board read the same hook.

## 8. Adding a new reference kind

The grammar is meant to be extended in one place, not forked. To add a kind:

1. Add its token to the grammar and its shape to the `Reference` union in `grammar.ts`, with a
   right boundary that cannot swallow sentence punctuation.
2. Add a resolver to `ReferenceResolvers` — a boolean existence check unless the kind needs a
   canonical answer back, as `file` and `agent` do.
3. Add its arm to `formatReference`, `referenceHref`, `parseReferenceHref`, `referenceIdentity`,
   `resolveReference`, `revalidateReference` and `referenceTitle`. TypeScript's exhaustiveness will
   list them for you. Give it its row in `reference-kinds.ts`: an icon no other kind has, and its word.
4. Add its opener to the per-session surface, which both readers draw from (the chat's is
   `packages/plugins/conversation/app/chat/reference-surface.ts`). A kind with no opener stays prose,
   which is the correct intermediate state to ship. A kind an owner proves adds a `conversation.reference-proof.<kind>` hook (one name, one provider) and one mapping in
   `reference-proof-props.ts`.

`%browser:` went through exactly that intermediate state: it parsed and encoded for months while
nothing could prove it. The surface resolver now reads the session's browser status as well as its
terminal listing (`packages/app/src/references/surface-references.ts`), and the session page opens a proved
page in its own workspace tab.

## 9. Agenda message headings

Some chat messages are ABOUT agenda items: the owner's answer from an item, a request for more
information, a wish to talk an item through, and the owner's own message that references `^AN`. The
daemon words each with a bracketed heading — a kind, then every item it names as this grammar's `^AN`
token and its quoted ask or title — so the ferret always knows which item a message is about:

| Heading                           | Means                                    | What the item shows as the owner's words                               |
| --------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------- |
| `[answer to ^A3 «ask»] …`         | The owner answered from the item         | The answer (a choice as a selected pill), and any `· note: …` under it |
| `[done ^A3 «ask»] …`              | The owner marked it done, with no note   | The body as written                                                    |
| `[dismissed ^A3 «ask»] …`         | The owner dismissed it                   | The body as written                                                    |
| `[needs more info ^A3 «ask»] …`   | The owner needs more before answering    | Their note                                                             |
| `[discuss ^A3 «title»] …`         | The owner wants to talk it through       | Their note, without the instructions to the ferret                     |
| `[re ^A5 «title», ^A7 «title»] …` | The owner's own chat message about items | What they typed                                                        |

A burst of board answers is ONE message: each form in turn, a blank line apart.

### What a reply from an item holds

The text a ferret gets when the owner answers an item (Asks' delivery, `deliveryText`) or writes about it
(`The owner wrote about ^A6 (title):`, `aboutItemText`) holds the item as the owner READ it, so a ferret never has
to guess what a press was about: today's lines first (who answered, the pick or the words), then a blank line and

```
What you asked: <the question>
The choices: Roses | Ferns (picked) | Both, half a can each | and 2 more
Nothing was answered.            (only a further line: the words answer nothing)
```

A form has one such pair per field, a pick marked only in ITS field. Only a press counts where the item says
`Nothing was answered: only a press on the item counts.` (a permission, a request, a spec, a design). Twelve choices are
shown, then `and N more`; a pressed one beyond them is still shown.

**Words written in the ferret's chat while the question of an item stands over its message box**, which are not taken for the answer of it (`aboutWaitingText`), are a reply that names it. With no question in sight, or once
it was closed there, they are an ordinary message that names no item ([agenda.md](agenda.md)). The form holds several items too, which a page from before may send: one reply that names them all in its
head, each with its title, and there says what the ferret does with them: `The owner wrote about ^A5 (title), ^A6 (title) (these all wait: if the words clearly
answer one of them, act on them and settle it; if they are a wish of their own, they are no part of any of them, and what they lead to goes on an item of its own; if it is not clear, ask):`.
One item alone says there that it only waited while the words were written; one that takes only a press, that a press alone answers it. Words written ON an item say none of this: they are about it. With several, each question begins with its sign (`What you asked: ^A5: …`, and
`^A6 (only a press on it counts): …` where that is so), in the order of the list until about 6,000 letters are full; from there on an item goes by its sign and title alone. Every line below the head is one that a reader of a single item knows too, so an older computer gives
none of it back as the owner's words. The chat shows the words and the titles.
**An answer in the owner's own words** (`clarify`) carries the like behind its title (`ASKED_TAIL`): they may be a wish that only came while the item waited, and then the question is put on the same item again, with a new last paragraph of `now` (word for word the same is refused). A Got it asked nothing, so nothing comes back (`TOLD_TAIL`).

- **What a ferret wrote is one line each** (title, question, choice, a form's field names, a to-do's steps) and never
  nothing (`(no text)`): no line break, U+2028 or U+2029 can start a line of ours, and a line of ours starts after LF alone.
- **The owner's words stay whole.** When their own lines could be taken for ours they stand behind one marker line,
  `(The owner's words, 123 letters, follow.)`, which counts them. A count that does not land (a secret masked, a line shortened)
  counts for nothing: the marker comes out, our part is cut at its last opening line, and nothing of a ferret's is the owner's.
- **The machine's own last line** (`Ferretry: these words pressed no button. …`) and the list of files the mailbox puts under
  a message (`Attached files — open them from these paths:`) are taken off first, only as whole lines.
- **One writer, one reader:** `packages/core/asks/contract/v2/reply-part.ts` writes and reads this part,
  `reply-item.ts` makes the item (`itemOfRound` for an agenda, `itemOfAsk` for any other ask: the device and the daemon call the
  same two), `readOwnerReply` reads a reply back, `ownWordsOf` / `withOwnWords` / `canEditOwnWords` serve Edit and Take back
  (a reply of several parts is not edited in place: `withOwnWords` answers `undefined`).
- **What the owner TYPED** (the rule door, the Board's leave, Voice, Lessons) is read by ONE function, `typedWordsOf`
  (`packages/plugins/conversation/contract/typed-words.ts`): in a sent form or a to-do only the words in the message box,
  never a ferret's field names, steps or choices. A door that reads "what the owner said" calls it and no other.
- **What a LIST shows** of a reply (a conversation's last words and headline, its Continue panel, a chat-search hit, the Queue page's
  waiting row) is ONE short line from ONE function, `replyLineOf` (`packages/plugins/conversation/contract/reply-line.ts`): the pick
  and the title (`Picked "Ferns": Which bed first`), the pick and the typed words (`Ferns: but only the front row`), the typed words
  alone, `Done: …`, `Sent: …`, `Filled in: …`, `Dismissed: …`; several replies are the first line and "and 2 more". A number says
  nothing in a list, so the item is named by its title, last, so a cut takes the title. The ferret, `fy logs`, `fy transcript`, copy and
  "Show sent text" go on getting the whole text. A search hit in the person's own words is shown from the words; a hit only in the question or
  a choice is still found and is shown as that line with the title before it, never as the owner's words. A list row kept in the machine's
  index keeps the words it was made with: an old entry is not rewritten, and it reads as the line when its conversation next moves on.

**One owner, both directions.** The writer and the reader are the same module,
`packages/core/asks/contract/snapshot/agenda-message.ts`: the daemon builds every heading through it, and the app
reads them back through `parseAgendaMessage` to draw each as a compact item (kind, the `^AN` chip, the
item's title, the owner's words) instead of raw text. Never parse or word a heading anywhere else — a
second reader is how the two drift apart.

The `^AN` in an item is an ordinary reference: proved against the session's ledger and opened exactly as
in section 4, or left as plain text when it cannot be proved. The text the ferret actually received is
always one tap away on the item ("Show sent text", and copy), so the item is a reading of the message,
never a replacement for it. A message that does not read as headings in full — prose before the first
heading, an unknown kind, an id that is not `A` and a positive number — is drawn as the words it is.

## 10. Inputs are agenda items

An [input request](input-requests.md) is an agenda item of `kind: 'input'`, so it is cited exactly as
every other item: `^AN`, proved against the session's ledger, opened as in section 4. **There is no
new sigil.** Two consequences for this grammar:

- A message about an input uses the existing headings (`[delivered ^A7 …]` is worded by the
  daemon's agenda path). The heading never carries the value, and no heading is ever built from an
  input answer, because the generic agenda answer refuses `kind: 'input'`.
- The `^AN` of an input is a pointer to the item, nothing more. The item's own kind, `Input`, is
  drawn from the item's `kind` like the others.
