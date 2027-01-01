/**
 * The guide `fy render guide` prints: the `## Guide for agents` section of docs/hypermedia.md, from its heading line to
 * the `---` that closes it, GENERATED — never edited here. The doc owns the text; this constant only ships it in the
 * compiled binary, because a release has no repository beside it. Edit the doc, then run
 * `bun packages/plugins/conversation/tests/support/guide-text/generate.ts`; `tests/unit/cli/guide-drift.test.ts` fails
 * the commit that lets the two disagree.
 *
 * The section carries no example fence of the `fy-render` kind on purpose: this file is source, where
 * scripts/validate/no-fy-render-in-docs.sh refuses a fence opener.
 */
export const RENDER_GUIDE_SECTION = `
## Guide for agents

\`fy render guide [topic]\` prints this section and nothing else: the \`### overview\` body when no topic is named, or that topic's \`###\` body when one is. \`image\`, \`video\`, \`audio\`, \`pdf\` and \`map\` share the \`### media\` section, \`task\` and \`board\` share \`### task\`, \`tabs\` also answers \`accordion\`, and \`human\` also answers \`llm\`. \`fy render check <file|->\` is the doccheck: run it on a message before you send it. The CLI ships a byte-exact copy of this whole section in the binary (\`RENDER_GUIDE_SECTION\` in \`packages/plugins/conversation/cli/reading/guide-text.ts\`), written from this section by \`tests/support/guide-text/generate.ts\`, and \`tests/unit/cli/guide-drift.test.ts\` fails the commit that lets the copy disagree with it — so this section is the one owner of the text: edit it here, then run the generator.

Two shapes are deliberately absent from this section. An example fence of the \`fy-render\` kind, because the copy ships in the CLI's TypeScript source, where \`no-fy-render-in-docs.sh\` refuses a fence opener. And the per-type detail of \`fy-render\`: [fy-render.md](fy-render.md) holds the contract, and where the two disagree the contract wins and this section is wrong.

### overview

A message is Durian Markdown (\`dh.md\` and \`dmd\` mean the same): Markdown (GitHub flavour: headings, lists, tables, task lists, code, links) with rich parts. It is drawn the same everywhere: chat, an agenda item, a topic, a task, a design, a file. A part is a fence named for it: \`terminal\`, \`filetree\`, \`editor\`, \`tierlist\`, \`alignment\`, \`graph\`, \`sequence\`, \`state\`, \`chart\`, \`animation\`. Prose parts are containers, a line \`:::tabs\` or \`:::accordion\` closed by a line \`:::\`. A line \`:::human\` closed by a line \`:::\` is text for people, and \`:::llm\` after a part is the text another agent reads. Any other fence (\`ts\`, \`sh\`, a \`diff\` with no \`@@\` line) is plain code — and so is a \`codewalk\` fence, which the app does not draw. A message over the pre-parse limits is shown as plain text. A part with a mistake in it is shown as its source, so check that it drew.

A picture is Markdown's own: \`![what it shows](media:bed.png)\`, a file of your own (see \`### media\`). Durian Markdown has more parts than are taught here, and all of them draw: \`gantt\`, \`timeline\`, \`sankey\`, \`stats\`, \`trace\`, \`math\`, \`class\`, \`er\`, \`gallery\`, \`map\`.

One thing is drawn in a chat message only, by a different fence: a page that runs a script of yours, and live tasks. Its info string is exactly \`fy-render\`, line 1 \`type: <type>\`, line 2 \`alt: <one-line description>\`, then a line \`---\`, then the payload. Types: \`html\`, \`task\`, \`board\`, \`svg\`, \`lottie\`. Every other place (an item, a topic, a task, a design, a file) shows such a block as code, so never write one there. A broken block renders as an ordinary code fence with no warning.

Raw HTML in Markdown is shown as text. A link may go to \`https://\`, \`mailto:\` or a heading of the same message, and nothing else. A message has no front matter: a first line \`---\` is just a line. A message over 300,000 bytes is shown as text. Run \`fy render check\` on what you wrote first.

Reference things as plain text, never as links: see \`### references\`. For an explainer, show the idea: a \`chart\` with a slider, a \`graph\`, a \`sequence\`, an \`animation\`, a \`tierlist\` or \`alignment\` grid, a \`terminal\` session, a \`filetree\` — and keep the words short.

### terminal

A shell session. A line starting \`$ \` (or \`% \`, or \`# \` for root) is a command; every other line is its output, shown as it is. Each command is one step. Info string: \` \`\`\`terminal title="two words" \`. \`console\` and \`shellsession\` mean the same part. A \` \`\`\`sh \` block is plain code and stays still.

Write \`@step <title>\` lines to set the steps yourself (then every line sits under a step; at least two steps, or none).

\`\`\`terminal title="run the tests"
$ bun test
12 pass
$ git push
Everything up-to-date
\`\`\`

### filetree

Two spaces per level; a name ending in \`/\` is a folder. A word in brackets after a name is a mark from a fixed list: \`(new)\`, \`(changed)\`, \`(removed)\`, \`(generated)\`, \`(conflict)\`, and for folders \`(open)\` or \`(closed)\`. \`# text\` after a name is a note; a line \`...\` stands for entries left out. \`@step <title>\` lines show the tree before and after a change.

\`\`\`filetree
@step Before
app/
  main.ts
@step After
app/
  main.ts  (changed)
  util.ts  (new)  # shared helpers
\`\`\`

### editor

A file tree and one file pane. A message has no repository, so write every file yourself: \`@file <path>\` makes a file up, right here; its lines follow; \`(open)\` after the path marks the file shown first. \`@step <title>\` is an edit: \`@@ <path>\` picks the file, then each line starts with \`+\` (added), \`-\` (removed) or a space (kept), followed by the file's line exactly as written, its own indentation included. A single \`@step\` is fine here: the files as they are come first.

\`\`\`editor
@file src/greet.ts (open)
export function greet(name: string) {
  return 'Hi ' + name;
}
@step Add an exclamation mark
@@ src/greet.ts
-  return 'Hi ' + name;
+  return 'Hi ' + name + '!';
\`\`\`

### chart

Numbers over time or across things. The body is YAML: \`kind\` (\`bar\`, \`line\`, \`area\`, \`scatter\`, \`radar\`, \`pie\`, \`doughnut\` and more), \`title\`, \`x\` (a list, or \`{label, values}\`), \`y\` (\`{label, min, max}\`) and \`series\`, each with \`name\` and \`data\`. \`stacked: true\` stacks bars, lines and areas; \`horizontal: true\` lays bars down; \`null\` in \`data\` is a gap; a series with \`kind: line\` is a line over bars. Say what the chart says in its title; write no colours, the reader's theme paints it.

\`\`\`chart
kind: bar
title: Requests a day
x: [Mon, Tue, Wed]
y: { label: requests }
series:
  - name: served
    data: [120, 180, 150]
  - name: failed
    data: [4, 9, 2]
\`\`\`

**A chart the reader changes.** \`controls\` are sliders, choices and switches, and \`let\` holds formulas over them: every move redraws the chart at once. It works on every page, so it is the first choice for something interactive.

\`\`\`chart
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
\`\`\`

A chart takes no \`@step\`: a control does that work.

### graph

What leads to what: boxes and arrows, top to bottom. One thing a line: an edge \`a -> b\`, with its label in quotes after it and \`dashed\` if it is; \`node <id> "label" in <group>\` for a box with words of its own; \`group <id> "label"\` for boxes that belong together. An id is letters, digits, \`-\`, \`_\`, \`.\`. \`dir=right\` lays it sideways, \`layout=force\` lets a big one find its own shape. The reader can search it, tap a box to see its neighbours, zoom, and fold a group. No \`@step\` (use an \`animation\`) and no colours. A picture somebody reads at a glance has at most about 8 boxes.

\`\`\`graph title="A request"
node ask "Request"
node cache "In the cache?"
ask -> cache
cache -> serve "yes"
cache -> fetch "no"
fetch -> serve
\`\`\`

### sequence

Who tells whom what, in order. \`actor\`, \`participant\`, \`database\`, \`queue\` or \`service\`, then an id and a label in quotes, in the order they stand (at most 12). A call is \`a -> b: text\`, an answer \`a --> b: text\`. \`loop\`, \`alt\` / \`else\`, \`opt\` and \`par\` / \`and\` open a block, \`end\` closes it. \`note a: text\` is a note. \`@step <caption>\` lines group the messages after them.

\`\`\`sequence title="Open a page"
actor reader "reader"
participant app "app"
database cache "cache"
reader -> app: open the page
app -> cache: is it here?
cache --> app: yes
app --> reader: the page
\`\`\`

### state

The states of one thing and what moves it on. \`a -> b "event"\` is a way from one to the other; \`[start] -> a\` says where it begins, \`a -> [end]\` where it ends. \`state a "Label"\` gives words to a state, \`choice ok\` is a diamond. Under \`@step <caption>\`, \`at a\` lights a state and \`fire event\` takes the way with that event.

\`\`\`state title="An order"
[start] -> cart
cart -> paying "check out"
paying -> cart "payment declined"
paying -> paid "payment accepted"
paid -> [end]
\`\`\`

### animation

A stage that moves, step by step. One engine: a stage of entities, connectors and steps. The lines before the first \`@step\` set the stage, and a line \`@start <what the reader sees before anything moves>\` just before it gives the starting frame its words; each \`@step <caption>\` is a sentence the reader sees, followed by the changes that happen in it, one per line; step k shows the setup plus steps 1 to k. At least two steps. Add \`3d\` after the fence name to open the scene in 3D; the reader can switch either way, and a browser with no 3D (or that loses it) shows the flat view.

Things: \`box\`, \`circle\`, \`pill\`, \`cylinder\`, \`cloud\`, \`person\`, \`diamond\`, \`text\`, \`dot\`; frames \`group "label" layout=row|column|grid|tree|graph\`; data \`array a: 5 2 8\`, \`list\`, \`stack\`, \`queue\`; \`token t "req" at api\`. Write \`<kind> <id> "label" [in <container>]\`; ids are letters, digits, \`-\` \`_\` \`.\`, labels are in double quotes. Connectors: \`a -> b\`, \`a --> b\` (dashed), \`a -- b\`, \`a <-> b\`, with a label last: \`app -> db "writes"\`.

In a step: \`add <thing>\`, \`remove <id>\`, \`move <id> to <container>\`, \`swap a b\`, \`set <id> tone=warn\`, \`highlight <id>\`, \`say <id>: text\`, \`send "GET /" a -> b\` (one hop per step), \`zoom into <id>\`, \`camera <id>\`. No colours, pixels or times: layouts place things, \`tone=\` is a role (plain, acc, good, warn, hot, muted), and the engine times the motion. Caps: 120 things, 60 steps. An animation with one step, an unknown word or a stage past the caps is shown as its source.

\`\`\`animation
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
\`\`\`

\`\`\`animation 3d
box web "web"
cylinder db "database"
web -> db
@start A web tier and a database.
@step The web tier writes to the database.
send "INSERT" web -> db
@step The database answers.
send "ok" db -> web
\`\`\`

### tierlist

A ranking in rows, best first, one line per tier: the tier's name, a colon, then its items separated by commas. Tiers are \`S\`, \`A\`, \`B\`, \`C\`, \`D\` unless a first line \`tiers: Must [good], Should [c6], Could, Won't [bad]\` names others (colour \`c1\`–\`c8\`, \`good\`, \`warn\` or \`bad\`). A short note goes in brackets after an item; an item with a comma in its name goes in quotes. Each item sits in one tier, once. \`title="…"\` on the fence names the list.

\`\`\`tierlist title="Databases for a small team"
S: Postgres (does almost everything), SQLite (no server to run)
A: MySQL, "Redis, as a cache" (fast, but memory is dear)
D: A spreadsheet
\`\`\`

### alignment

Two axes with a name at each end, drawn as a 2x2 or 3x3 grid. Line \`x: low effort .. high effort\`, line \`y: high impact .. low impact\` (two names or three, the same number on both). An item goes in a cell, \`low effort / high impact "Do first": Fix the typo, Cleanup\`, or at a point from 0 to 1, \`Speed up the build @ 0.66, 0.2\` (the first name of an axis is 0). The column comes first in a cell name. Each item is placed once.

\`\`\`alignment title="Which task first?"
x: low effort .. high effort
y: high impact .. low impact
low effort / high impact "Do first": Fix the typo, Cleanup
Speed up the build @ 0.66, 0.2
\`\`\`

### tabs

\`:::tabs\` holds prose in tabs and \`:::accordion\` in rows: every heading at the highest level used inside starts one tab or row, the first line inside is such a heading, and the container is closed by a line \`:::\`. Containers do not nest and hold no other container; they may hold fenced parts. Keep them for parallel choices (two languages, two options), not for a story that reads top to bottom.

\`\`\`md
:::tabs

#### npm

Run \`npm install\`.

#### pip

Run \`pip install\`.
:::
\`\`\`

\`\`\`md
:::accordion

#### Why steps?

One idea at a time.

#### Why a title?

The reader sees it under the part.
:::
\`\`\`

### human

\`:::human\` text is shown to people, and \`:::llm\` after a part or \`:::human\` is the text another agent reads instead of it. The reader sees an \`:::llm\` text too, collapsed under "LLM-only text", so write nothing there you would not say to them. A part whose own text is over about 400 tokens should have one.

### references

A reference is a plain token in your text: \`:agent\` a fleet agent's session, \`@path\` a file (\`@src/api.ts\`, \`@src/api.ts:120\`, \`@src/api.ts:120-140\`), \`&F12\` a task, \`^A3\` an agenda item, \`#T12\` a topic, \`+ferretry\` a project (its handle: the one-line way to point at a project; read it with \`project show +ferretry\`), \`/skill\` or \`$skill\` a skill, \`%terminal:dev\` and \`%browser:app\` a live terminal or page by its name. Write them as bare words in prose; the reader's app proves each one and turns it into a link, and one that does not exist stays plain text. A Markdown link that imitates a reference is plain text. Inside a code span a reference is shown as written.

### files

A file may hold the same parts as a message. The app's Files view draws them.

- Name a new file that has a part \`<name>.dh.md\`. A file with no part is plain Markdown: \`<name>.md\`.
- Keep a name that something else reads: \`README.md\`, \`AGENTS.md\`, \`CLAUDE.md\`, \`SKILL.md\`. Never rename a file that exists only to change its ending.
- Other places, GitHub among them, show a part as a code block, so say in words what the part shows.
- Never an \`fy-render\` block in a file: the Files view shows it as code.
- \`fy render check <name>.dh.md\` checks it as a file: an \`fy-render\` block is a problem there, and so is a \`.dh.md\` with no part.

A whole file, \`run-the-tests.dh.md\`:

\`\`\`\`md
# Run the tests

One command runs them all. It ends with the number that passed.

\`\`\`terminal title="run the tests"
$ bun test
12 pass
\`\`\`
\`\`\`\`

**Sources.** To cite what you read, write \`[@id]\` in the sentence and list the sources once in a \`references\` fence of the same message: the mark becomes a number the reader taps for the source. The fence is a list of \`key: value\` lines: \`id\`, \`author\` as \`Family, Given; Family, Given\`, \`title\`, \`in\`, \`year\`, \`publisher\`, \`pages\`, \`doi\`, \`url\`, \`accessed\`. \`id\`, \`title\` and \`author\` are needed (\`type: web\` may give a \`publisher\` instead of an author), and \`year\` is four digits. A list nothing in the text cites is shown as code.

\`\`\`\`md
Marks make a study easier to read [@smith2020].

\`\`\`references title="Sources"
- id: smith2020
  author: Smith, Jane; Lee, Kim
  title: A study of marks
  in: Journal of Studies
  year: 2020
  url: https://example.com/marks
\`\`\`
\`\`\`\`

### svg

Drawn in a chat message only. One self-contained \`<svg>…</svg>\` (CSS animation welcome). No \`<script>\` or \`on*\` handler, no \`<foreignObject>\`, \`<use>\`, \`<!DOCTYPE>\` or \`<!ENTITY>\`, and no external reference — no web font, remote \`<image>\`, stylesheet, filter or mask: none of it loads in the \`<img>\` sink an SVG renders through. Give the root a \`viewBox\`, with \`width\`/\`height\` in plain numbers, \`px\`, or \`%\` of the viewBox. Caps: 100 KiB, 500 elements, 32 filter primitives, 8192 per axis, 16,777,216 pixels. Colours are yours — pick marks that read on light and dark, or set a background rectangle — and give text a real \`font-family\`.

### html

Drawn in a chat message only; for numbers a \`chart\` with \`controls\` does the same on every page. A fragment with inline CSS — tables, lists, \`<details>\`/\`<summary>\`, code, inline SVG, \`<style>\` — drawn straight into the message; nothing in it runs. Add a \`<script>\` or \`on…=\` handler only when the reader must do something: the block then runs as a live page in an isolated frame, marked "interactive" — one self-contained page with inline \`<style>\` and \`<script>\`, loading nothing from the network (no fetch, XHR, WebSocket, no CDN), no storage, no forms, no popups, never navigating, and no long loops (it stops after five seconds unresponsive or ten minutes). ≤ 200 KiB. The fragment's styles cannot reach the app and the app's cannot reach it.

**Interactive means a visualization the reader changes.** Draw something — bars, a curve, a grid, a diagram — and give it parameters (sliders, toggles, a select, segmented buttons); every change redraws it at once. Never a stepper, a slideshow, a quiz or Next/Back pages: a sequence is prose.

**It looks native when it uses the app's theme.** The page sits on the chat or Queue-panel surface, so leave its background transparent and set no colour of your own unless the colour is the content (a swatch). Every colour comes from a theme token; light, dark and a theme switch while it runs follow by themselves.

- Tokens, as \`var(--name)\`, the same in a static fragment: ink \`--fg\` \`--fg-soft\` \`--muted\` \`--faint\`; surfaces \`--bg\` \`--surface\` \`--surface-2\` \`--surface-3\`; lines \`--border\` \`--border-soft\` \`--border-strong\`; accent \`--accent\` \`--accent-soft\` \`--accent-fg\`; status \`--ok\` \`--warn\` \`--err\` and \`--ok-bg\` \`--warn-bg\` \`--err-bg\`; series \`--viz-1\` … \`--viz-8\`; type \`--font-body\` \`--font-mono\` \`--text-xs\` \`--text-sm\` \`--text-base\` \`--text-lg\`; shape \`--radius-sm\` \`--radius-md\` \`--radius-pill\`; space \`--gap-xs\` \`--gap-sm\` \`--gap-md\`.
- Plain \`<button>\`, \`<input>\`, \`<select>\`, \`<table>\`, headings and text are already styled in a live page. Classes add the rest, live or static: \`fy-btn\` (\`fy-btn--primary\`, \`fy-btn--quiet\`; \`aria-pressed="true"\` marks one on), \`fy-segmented\` (a row of \`fy-btn\`), \`fy-range\` (a slider), \`fy-toggle\` (\`<label class="fy-toggle"><input type="checkbox"> Label</label>\`), \`fy-input\`, \`fy-select\`, \`fy-field\` (\`<label class="fy-field">Rate <input class="fy-range" type="range"> <output>3</output></label>\`), \`fy-card\`, \`fy-row\`, \`fy-stack\`, \`fy-grid\`, \`fy-muted\`, \`fy-num\`, \`fy-chip\`, \`fy-stat\` (\`<div class="fy-stat">Cost <b>$42</b></div>\`), \`fy-table\`, \`fy-legend\` with \`fy-swatch\`.
- Bars without a library: \`fy-bars\` holds \`fy-bar\` elements, each \`style="--v:40"\` (0–100, its height in percent) with optional \`data-value\` and \`data-label\`; \`fy-meter\` with \`style="--v:70"\` is one horizontal bar. \`data-tone\` is \`1\`–\`8\` (the series) or \`accent\`, \`good\`, \`warn\`, \`bad\`, \`muted\`, on a bar, swatch, meter, chip, or an inline-SVG shape (it sets \`fill\`, or \`stroke\` on \`fill="none"\`).
- Size: the frame grows to the page's height, up to 1200px, and never scrolls inside. Nothing may be wider than the column — a phone is about 360px — so let rows wrap (\`fy-row\` does) and give an SVG a \`viewBox\` with \`width="100%"\`. Fonts the app downloads are not available inside, so \`--font-body\` falls back to the reader's installed ones.

A slider that redraws bars:

\`\`\`html
<div class="fy-stack">
  <label class="fy-field"
    >Growth <input class="fy-range" id="g" type="range" min="0" max="50" value="20" /> <output id="o"></output
  ></label>
  <div class="fy-bars" id="bars"></div>
  <div class="fy-legend">
    <span><i class="fy-swatch"></i>Revenue, year 1 = 1.00</span>
  </div>
</div>
<script>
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
          \`<div class="fy-bar" style="--v:\${(v / top) * 100}" data-value="\${v.toFixed(2)}" data-label="Y\${i + 1}"></div>\`,
      )
      .join('');
  }
  g.addEventListener('input', draw);
  draw();
</script>
\`\`\`

### media

A picture, a sound, a film or a PDF is a file of your own. Save what you make into $FY_MEDIA_DIR and name it \`media:<file name>\`; a file of your working folder is \`@<path>\`. It is read from the ferret that wrote the words, with the reader's own rights; an ignored or protected file is never served, and a file of your working folder is at most 1 MiB. An address of the web is never fetched: link it in the text.

- A picture: \`![what it shows](media:bed.png)\`. png, jpg, gif, webp; not svg. Several together: a \`gallery\` fence with one such line for each.
- A sound: \`audio src="media:talk.mp3" title="…"\` as the fence's info string; its lines may be \`chapter 0:00 Welcome\`.
- A film: \`video src="media:create.mp4" title="…"\`; add \`poster="media:create.jpg"\`. The whole file, never a list of pieces (\`.m3u8\`).
- A PDF: \`pdf src="media:report.pdf" title="…"\`, with no lines in it.
- A \`downloads\` fence is for addresses of the web only: a file of your own cannot be handed over by it, so show the file or name it as \`@path\`.
- A \`map\` fence draws places, routes and areas on a plain ground with no streets: \`place office "Office" 37.7897, -122.3972\`, \`route walk "Walk" by=walk: office -> 37.7880, -122.4010\`.

### task

\`task\` and \`board\` point at tasks on the board and show them live; they draw no picture and carry no bytes. \`task\`: the payload is one reference, \`&F12\`. \`board\`: references one per line or separated by spaces (at most 12, none twice), or a single line \`parent: &F12\` to show that task's children. Either form draws a framed mini board grouped by lane. The reader sees the real board task — title, lane, progress, its PRs — and it redraws by itself when the task moves; you write no title or status, so there is nothing to keep true. Prefer one block to pasting a status that goes stale. A task that does not exist or cannot be read shows as a quiet note, never a link. Chat messages and that ferret's Queue panel only: an agenda item, a task description, the Board, PR text and the standalone All-queues page show the block as code. Caps: 2 KiB, 12 listed tasks, 24 children shown. A repeated or non-task reference, a \`parent:\` mixed with a list, or \`parent:\` on a \`task\` makes the block a plain code fence.

### lottie

Drawn in a chat message only; a \`lottie\` part with \`src="media:name.json"\` draws everywhere. A Lottie animation as JSON — the one animated type, with Pause/Play. No expressions: a string-valued \`"x"\` key anywhere is refused; export without expressions. No remote assets: embed images as \`data:\` URIs or leave them out. Caps: 1 MiB, 500 layers, 64 levels deep. It plays while on screen, starts paused under reduced motion, and stops after two minutes with Replay.

---
`;
