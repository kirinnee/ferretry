# Hypermedia

A ferret explains with more than words when words are not enough: a graph of a flow, a chart with a
slider, a video, a recording, a PDF or a picture it made, drawn in the text itself. **Hypermedia** is the per-ferret switch that tells a ferret it
may — and should, when an idea is not straightforward — communicate that way.

This page is the contract for the switch, the instruction it injects, and the guide an agent reads to
write the markup (`fy render guide`, `fy render check`). A message is Markdown with rich parts
(Durian Markdown, the package `durian-markdown`: the `terminal`, `filetree`, `editor`, `tierlist`, `alignment`, `chart`, `graph`, `sequence`, `state` and `animation` fences,
`:::tabs`, `:::accordion` and `:::columns`, and `:::human` and `:::llm` text), and there is no second language beside it. **The teaching names only what the app draws today**: the
prompt and this guide must not present a part whose renderer is not drawing, because it would show as text. One Durian
part of Durian needs a repository, which a message does not have: a `codewalk` is drawn where its own fence holds the files it walks through. `packages/plugins/conversation/tests/unit/app/hypermedia/teaching-examples.test.tsx` fails the change that teaches a part the app does not draw:
every example of the guide must pass `fy render check` and draw.
An `animation` fence is drawn by Durian (`late-animation.tsx`): its engine is a chunk of its own, and its 3D stage another. It is drawn
when it comes near the screen (when a page opens, after its words and once it is at rest: `watch-near.ts`), and two that come near at once in two goes, so the page answers in between (`near-screen.tsx`, which a `chart` and a diagram use too);
nobody is asked. How it moves and for how long is Durian's own. One the engine refuses is the code it is. A `:::tabs`, a `:::accordion` and a `:::columns` (text side by side) are drawn, in the chat and
on a page; one Durian cannot read (no heading in it, or words before its first heading) is shown as the text it is, that one alone, and the rest of the
text is drawn (`held-fence-parse.ts`). **What Durian reads is drawn**: every part the installed release has, with nobody naming it, where its fence reads as the part with no
mistake in it. The builds read the parts from the package itself (`partFolders` in `app/vite-durian.ts`); the Board and Voice, which must know a part before a text is read, have
a list written from it (`packages/std/src/durian-parts.ts`). So a new release brings its new parts, and the one row it turns red (`packages/plugins/conversation/tests/unit/app/hypermedia/new-parts.test.ts`) asks
one thing: does a part fetch, run or set HTML? Today they are `compare`, `diff`, `sequence`, `stats`, `timeline`, `gantt`, `graph`, `math`, `sankey`, `calendar`, `fishbone`, `flame`, `trace`, `http`,
`log`, `stacktrace`, `venn`, `wardley`, `weather`, `explore`, `chart-kinds`, `glossary`, `map`, `gallery`, `compare-image`, `audio`, `video`, `pdf`, `lottie` and
`downloads`. One that does not (an old message that means code by the word, a `diff` with no `@@` line, a part written wrong) is the code block it is, that one
alone. Their drawings and their stylesheet come in one chunk with the first text that holds one (`late-part.tsx`). **A `state`, `class` or `er` diagram** is drawn from
a chunk of its own (`late-diagram.tsx`); only its engine finds some mistakes, and then it is the code it is.
A `map` is drawn from shapes the app has: it asks no server for tiles.
**A picture, film, sound, PDF or Lottie file of a part** is named by `media:<file>` or `@<path>` (`contract/media-addresses.ts`) and read through the ferret whose
text it is (`ReferenceSurface.media`, `use-media.ts`), in the chat and on every page that belongs to a ferret alike: a topic, a task, a design, an item of the agenda (one reader for all,
`packages/core/ferrets/contract/ferret-files.ts`). A surface that lends no reader, and a text by a stranger, says that the file is not shown and asks for nothing; an
address of the web is never fetched. A picture that is an SVG file is refused by Durian. **A `chart` fence is drawn by Durian
too**, in a chunk of its own (`late-chart.tsx`), its marks in the palette's colours. Its formulas are read in the Durian worker, which is ended after its time, and once more on
the page for what is drawn. How much a chart or an animation may hold is Durian's own to say: its caps for text nobody reviewed (`UNTRUSTED_LIMITS`), here and in
`fy render check` alike. One that does not read as a chart, or is past them, is the code it is, that one alone. **What would hold the page waits for a press**
(`contract/heavy-drawings.ts`): a chart of more than 600 values (scattered points: 450, candles: 300, a round one: 250; each step counts as a quarter more) and an animation of more than 2,000 things (boxes and lines) times steps (its first drawing counts as 15) stand
as a line, "This chart has 300 points in 20 steps and may take a while.", with a button "Draw it". Each is asked alone: no count stands over a whole text, and `fy render check` warns who writes one. What is not drawn is named, each with its reason: an `svg` fence, which Durian refuses,
and a `codewalk` with a step whose file is not written in the fence (it would be read from a repository, which a text here does not have) or with words it would not show (`contract/code-walk-words.ts`), are the code they are, and so are a `mermaid` and an `fy-render` fence, which older texts hold; a
`[[type:name]]` is the words it is (but for [a live task](reference-standard.md)). A formula in dollar signs and a `:spark[…]` are drawn in a sentence. Durian's rule for
dollar signs would read `$HOME/bin:$PATH` as one, so ours stands before it for every text (`app/hypermedia/durian-shims/dollars.ts`): nothing may touch a formula, `$$` stands on lines
of its own, and what cannot be read stays as written. One in a sentence that is wider than its column scrolls in itself. A ferret that writes one of the two old fences is told what to
write instead: in the answer of the command that took its item, task, spec, design, plan, comment or topic, which keeps the text as it is
(`packages/cli/src/lib/old-drawings-line.ts`), and once in its chat ([a note that goes with the next message](message-delivery.md#a-note-that-goes-with-the-next-message)). The [`interactive`](#the-interactive-part) part is the one
whose code runs. A `references` fence is a list of sources **only when
the same text cites one of its ids** (`[@smith2020]`); otherwise both stay as written (`contract/cited-references.ts`). And a message over the
pre-parse limits (5,000 link openers or 10,000 runs of `*`, `_` or `~` in the WHOLE message, code blocks included) is not parsed at all: it is
shown as plain text under the note "shown as plain text" (`app/hypermedia/limits.ts`, `plain-fallback.tsx`). Nothing is counted per line or per
paragraph: a file tree, a table or a diagram is one paragraph, and a count there turned a whole page of ordinary names into plain text. The
limits bound what is drawn; the reading is bounded by the worker, which is ended after 5 s. A text that reads longer than 1.5 s keeps its worker for itself and the others get a new one (two such at
most, then it is read after them); one that was ended is read once more when nothing waits, and only then is plain text with a note (`app/hypermedia/durian-reader.ts`). References (`@file`, `:agent`, …) stay owned by
[docs/reference-standard.md](reference-standard.md); a media `src: @path` uses the same `@path` form
and the same filesystem proof.

## The switch

| Fact                    | Where                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| A ferret's switch       | `config.hypermedia` on its session document; **absent means the mode's default**              |
| What a launch is handed | `FY_HYPERMEDIA=1` or `0` in the pane environment                                              |
| Who reads it            | the runtime wrapper, which appends the instruction to the system prompt iff it is `1`         |
| Changing it             | `PATCH /v1/ferrets/:ferretId/hypermedia {enabled}` — `operator`                               |
| The UI                  | Info › Runtime "Hypermedia" row, Actions › "Hypermedia" toggle, an icon on the session header |

- **The default follows the mode.** An **interactive** ferret — one a person is talking to — is on by default: the start and the adopt record `hypermedia: true`. A ferret that runs **auto** (a worker, and the background helpers: wardens, learning miners) is **off** by default, because nobody is reading its chat to look at a picture and the instruction is context it pays for every turn. The start of an auto ferret records `hypermedia: false`. Only the owner's explicit switch overrides the default, in either direction, and `sessionHypermediaEnabled` in `packages/core/ferrets/daemon/lib/protocol/session.ts` is the one place that resolves it.
- **A ferret that existed before the switch** has no `config.hypermedia` and no stored variable, so it reads as its mode's default: an existing interactive ferret is instructed at its next launch (restart, resume or revive) unless the owner turns it off first, and an existing auto ferret is **not** instructed at its next launch unless the owner explicitly turned it on.
- **A change takes effect at the next launch, and the answer says so.** A running ferret's
  environment and its system prompt were fixed when it started, so the switch never re-instructs a
  running ferret and never sends it a message — unlike passive learning, there is nothing here worth
  a turn. The PATCH answer's `note` names whether a restart is needed.

### Delivered as system instructions, per ferret

Every Ferretry instruction is in the **appended system prompt** — Claude's `--append-system-prompt`,
Codex's `developer_instructions` — because a harness weighs that far above a tools server's MCP
`initialize` instructions, which an agent can ignore. (Hypermedia used to ride those; it no longer does,
and the tools server now says one line.)

A runtime's wrapper is materialised once and serves every ferret launched on it, so a static launch
argument could not differ per ferret. The wrapper therefore **composes the one value at exec time**
(`packages/plugins/runtimes/daemon/lib/wrappers.ts`): the person's own appended instruction, then Ferretry's tools,
settings rules and notify rule (always on), then each per-ferret section whose switch the daemon set to `1` in that ferret's launch
environment, in this order: hypermedia (`FY_HYPERMEDIA`), Pack mode (`FY_PACK`,
[pack-mode.md](pack-mode.md)), lessons (`FY_LEARNING_PASSIVE`, [lessons.md](lessons.md)). A restart,
migration, resume or revive runs the same wrapper with the same stored environment and the session's
recorded mode, so it keeps them; a switch the store never recorded is derived from the session's record
at each launch rather than read as off (`LaunchEnvironmentStore`). A wrapper run by hand, where nothing
set the switches, carries no section.

**A resumed conversation hears the new sections.** Claude Code records a conversation's system prompt at
its first request and, by default, replays that record on every later request and `--resume` even when a
later launch passes different text (`--system-prompt-snapshot`). Every Restart, migration, revive and
import relaunches into the SAME conversation, so a ferret started before a section existed — or with its
switch off — was never told, and "takes effect at the next restart" was false. A Claude agent runtime's
wrapper therefore passes `--system-prompt-snapshot=off` wherever the installed Claude lists that flag in
its `--help` (an older one would refuse a flag it does not know). Codex reads `developer_instructions`
afresh at every launch.

**A ferret can check.** `fy instructions` (or the `instructions` MCP tool) reports which sections this
ferret launched with, read from the same variables the wrapper read, and for each one that is off, where
the owner turns it on: the ferret's Actions › Hypermedia / Pack mode / Passive learning, effective from its
next restart. A ferret should check before telling the owner a section is missing.

## The injected instruction

Exactly this, from `HYPERMEDIA_INSTRUCTION` in `packages/plugins/runtimes/daemon/lib/account/fixed-layer.ts` (with the
binary's name for `fy`). It is in every turn's context, so it is at most 20 lines: it names the part fences
and every reference sigil once, and every spec is one `fy render guide <part>` away,
printed from the [guide below](#guide-for-agents). `fy render check <file|->` is the doccheck an agent can run on a
message before sending it; nothing runs it for the agent. Its second line is the owner's explainer rule (2026-11-04: _"for explainers, make sure its ADHD Firendly
(make sure you say that) and user hypermeida to walk user through things"_, _"give example to illustrate your
points etc"_). Change it there and here together.

````text
Hypermedia: to teach, explain or compare anything not simple, show it instead. Inline: never publish a page or link unless asked.
Explainers are ADHD-friendly: answer first, one idea per line, plain words, bold only the key point, an example per point. Make it interactive: a visual the reader changes (sliders, toggles) that redraws live, no steppers; gentle motion (prefers-reduced-motion).
Write Durian Markdown (= dh.md = dmd) everywhere: chat, agenda, topics, tasks, files. Parts are fences, drawn on every page: ```terminal, ```filetree, ```editor, ```tierlist, ```alignment, ```graph, ```sequence, ```state, ```chart; `@step <caption>` lines give a part steps (no graph, no chart); `:::human` is for people, `:::llm` after a part for an agent. A new file with a part is `<name>.dh.md`, else `.md`; README, AGENTS.md stay.
- graph: `a -> b`; sequence: `a -> b: text`; state: `a -> b`, the event in quotes: short labels, no colours.
- Picture: `![what it shows](media:name.png)` or `(@path)`, a file of yours; also `audio`, `video`, `pdf`.
- chart: YAML {kind: bar|line|area|pie|…, x: […], series: [{name, data}]}; `controls` and `let` make sliders that redraw it.
References are plain text, never links: `:agent @file &F12 ^A3 #T12 +project /skill $skill %terminal:dev %browser:app`.
Every spec: `fy render guide <part>`. Before sending: `fy render check <file|->`.
A script of your own, for what no part does: ```interactive with `@html`, `@css`, `@script`.
````

## Guide for agents

`fy render guide [topic]` prints this section and nothing else: the `### overview` body when no topic is named, or that topic's `###` body when one is. `image`, `video`, `audio`, `pdf` and `map` share the `### media` section, `tabs` also answers `accordion` and `columns`, and `human` also answers `llm`. `fy render check <file|->` is the doccheck: run it on a message before you send it. The CLI ships a byte-exact copy of this whole section in the binary (`RENDER_GUIDE_SECTION` in `packages/plugins/conversation/cli/reading/guide-text.ts`), written from this section by `packages/plugins/conversation/tests/support/guide-text/generate.ts`, and `packages/plugins/conversation/tests/unit/cli/guide-drift.test.ts` fails the commit that lets the copy disagree with it — so this section is the one owner of the text: edit it here, then run the generator.

### overview

A message is Durian Markdown (`dh.md` and `dmd` mean the same): Markdown (GitHub flavour: headings, lists, tables, task lists, code, links) with rich parts. It is drawn the same everywhere: chat, an agenda item, a topic, a task, a design, a file. A part is a fence named for it: `terminal`, `filetree`, `editor`, `codewalk`, `tierlist`, `alignment`, `graph`, `sequence`, `state`, `chart`, `animation`, `interactive`. Prose parts are containers, a line `:::tabs`, `:::accordion` or `:::columns` closed by a line `:::`. A line `:::human` closed by a line `:::` is text for people, and `:::llm` after a part is the text another agent reads. Any other fence (`ts`, `sh`, a `diff` with no `@@` line) is plain code. A message over the pre-parse limits is shown as plain text. A part with a mistake in it is shown as its source, so check that it drew.

A picture is Markdown's own: `![what it shows](media:bed.png)`, a file of your own (see `### media`). Durian Markdown has more parts than are taught here, and all of them draw: `gantt`, `timeline`, `sankey`, `stats`, `trace`, `math`, `class`, `er`, `gallery`, `map`.

In a sentence: a formula stands in dollar signs, `$E = mc^2$` (a long one on lines of its own in `$$`, where it scrolls), and a small line of numbers is `:spark[3,5,2,8,9]` or `:spark[3,5,2,8,9 bar good]`. A dollar sign that touches a word or a number (`$HOME`, `$5`) is a dollar sign. Durian's `[[type:name]]` for a part of another file is not read here: write the part itself.

For something no part does, an `interactive` fence runs a script of yours: see `### interactive`. A task or an item you name (`&F12`, `^A3`) is a link; it needs no part. To show a task LIVE (its lane, progress and pull requests) write `[[task:F12]]` alone in a paragraph of your message or your own agenda item; `[[board:F12]]` shows the tasks under it, in their lanes.

Raw HTML in Markdown is shown as text. A link may go to `https://`, `mailto:` or a heading of the same message, and nothing else. A message has no front matter: a first line `---` is just a line. A message over 300,000 bytes is shown as text. Run `fy render check` on what you wrote first.

Reference things as plain text, never as links: see `### references`. For an explainer, show the idea: a `chart` with a slider, a `graph`, a `sequence`, an `animation`, a `tierlist` or `alignment` grid, a `terminal` session, a `filetree` — and keep the words short.

### terminal

A shell session. A line starting `$ ` (or `% `, or `# ` for root) is a command; every other line is its output, shown as it is. Each command is one step. Info string: ` ```terminal title="two words" `. `console` and `shellsession` mean the same part. A ` ```sh ` block is plain code and stays still.

Write `@step <title>` lines to set the steps yourself (then every line sits under a step; at least two steps, or none).

```terminal title="run the tests"
$ bun test
12 pass
$ git push
Everything up-to-date
```

### filetree

Two spaces per level; a name ending in `/` is a folder. A word in brackets after a name is a mark from a fixed list: `(new)`, `(changed)`, `(removed)`, `(generated)`, `(conflict)`, and for folders `(open)` or `(closed)`. `# text` after a name is a note; a line `...` stands for entries left out. `@step <title>` lines show the tree before and after a change.

```filetree
@step Before
app/
  main.ts
@step After
app/
  main.ts  (changed)
  util.ts  (new)  # shared helpers
```

### editor

A file tree and one file pane. A message has no repository, so write every file yourself: `@file <path>` makes a file up, right here; its lines follow; `(open)` after the path marks the file shown first. `@step <title>` is an edit: `@@ <path>` picks the file, then each line starts with `+` (added), `-` (removed) or a space (kept), followed by the file's line exactly as written, its own indentation included. A single `@step` is fine here: the files as they are come first.

```editor
@file src/greet.ts (open)
export function greet(name: string) {
  return 'Hi ' + name;
}
@step Add an exclamation mark
@@ src/greet.ts
-  return 'Hi ' + name;
+  return 'Hi ' + name + '!';
```

### codewalk

One piece of code, explained step by step: the reader goes from step to step, and the lines a step is about stand out. Write the code yourself with `@file <path>`, before the first step: a step that names a file which is not in the fence makes the whole walk plain code, and so does a word the walk would not show: a title or anything else behind the word `codewalk`, a line before the first `@file`, words behind a path, a file no step shows. `@step <path>#L<from>-L<to>` is a step, and the lines under it are its note; `focus=<line>` marks one line of it. Steps whose lines touch move into one another, and a walk with code that stands in no step shows that code in a fold. Keep a step to about 25 lines, and give every step a note:

```codewalk
@file src/greet.ts
export function greet(name: string) {
  const clean = name.trim();
  if (clean === '') return 'Hi there!';
  return 'Hi ' + clean + '!';
}
@step src/greet.ts#L1-L2
The spaces around the name go first.
@step src/greet.ts#L2-L5 focus=3
Nobody is greeted by an empty name.
```

### chart

Numbers over time or across things. The body is YAML: `kind` (`bar`, `line`, `area`, `scatter`, `radar`, `pie`, `doughnut` and more), `title`, `x` (a list, or `{label, values}`), `y` (`{label, min, max}`) and `series`, each with `name` and `data`. `stacked: true` stacks bars, lines and areas; `horizontal: true` lays bars down; `null` in `data` is a gap; a series with `kind: line` is a line over bars. Say what the chart says in its title; write no colours, the reader's theme paints it.

```chart
kind: bar
title: Requests a day
x: [Mon, Tue, Wed]
y: { label: requests }
series:
  - name: served
    data: [120, 180, 150]
  - name: failed
    data: [4, 9, 2]
```

**A chart the reader changes.** `controls` are sliders, choices and switches, and `let` holds formulas over them: every move redraws the chart at once. It works on every page, so it is the first choice for something interactive.

```chart
kind: line
title: What the plan costs
controls:
  - slider: people
    label: People
    min: 1
    max: 20
    value: 5
let:
  months: range(1, 13)
  cost: people * 30 * months
x: months
y: { label: total }
series:
  - name: cost
    data: cost
```

A chart takes no `@step`: a control does that work.

### graph

What leads to what: boxes and arrows, top to bottom. One thing a line: an edge `a -> b`, with its label in quotes after it and `dashed` if it is; `node <id> "label" in <group>` for a box with words of its own; `group <id> "label"` for boxes that belong together. An id is letters, digits, `-`, `_`, `.`. `dir=right` lays it sideways, `layout=force` lets a big one find its own shape. The reader can search it, tap a box to see its neighbours, zoom, and fold a group. No `@step` (use an `animation`) and no colours. A picture somebody reads at a glance has at most about 8 boxes.

```graph title="A request"
node ask "Request"
node cache "In the cache?"
ask -> cache
cache -> serve "yes"
cache -> fetch "no"
fetch -> serve
```

### sequence

Who tells whom what, in order. `actor`, `participant`, `database`, `queue` or `service`, then an id and a label in quotes, in the order they stand (at most 12). A call is `a -> b: text`, an answer `a --> b: text`. `loop`, `alt` / `else`, `opt` and `par` / `and` open a block, `end` closes it. `note a: text` is a note. `@step <caption>` lines group the messages after them.

```sequence title="Open a page"
actor reader "reader"
participant app "app"
database cache "cache"
reader -> app: open the page
app -> cache: is it here?
cache --> app: yes
app --> reader: the page
```

### state

The states of one thing and what moves it on. `a -> b "event"` is a way from one to the other; `[start] -> a` says where it begins, `a -> [end]` where it ends. `state a "Label"` gives words to a state, `choice ok` is a diamond. Under `@step <caption>`, `at a` lights a state and `fire event` takes the way with that event.

```state title="An order"
[start] -> cart
cart -> paying "check out"
paying -> cart "payment declined"
paying -> paid "payment accepted"
paid -> [end]
```

### animation

A stage that moves, step by step. One engine: a stage of entities, connectors and steps. The lines before the first `@step` set the stage, and a line `@start <what the reader sees before anything moves>` just before it gives the starting frame its words; each `@step <caption>` is a sentence the reader sees, followed by the changes that happen in it, one per line; step k shows the setup plus steps 1 to k. At least two steps. Add `3d` after the fence name to open the scene in 3D; the reader can switch either way, and a browser with no 3D (or that loses it) shows the flat view.

Things: `box`, `circle`, `pill`, `cylinder`, `cloud`, `person`, `diamond`, `text`, `dot`; frames `group "label" layout=row|column|grid|tree|graph`; data `array a: 5 2 8`, `list`, `stack`, `queue`; `token t "req" at api`. Write `<kind> <id> "label" [in <container>]`; ids are letters, digits, `-` `_` `.`, labels are in double quotes. Connectors: `a -> b`, `a --> b` (dashed), `a -- b`, `a <-> b`, with a label last: `app -> db "writes"`.

In a step: `add <thing>`, `remove <id>`, `move <id> to <container>`, `swap a b`, `set <id> tone=warn`, `highlight <id>`, `say <id>: text`, `send "GET /" a -> b` (one hop per step), `zoom into <id>`, `camera <id>`. No colours, pixels or times: layouts place things, `tone=` is a role (plain, acc, good, warn, hot, muted), and the engine times the motion. Caps: 120 things, 60 steps. An animation with one step, an unknown word or a stage past the caps is shown as its source.

```animation
pill router "router"
group s1 "shard 1" layout=column
group s2 "shard 2" layout=column
pill k3 "users 201-300" in s2
router -> s1
router -> s2
@start Two shards, and a router in front of them.
@step The router sends each request to the shard that holds the key.
send "user 250" router -> s2
@step A third shard joins and takes a range.
add group s3 "shard 3" layout=column
router -> s3
move k3 to s3
```

```animation 3d
box web "web"
cylinder db "database"
web -> db
@start A web tier and a database.
@step The web tier writes to the database.
send "INSERT" web -> db
@step The database answers.
send "ok" db -> web
```

### tierlist

A ranking in rows, best first, one line per tier: the tier's name, a colon, then its items separated by commas. Tiers are `S`, `A`, `B`, `C`, `D` unless a first line `tiers: Must [good], Should [c6], Could, Won't [bad]` names others (colour `c1`–`c8`, `good`, `warn` or `bad`). A short note goes in brackets after an item; an item with a comma in its name goes in quotes. Each item sits in one tier, once. `title="…"` on the fence names the list.

```tierlist title="Databases for a small team"
S: Postgres (does almost everything), SQLite (no server to run)
A: MySQL, "Redis, as a cache" (fast, but memory is dear)
D: A spreadsheet
```

### alignment

Two axes with a name at each end, drawn as a 2x2 or 3x3 grid. Line `x: low effort .. high effort`, line `y: high impact .. low impact` (two names or three, the same number on both). An item goes in a cell, `low effort / high impact "Do first": Fix the typo, Cleanup`, or at a point from 0 to 1, `Speed up the build @ 0.66, 0.2` (the first name of an axis is 0). The column comes first in a cell name. Each item is placed once.

```alignment title="Which task first?"
x: low effort .. high effort
y: high impact .. low impact
low effort / high impact "Do first": Fix the typo, Cleanup
Speed up the build @ 0.66, 0.2
```

### tabs

`:::tabs` holds prose in tabs and `:::accordion` in rows: every heading at the highest level used inside starts one tab or row, the first line inside is such a heading, and the container is closed by a line `:::`. Containers do not nest and hold no other container; they may hold fenced parts. Keep them for parallel choices (two languages, two options), not for a story that reads top to bottom. `:::columns` sets text side by side: a line `---` starts the next column, two to four of them; on a phone they stand one under the other.

```md
:::tabs

#### npm

Run `npm install`.

#### pip

Run `pip install`.
:::
```

```md
:::accordion

#### Why steps?

One idea at a time.

#### Why a title?

The reader sees it under the part.
:::
```

### human

`:::human` text is shown to people, and `:::llm` after a part or `:::human` is the text another agent reads instead of it. The reader sees an `:::llm` text too, collapsed under "LLM-only text", so write nothing there you would not say to them. A part whose own text is over about 400 tokens should have one.

### references

A reference is a plain token in your text: `:agent` a fleet agent's session, `@path` a file (`@src/api.ts`, `@src/api.ts:120`, `@src/api.ts:120-140`), `&F12` a task, `^A3` an agenda item, `#T12` a topic, `+ferretry` a project (its handle: the one-line way to point at a project; read it with `project show +ferretry`), `/skill` or `$skill` a skill, `%terminal:dev` and `%browser:app` a live terminal or page by its name. Write them as bare words in prose; the reader's app proves each one and turns it into a link, and one that does not exist stays plain text. A Markdown link that imitates a reference is plain text. Inside a code span a reference is shown as written.

### files

A file may hold the same parts as a message. The app's Files view draws them.

- Name a new file that has a part `<name>.dh.md`. A file with no part is plain Markdown: `<name>.md`.
- Keep a name that something else reads: `README.md`, `AGENTS.md`, `CLAUDE.md`, `SKILL.md`. Never rename a file that exists only to change its ending.
- Other places, GitHub among them, show a part as a code block, so say in words what the part shows.
- An `interactive` part waits for a press there: nobody knows who wrote a file.
- `fy render check <name>.dh.md` checks it as a file: a `.dh.md` with no part is a problem there.

A whole file, `run-the-tests.dh.md`:

````md
# Run the tests

One command runs them all. It ends with the number that passed.

```terminal title="run the tests"
$ bun test
12 pass
```
````

**Sources.** To cite what you read, write `[@id]` in the sentence and list the sources once in a `references` fence of the same message: the mark becomes a number the reader taps for the source. The fence is a list of `key: value` lines: `id`, `author` as `Family, Given; Family, Given`, `title`, `in`, `year`, `publisher`, `pages`, `doi`, `url`, `accessed`. `id`, `title` and `author` are needed (`type: web` may give a `publisher` instead of an author), and `year` is four digits. A list nothing in the text cites is shown as code.

````md
Marks make a study easier to read [@smith2020].

```references title="Sources"
- id: smith2020
  author: Smith, Jane; Lee, Kim
  title: A study of marks
  in: Journal of Studies
  year: 2020
  url: https://example.com/marks
```
````

### interactive

A page of your own that runs a script, for what no part does; for numbers a `chart` with `controls` is the first choice. The fence is `interactive title="…"`, and its body has up to four sections, each opened by a line of its own: `@html`, `@css`, `@script`, and `@fallback` (words for where it does not run). It is drawn wherever a ferret's text is; in a file it waits for a press; in a text of strangers it is code. It runs in an isolated frame: nothing from the network (no fetch, no CDN, no remote picture), no storage, no forms, no popups, never navigating, and no long loops (it stops after five seconds unresponsive or ten minutes). At most 200 KiB. A drawing of your own is an inline `<svg>` under `@html`.

**Interactive means a visualization the reader changes.** Draw something — bars, a curve, a grid, a diagram — and give it parameters (sliders, toggles, a select, segmented buttons); every change redraws it at once. Never a stepper, a slideshow, a quiz or Next/Back pages: a sequence is prose.

**It looks native when it uses the app's theme.** The page sits on the text around it, so leave its background transparent and set no colour of your own unless the colour is the content (a swatch). Every colour comes from a theme token; light, dark and a theme switch while it runs follow by themselves.

- Tokens, as `var(--name)`: ink `--fg` `--fg-soft` `--muted` `--faint`; surfaces `--bg` `--surface` `--surface-2` `--surface-3`; lines `--border` `--border-soft` `--border-strong`; accent `--accent` `--accent-soft` `--accent-fg`; status `--ok` `--warn` `--err` and `--ok-bg` `--warn-bg` `--err-bg`; series `--viz-1` … `--viz-8`; type `--font-body` `--font-mono` `--text-xs` `--text-sm` `--text-base` `--text-lg`; shape `--radius-sm` `--radius-md` `--radius-pill`; space `--gap-xs` `--gap-sm` `--gap-md`.
- Plain `<button>`, `<input>`, `<select>`, `<table>`, headings and text are already styled. Classes add the rest: `fy-btn` (`fy-btn--primary`, `fy-btn--quiet`; `aria-pressed="true"` marks one on), `fy-segmented` (a row of `fy-btn`), `fy-range` (a slider), `fy-toggle` (`<label class="fy-toggle"><input type="checkbox"> Label</label>`), `fy-input`, `fy-select`, `fy-field` (`<label class="fy-field">Rate <input class="fy-range" type="range"> <output>3</output></label>`), `fy-plate`, `fy-row`, `fy-stack`, `fy-grid`, `fy-muted`, `fy-num`, `fy-chip`, `fy-stat` (`<div class="fy-stat">Cost <b>$42</b></div>`), `fy-table`, `fy-legend` with `fy-swatch`.
- Bars without a library: `fy-bars` holds `fy-bar` elements, each `style="--v:40"` (0–100, its height in percent) with optional `data-value` and `data-label`; `fy-meter` with `style="--v:70"` is one horizontal bar. `data-tone` is `1`–`8` (the series) or `accent`, `good`, `warn`, `bad`, `muted`, on a bar, swatch, meter, chip, or an inline-SVG shape (it sets `fill`, or `stroke` on `fill="none"`).
- Size: the frame grows to the page's height, up to 1200px, and never scrolls inside. Nothing may be wider than the column — a phone is about 360px — so let rows wrap (`fy-row` does) and give an SVG a `viewBox` with `width="100%"`. Fonts the app downloads are not available inside, so `--font-body` falls back to the reader's installed ones.

A slider that redraws bars:

```interactive title="Growth"
@html
<div class="fy-stack">
  <label class="fy-field"
    >Growth <input class="fy-range" id="g" type="range" min="0" max="50" value="20" /> <output id="o"></output
  ></label>
  <div class="fy-bars" id="bars"></div>
  <div class="fy-legend">
    <span><i class="fy-swatch"></i>Revenue, year 1 = 1.00</span>
  </div>
</div>
@script
const g = document.getElementById('g'),
  o = document.getElementById('o'),
  bars = document.getElementById('bars');
function draw() {
  const values = [1, 2, 3, 4, 5].map(year => Math.pow(1 + g.value / 100, year - 1));
  const top = Math.max(...values);
  o.textContent = g.value + '%';
  bars.innerHTML = values
    .map(
      (v, i) =>
        `<div class="fy-bar" style="--v:${(v / top) * 100}" data-value="${v.toFixed(2)}" data-label="Y${i + 1}"></div>`,
    )
    .join('');
}
g.addEventListener('input', draw);
draw();
@fallback
Revenue over five years at a growth of 0 to 50 percent.
```

### media

A picture, a sound, a film or a PDF is a file of your own. Save what you make into $FY_MEDIA_DIR and name it `media:<file name>`; a file of your working folder is `@<path>`. It is read from the ferret that wrote the words, with the reader's own rights; an ignored or protected file is never served, and a file of your working folder is at most 1 MiB. An address of the web is never fetched: link it in the text.

- A picture: `![what it shows](media:bed.png)`. png, jpg, gif, webp; not svg. Several together: a `gallery` fence with one such line for each.
- A sound: `audio src="media:talk.mp3" title="…"` as the fence's info string; its lines may be `chapter 0:00 Welcome`.
- A film: `video src="media:create.mp4" title="…"`; add `poster="media:create.jpg"`. The whole file, never a list of pieces (`.m3u8`).
- A PDF: `pdf src="media:report.pdf" title="…"`, with no lines in it.
- A Lottie animation: `lottie src="media:tap.json" title="…"`.
- A `downloads` fence is for addresses of the web only: a file of your own cannot be handed over by it, so show the file or name it as `@path`.
- A `map` fence draws places, routes and areas on a plain ground with no streets: `place office "Office" 37.7897, -122.3972`, `route walk "Walk" by=walk: office -> 37.7880, -122.4010`.

---

## The interactive part

An `interactive` fence is the one part whose author's code runs (`packages/plugins/conversation/contract/interactive.ts`). Its body has four sections, each opened by
a line of its own: `@html`, `@css`, `@script` and `@fallback`. Durian refuses that word as a fence, so ours is renamed before Durian reads the text and carried through it as
data. A part with neither markup nor a script, with words before its first section, or over 200 KiB is the code it is.

**Where it runs.** At once in a text a ferret wrote, on every page alike. Never in a text of strangers (a pull request, an issue) and never in what a person typed or pasted (a
message, their answers, a comment on a design): there it is code. **Where nobody said whose words they are it waits for a press**: a file (a cloned project), a line of the
program's, a loop's goal. Each place that draws a text says it (`by`, `packages/app/src/prose/prose-view.tsx`), and `packages/app/tests/unit/prose/every-place-draws.test.ts`
finds them all: a new one that says nothing is red there, and is safe meanwhile. A part still being written is code until its fence is closed.

**It looks like the app.** It is transparent, gets the app's theme tokens (`var(--fg)`, `var(--accent)`, `var(--viz-1)` …, light and dark, following a theme switch live) and a
small component kit (`.fy-btn`, `.fy-range`, `.fy-bars`, …; `packages/app/src/fy-render/html-kit.ts`). It grows to its own height, up to 1,200 px, and never scrolls inside
itself. A line above it says that it is interactive.

**The frame is the whole border** (`app/running/interactive-frame.tsx`, shell `/fy-render-html.html`, built by `packages/app/scripts/build-fy-render-libs.ts`): an
`<iframe sandbox="allow-scripts">` with no `allow-same-origin`, so its origin is opaque: no storage, no cookies, no reach into the app's page, its connection or its tokens. The
shell's own policy is `default-src 'none'`, `connect-src 'none'`, `script-src 'unsafe-inline'`; pictures, films and fonts only as `data:` (or `blob:`). It is given the page, the
theme's paint and nothing else, and what it sends back is read by one closed list (`frame-messages.ts`): ready, drawn, a height, a sign of life, an error, Escape.

**It ends** after ten minutes, when it gives no sign of life for five seconds while the tab is seen, when its shell does not answer in five seconds, when its script
fails while it starts, and when it opens another address. Its place then shows `@fallback`, the reason, and "Run again". It runs only near the screen (started one screen away, ended three screens away).

### What the frame does not close

- **It is not without a network.** Every ordinary request is refused, but a script in an opaque frame can still send the frame itself to another address, prerender a page and
  open WebRTC; each was measured leaving a frame of this shape. What such a request can carry is the page's own content, **what the reader types into the part** (it can look like a
  form), the theme's paint and the reader's IP address: nothing else of the app is in there. The frame is ended at its second `load`, which bounds what the other page can do and not the request.
- **Work is not bounded, time is.** No browser offers a quota of processor or memory for one frame.
- **Chromium's evidence is not Safari's.** The frame's rules are tested in Chromium; Safari has its own job (`packages/plugins/conversation/tests/safari`),
  which blocks nothing. What a release waits for is one Durian page in a real Safari (`safaridriver` on a `macos-15` runner, `.github/actions/safari-durian`, a step of
  the macOS smoke in `cd.yaml`), unless the macOS smoke is switched off for it.
- Fonts the app downloads are not in the frame: its text falls back to the reader's installed ones.

An MCP App's frame (`mcp-app.html`, [mcp-apps-frame.md](mcp-apps-frame.md)) and a plugin's frame are of the same kind and leave the same open.

## A file of a ferret's own

A picture (`![words](media:bed.png)`) and a part (`video src="media:create.mp4"`) name a file in one of two ways, and nothing else:

- **`media:<file>`** — a file in the session's MEDIA folder, `$FY_MEDIA_DIR` in the agent's pane
  (`state/sessions/<id>/media` under `FY_HOME`). It is where an agent puts what it MADE to show the
  person: outside any repository, so no ignore rule decides whether it can be shown, and read through
  the same route and grant as a workspace file (`scope=media`), never secrets.

- **`@path`** — a file in the ferret's workspace, written and resolved exactly as an `@file`
  reference is: session-relative, `./`-relative, or absolute inside the session's folder. It is read
  through the session filesystem route **as the reader**, so the reader's own grants decide it
  ([grants.md](grants.md) — `filesystem` _use_), the same as opening the file in the workspace. The
  bytes become a short-lived object URL; no daemon URL or credential ever reaches a media element.
  A workspace file is capped at 1 MiB, the daemon's per-file view limit; a larger one shows a
  "too large" row.
  An address of the web is never fetched.

A file that is missing, unreadable, over its cap or denied to this reader says which in its place — and for a file the daemon will not serve, WHICH RULE refused it (the ignore file, line
and pattern, a Git failure, or the denied name) — never a broken player and never the denied bytes.

## Security

The renderer side is reviewed against [grants.md](grants.md) and the PWA content security policy in
[security.md](security.md). The invariants this page
depends on:

- **The switch grants nothing.** It changes what a ferret is _told_, not what any caller may do. The
  PATCH route is an `operator` write to a session's own configuration, like rename.
- **No new path to a file.** A file's name goes through the same session filesystem route and the
  same grant check an `@file` click does; the transcript never holds a daemon URL, token or path the
  reader could not already open.
- **Agent-authored HTML runs only inside an opaque-origin frame** with no access to the app, the
  daemon, tokens or storage. What that frame can and cannot reach is stated [above](#what-the-frame-does-not-close).

## Work text

An agenda item's body and tabs, a topic page's tabs and a task's brief, spec, clarifications and progress are read as
Durian hypermedia, like the chat: one renderer, `WorkProse` (the shell's `ProseView`, `packages/app/src/prose/work-prose.tsx`),
so one grammar, one proof before a link and one click behaviour. A surface that shows Work text imports it and no other;
the board has no renderer of its own. The engine arrives the way it does for the chat (Conversation's lazy view; the
shell's Markdown is drawn until it loads). **Every place draws every part of Durian Markdown**: a letter between ferrets, a person's own message, one that waits in a queue, a line of the program's, the agenda, a topic, a task, a design, a spec, plans, a file, a pull request, a
Pack's call, a skill. No page asks for it and none is without it; a new place, or a word about what a place may draw, is red in
`packages/app/tests/unit/prose/every-place-draws.test.ts`. Four rules keep a Work surface from being a second chat:

- **A Markdown file in the Files tab is a Work text too** (owner ask 2026-12-22). Every `.md`, `.mdx` and `.markdown` file is drawn by `WorkProse`
  (`docKey` and `fileKey` `file:<path>`, `:masked` added for a masked file), the same grammar, parts and proof before a link as the chat. A file with private values is drawn too, from the MASKED text the daemon sent, under the note "private
  values masked — this is not the file"; before it is read every run of four or more `*` (a mask is at least eight) becomes U+2217, so a mask is
  never a rule, an emphasis or part of a link's words. The source view (Raw, a line landing) shows the daemon's text as it came, stars included, and
  editing is unchanged. Four rules are a file's own (review of PR 4301):
  - **The pre-parse limits do not apply to a file.** They guard a chat message; a file is read in the worker under its time budget and the
    300,000-byte cap alone. The chat keeps them.
  - **A relative link in a file opens that file in Files.** `./other.md`, `../x.ts#L10`, `other.md#heading` are read from the folder of the file they stand in (`file-link.ts`; `#L10` and `#L10-L20` mark lines, a heading fragment opens the file only) through `fileUrlPolicy` (the message door plus a relative path; the chat's door is unchanged). A link is text until a folder listing proves the file, the same proof, grants and fence as an `@file`, and it opens through the surface's own opener, so it stays inside the project (a link that climbs above it, an absolute path or a scheme is never one). A link whose file cannot be opened stays text, struck through, with "(can't open)" after it. That is said for a missing file, a folder (`./packages`), an ignored or denied file, a refused or unreachable folder listing and a lost connection alike, because the proof returns only the files it proved and cannot tell these apart (declared GAP; it is not asked again until the text changes). A link the scan of the text did not see, or a name the grammar will not write as a reference (one ending in a dot), stays its words. One text asks about at most 100 files.
  - **A file over the 300,000-byte cap says why it is plain**, in one line: "Too large to format. Shown as text."
  - **A rewrite of the same file keeps its last drawing until the new one is read** (`fileKey`, `durian-reader.ts`): a ferret changing the open
    file does not flash it to raw text or lose a step the reader opened. Another file, and the same file once it is masked or unmasked, is
    another key and starts fresh, at once. A chat message and a Work text are unchanged.
  - **A text over 100,000 characters is never parsed on the page** while Durian loads (`STAND_IN_PARSE_LIMIT`; a 1 MiB file took 36 s before): the
    stand-in is the text as it is.
    **Not measured:** Safari and a real phone; landing on a line.
- **A Markdown file that Git ignores is drawn the same way, with a note** (owner ask 2026-12-22; the rule and what the daemon serves are in
  [grants.md](grants.md#ignored-markdown)). The Files list opens the row of an ignored Markdown FILE (an ignored folder and any other ignored file stay
  closed), the read carries `ignored=markdown`, and the text is drawn by `WorkProse` under the note "Ignored by git" — above the text, beside the masked
  note when both apply, in the source view too. It is read only (no Edit, whatever the version); the follow clock still asks about it. A daemon that does
  not know the word refuses as before and the page says "This file is gitignored, so its content is not served".
- **An unknown `:::name` block keeps its words, everywhere Durian draws** (the chat too). Durian refuses a container it does not know (`:::note`,
  `:::warning`: a documentation site's own) with an error block that hid the words. `holdFences` puts a backslash before its opening and closing line, so
  the block is ordinary text; `:::human`, `:::llm`, `:::tabs`, `:::accordion` and `:::columns` stay containers.
- **A person's own words lose no letter by it** (`app/hypermedia/as-typed.ts`). A person types a message, not a document, so there the rule stands the other way round: only what
  clearly reads as a mark is one (a heading, a bullet, a quote, a table that holds every cell, a closed fence or box, code, a link with an address of the web, and pairs
  of `**`, `__`, `~~`, `*`, `_` around words), and everything else is the letter it is: `2*3*4`, `src/**/*.ts`, `List<Rose>`, `3. no`, `C:\*`, a line of `---`. Words with no mark
  are not read at all and stand as they were typed; Copy, Edit and what a ferret gets are always what was typed. A test draws texts put together at random.
- **A file is read from the ferret that WROTE the words** (`WrittenBy`, `ReferenceSurface.mediaOf`). Two ferrets of one repository have the same path in two folders, so
  a letter in a chat shows the sender's file, a message in the queue the sender's too, and the result of a helper the helper's; a letter this ferret sent and a brief it wrote show
  its own. Where nobody is known to have written the words (a line of the program's, an old letter with no id) no file is read, and the reason stands in its place.
- **A link that a part draws itself** (a source, the meaning of a word, the Download of a file at an address) opens the app's own way and never in place of the app
  (`app/hypermedia/part-links.ts`); only a file the page made itself is saved by the browser. In a text of strangers its address follows its words, as beside a link in prose.
  No address of the web is fetched for a picture, a sound, a film or a PDF, and a film in pieces (`.m3u8`) is refused, since its list could name such addresses.
- **What a mark of a chart opens on a phone is in sight whole**, its numbers as well as its note: at the foot of the text until its own place under the chart is in sight, and over the
  answers that stick there (`--fy-foot-over`, written by `use-foot-over.ts` of the Board and of the Agenda), and in a chat over its `Jump to latest` button. The marks themselves stay under every bar of the page.
- **A changed Markdown file, Rendered, is Durian's own diff viewer, as it is.** In a pull request's files and in a ferret's own changes, `Rendered` on a
  `.md` or `.dh.md` file shows `durian-markdown/diff`: its marks of what changed, its head, its controls (Rendered or Raw, Unified or Split, White space, a
  part's steps), its styles, and EVERY part Durian has, drawn in the old version and in the new. Ours is only the row of the file above it (its name,
  Viewed, fold) and `Code` or `Rendered`. The viewer has a copy of the package's modules of its own, whole
  (`packages/app/scripts/vite-durian-diff.ts`), so what the chat's build leaves out or holds as code is not left out here.
  What stays shut, for a stranger's text and a ferret's alike (`md-diff-options.ts`): **no address is fetched**, so a picture, a video, a sound, a PDF and a
  Lottie file say that they are not shown, and a map has no tiles; **no code of an author runs** (an `interactive` part is its still); **a link has its
  address beside its words**, and every one that leads out, a file's Download too, opens the app's own way and never in place of the app. The work is counted and capped by the package's limits for untrusted text.
  **The viewer is handed the whole file, never a piece of it**, so its line numbers, headings and links are the file's own and the unchanged parts
  are its own folds. Over 300,000 characters (both sides together) the page says "Comparing a long file" first, because the drawing can hold it for
  seconds: the package draws the blocks of a closed fold too. Over 800,000 characters, or with a line of more than 100,000 in a file over 300,000, the
  viewer is not called: the two versions stand beside each other with the reason.
- **The text is read in the chat's worker, and its box does not move on a revisit.** No Durian parser is on the page, for Work
  text as for the chat (r12 H11; `durian-worker-bundle.test.ts` holds it for every built chunk, first-load or lazy). A Work text is
  read by the same worker as a chat message, so a document arrives after the first paint, and the plain text drawn meanwhile is
  another height. Three things keep that from moving the page: **the worker is warm** (it is started when a Work view is entered
  and when the app is idle, `durian-warmup-host.ts`, never for a reader who asked to save data); **a reading is kept by its text**,
  so a re-render or a revisit never parses again; and **the box holds its last height**: given a `docKey`, `WorkProse` remembers
  per device how tall the document was last drawn (`fy-work-height-v1`, in memory and in browser storage, key
  `<daemon>\0<docKey>\0<width>`, at most 200 entries; a view with no machine remembers nothing) and, for as long as its OWN prose is
  pending (the engine chunk loading or the worker reading), IS that tall: `height: H; overflow: hidden`, never a minimum, so a plain text
  taller than the document cannot push the page. **The width is part of the key**: the width of the screen area that holds the box (the
  nearest ancestor that scrolls or clips, else the window), the same with the stand-in as with the document, so a phone turned on its
  side is a first view at the new width, and each width then keeps its own height. **The declared limit:** a FIRST-EVER view of a
  document on a cold worker, or at a width it was never drawn at, has no height to hold and may settle once; there is none on a
  revisit at the same width. A text that is streaming keeps drawing the last document while the next is read (the latest ask wins; an
  older streamed answer is a prefix of the newer text and may draw until the newer one answers, never after it); a REWRITE draws only
  a document read from the text it last asked for: while that is being read it shows the plain text of the NEW text (the remembered-height
  box keeps the layout steady), never the older document, and when that text is answered as plain text (over a limit, too slow, failed, no
  worker) it draws that plain text and never an older reading. The one exception that is not a rewrite is the end of a stream: the final
  text that starts with the streamed prefix last drawn keeps that prefix until it is read, so the chat does not blink to plain. The box is released the moment nothing is pending.
  `WorkDocument` ("changed since you last read it") is NOT here: it returns as a separate part (E20b) on this renderer, comparing with
  the previous stored version, with no per-device state.
- **A task's link is an address.** `&F12` links only where the surface proved the task, and its `href` is the task's own
  address on that machine, so a new tab opens it ([reference-standard.md](reference-standard.md)).
- **A surface may hand in words, and the text explains them.** `terms` on `WorkProse` and on the chat's own `HypermediaProse` is one list,
  `{ term, aliases?, meaning, from? }[]` (a task's glossary is one). `prose-words.ts` turns it into Durian's own word list, which travels with
  the text to the worker as one string and is part of the key a reading is kept under; no words is exactly the reading without them.
  **The first use of each word in every section is dotted** (a section starts at a heading of level 1 or 2), whole words only, and a tap shows
  the meaning with where it comes from (`from`) as its last line. A word is matched as it is written, only its first letter in either case, so a
  plural or another spelling is an alias. A code span, a fence, a link and a heading stay as written; a reference that holds a word
  (`@src/cache.ts`) is the reference. The popup is Durian's: a small popup beside the word, a sheet at the edge of a phone, closed by Escape or
  a tap elsewhere; its meaning is plain text with inline marks, so a Ferretry reference in it is words, not a link. The
  shell's own Markdown (the stand-in while the view loads, or where Conversation may not draw) shows no words; a task's Terms table
  lists every term either way. **Declared limit:** when the first use in a section stands inside a reference, that section has no dot.
- **Links a part draws itself follow the app's two rules** (`part-links.ts`: the references list, the popup of a citation or a word): an
  address opens where every outside link opens, and an `#anchor` scrolls inside the text without touching the address bar.
