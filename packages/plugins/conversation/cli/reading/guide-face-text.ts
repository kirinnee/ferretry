/**
 * What `fy render guide face`, `face-types` and `face-examples` print, GENERATED — never edited here. The doc, the types and
 * the starters own the text; these constants only ship it in the compiled binary, because a release has no repository beside
 * it. Edit the source, then run
 * `bun packages/plugins/conversation/tests/support/guide-text/generate-face.ts`; `tests/unit/cli/guide-face-drift.test.ts`
 * fails the commit that lets them disagree.
 *
 * Carries no fence of the `fy-render` kind: this file is source, where scripts/validate/no-fy-render-in-docs.sh refuses one.
 */
export const FACE_GUIDE_TEXT = `# Faces: the whole front of the app, written by a ferret

A **face** is one text file. When the person presses **Use this look**, it becomes the whole front of the app there. You write one function: ferrets in, HTML out. Check: \`fy render check garden.html\`. It only reads the file; green is no promise.

**There can be 200 ferrets.** Draw 30 at most one by one, those that need the person first, the rest as a heap with a true number. A drawing of more than 2,000 elements (\`::before\` and \`::after\` counted) is refused.

## A face that works

\`\`\`
<!-- fy face 1 -->
<title>Garden</title>
<style>
  main { display: flex; flex-wrap: wrap; gap: 12px; padding: 16px; color: var(--fg); background: var(--bg) }
  button { font: inherit; min-height: 44px; padding: 8px 14px; border-radius: 12px; color: var(--fg); background: var(--surface) }
  .needs-you { outline: 3px solid var(--accent) }
</style>
<script type="fy/face">
const MAX = 30
face(({ ferrets, needsYou }) => {
  const first = [...ferrets].sort((a, b) => Number(b.state === 'needs-you') - Number(a.state === 'needs-you')).slice(0, MAX)
  return \`<main>
  <h1>\${needsYou} need you</h1>
  \${first.map(f => \`<button class="\${f.state}" data-open="\${f.id}">\${f.name}: \${f.state}, \${f.minutes} min</button>\`).join('')}
  <p>\${Math.max(0, ferrets.length - MAX)} more in a heap</p>
</main>\`
})
</script>
\`\`\`

The first line, one \`<title>\`, any \`<style>\`, exactly one \`<script type="fy/face">\`.

## The words

| Word                               | Does                                                                              |
| ---------------------------------- | --------------------------------------------------------------------------------- |
| \`face(world => html)\`              | called again when anything changes; returns HTML text                             |
| \`state(name, start)\`               | \`const [n, setN] = state('n', 0)\`; setting it draws again; works anywhere         |
| \`tap(name, fn)\`                    | \`data-tap="pick:3"\` calls \`tap('pick', ({ value }) => ...)\`; once, outside \`face\` |
| \`key(fn)\`                          | arrows, Space, Enter; never a letter                                              |
| \`every(seconds, fn)\`               | a clock, 0.1 s or more; call it once, outside \`face\`                              |
| \`glide(name, target, seconds)\`     | a short, soft move to a target                                                    |
| \`steady(text)\`                     | 0 to 1, always the same for the same text                                         |
| \`open(id)\`, \`close()\`, \`go(place)\` | our real chat; \`go\` takes \`home\`, \`agenda\`, \`board\`                               |

For movement that never stops use a CSS animation (transform); \`glide\` is for a short move from one place to another; draw by a timer only when something really changes.

All types: \`fy render guide face-types\`.

## What the face gets

\`world.ferrets\`: \`id\` (made up), \`name\` ("Wren" or "Ferret 3"), \`state\` (\`starting working needs-you waits idle stopped\`), \`minutes\` in that state, \`harness\`, \`helperOf\`, \`asks\`. Also \`needsYou\`, \`open\`, \`width\`, \`height\`, \`phone\`, \`dark\`, \`still\` (less motion).

**Not given:** titles, status lines, chat words, projects, folders, real ids. Write your own headline from name, state and minutes.

## Not there, and what to do instead

- No \`document\`, \`window\`, \`fetch\`, \`import\`, React, \`addEventListener\`: return HTML from \`face(...)\`; press with \`data-tap\`, \`data-open\`, \`data-go\`.
- No picture from an address, link, sound or text field.
- A press: \`data-open="3"\`, \`data-go="agenda"\` and \`data-tap="name"\` work on a \`button\`, and on an SVG \`g\`, shape or \`text\` (with \`role="button"\` \`tabindex="0"\`).
- Draw with \`div\`, \`span\`, \`button\`, \`table\`, SVG (no \`canvas\`). A chat goes in: \`<fy-part name="chat" ferret="3"></fy-part>\`. The chat brings its own name and message box: give it the whole height; write the name nowhere else.
- A gradient is a \`<linearGradient>\` or \`<radialGradient>\` in \`<defs>\`; a gradient, clip or mask is named in the attribute, \`fill="url(#sky)"\`, never in \`style\` or CSS. A stop takes a colour in its style: \`<stop style="stop-color:var(--bg)"/>\`.
- Say what a tap does: "Tap a ferret to open its chat."
- A heavy drawing is refused: flat colours and borders; \`rgba()\` colours, not \`opacity\`; no blur, \`drop-shadow\`, \`box-shadow\`, \`clip-path\`, masks, blend modes, 3D, \`will-change\`, \`zoom\`, \`@container\`.
- CSS, short: write a name (\`--card: #fff\`) once, in \`:root\`, as a plain value, or write the value itself; \`@keyframes\` and \`transition\` move only \`transform\`, \`opacity\` and colours; \`:hover\`, \`:focus\` change only colours, \`opacity\`, \`cursor\` and \`transform\` (\`scale\` up to 1.5, \`translate\` up to 40px, never \`::before\`); no \`!important\`, no rules inside rules, no \`:has()\`; a list has no points or numbers; \`content\` is 32 characters or fewer. No \`role="alert"\`, \`dialog\` or \`aria-live\`; \`fill="url(#g)"\` goes on a shape, not on a \`g\`.
- No \`+\`, \`~\` selectors; no \`currentColor\` in a \`background\` (write the colour); at most 8 of \`opacity\`/\`filter\`/\`clip-path\`/\`mask\` in one another, and 8 layout boxes (grid, flex, table, scroll, \`%\` height); 32 elements deep; 64 attributes a tag; \`<svg width/height>\` a number, px or % only; \`repeat(auto-fill)\` only in \`grid-template-columns\`, 80px columns or more.

## Phone, laptop, dark and light

\`phone\` and \`width\`: stack on a phone, spread on a laptop. Press targets 44 px or more; no sideways scroll. Our buttons stand at the top right: keep the first 60 px free of words and buttons.

No flashing: at most 3 a second. If \`still\`, do not move.

Colours \`var(--fg)\`: fg, fg-soft, muted, faint, bg, surface, surface-2, border, accent, accent-soft, ok, warn, err. They follow \`world.dark\`.

## Starters

Copy one: \`fy render guide face-examples\` has \`single\` (one chat), \`today\` (list, chat, places), \`garden\` (walking ferrets).
`;

export const FACE_TYPES_TEXT = `type FaceState = 'starting' | 'working' | 'needs-you' | 'waits' | 'idle' | 'stopped';

interface FaceFerret {
  /** 1, 2, 3 ... made up for this face, never the real id. */
  readonly id: number;
  /** "Wren", or "Ferret 3" when somebody typed the name. */
  readonly name: string;
  readonly state: FaceState;
  /** Whole minutes in this state. */
  readonly minutes: number;
  readonly harness: string; // a short lowercase word such as "claude" or "codex"; more may come
  /** The \`id\` of its lead, when it is a helper. */
  readonly helperOf?: number;
  /** Open asks, only how many. */
  readonly asks: number;
}

interface FaceWorld {
  readonly ferrets: readonly FaceFerret[];
  /** Everything that waits for the person, also what no ferret owns. */
  readonly needsYou: number;
  /** The \`id\` of the ferret whose real chat is open. */
  readonly open?: number;
  readonly width: number;
  readonly height: number;
  readonly phone: boolean;
  readonly dark: boolean;
  /** "Reduce motion". */
  readonly still: boolean;
}

type FaceKey = 'up' | 'down' | 'left' | 'right' | 'space' | 'enter';

type FacePlace = 'home' | 'agenda' | 'board';

/** Say how the face looks. Called again whenever the world changes or a \`state\` is set; return the HTML as text. */
declare function face(draw: (world: FaceWorld) => string): void;

/**
 * A value the face remembers: \`const [score, setScore] = state('score', 0)\`. Setting it draws again. The name is the
 * value's own and the same name is the same value wherever it is called, in or out of \`face(...)\`; the start is used the first time. Plain data only (numbers, words, true/false, lists, objects of those).
 */
declare function state<T>(name: string, start: T): readonly [T, (next: T | ((current: T) => T)) => void];

/**
 * What to do when a \`data-tap\` is pressed. \`data-tap="pick:3"\` calls \`tap('pick', fn)\` with \`value\` "3" (what follows the first
 * colon; empty when there is none); \`x\`, \`y\` are where in the face, in pixels. Call it once, outside \`face(...)\`: a name has
 * one handler, a second call replaces it.
 */
declare function tap(
  name: string,
  fn: (at: { readonly x: number; readonly y: number; readonly value: string }) => void,
): void;

/** What to do when an arrow key, Space or Enter is pressed while the face has the focus. Never a letter or a number. */
declare function key(fn: (key: FaceKey) => void): void;

/** Run \`fn\` every \`seconds\` (0.1 or more). Stops with the face. Call it once, outside \`face(...)\`. */
declare function every(seconds: number, fn: () => void): void;

/**
 * A number that moves softly to \`target\` over \`seconds\`; ask again each draw. Jumps at once when \`world.still\` ("reduce
 * motion"). \`name\` keeps one glide apart from another.
 */
declare function glide(name: string, target: number, seconds: number): number;

/** A number from 0 up to (not including) 1, always the same for the same text. Makes a ferret's spot or colour stay put. */
declare function steady(text: string): number;

/** Open our real chat of ferret \`id\` (a number of \`world.ferrets\`). */
declare function open(id: number): void;
/** Close it. */
declare function close(): void;
/** Go to one of our own pages; the corner button then says how to come back. */
declare function go(place: FacePlace): void;
`;

export const FACE_EXAMPLES_TEXT = `## single.html

<!-- fy face 1 -->
<title>Single chat</title>
<style>
  main {
    display: flex;
    flex-direction: column;
    height: 100%;
    box-sizing: border-box;
    padding-top: 60px;
    background: var(--bg);
    color: var(--fg);
  }
  .bar {
    padding: 8px 16px;
    font-weight: 600;
    color: var(--warn);
    background: var(--surface);
    border-bottom: 1px solid var(--border);
  }
  .bar button {
    margin-right: 12px;
  }
  fy-part {
    flex: 1;
    min-height: 0;
  }
  h1 {
    margin: 0;
    padding: 16px 16px 8px;
    font-size: 18px;
  }
  .list {
    overflow: auto;
    padding: 0 16px 16px;
  }
  .row {
    display: block;
    width: 100%;
    min-height: 44px;
    margin-top: 8px;
    padding: 8px 14px;
    font: inherit;
    text-align: left;
    color: var(--fg);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
  }
  .row.needs-you {
    border-color: var(--warn);
  }
  p {
    padding: 24px;
    color: var(--fg-soft);
  }
</style>
<script type="fy/face">
  // One chat at a time, filling the window with its own name on top and its message box at the bottom. Which one: the one you
  // chose here, else the one that is open, else the one that needs you. With none of them you get the list, never an empty box.
  const ORDER = ['needs-you', 'working', 'starting', 'waits', 'idle', 'stopped'];
  const [, choose] = state('chosen', 0);
  tap('pick', ({ value }) => choose(Number(value)));
  tap('list', () => choose(0));
  const MAX = 30; // at most this many rows when none is open

  face(({ ferrets, needsYou, open }) => {
    const [chosen] = state('chosen', 0);
    if (ferrets.length === 0) return \`<main><p>No ferrets yet. Start one and it shows up here.</p></main>\`;
    const next = ferrets.find(f => f.id === chosen) ?? ferrets.find(f => f.id === open) ?? ferrets.find(f => f.state === 'needs-you');
    if (next) {
      const others = needsYou - (next.state === 'needs-you' ? 1 : 0);
      const more = others > 0 ? \`\${others} more \${others === 1 ? 'needs' : 'need'} you\` : '';
      return \`<main><div class="bar"><button data-tap="list">All ferrets</button>\${more}</div><fy-part name="chat" ferret="\${next.id}"></fy-part></main>\`;
    }
    const rows = [...ferrets]
      .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.id - b.id)
      .slice(0, MAX)
      .map(f => \`<button class="row \${f.state}" data-tap="pick:\${f.id}">\${f.name}: \${f.state}, \${f.minutes} min</button>\`)
      .join('');
    return \`<main><h1>Pick a ferret to talk to</h1><div class="list">\${rows}</div></main>\`;
  });
</script>

## today.html

<!-- fy face 1 -->
<title>Today</title>
<style>
  main {
    display: grid;
    height: 100%;
    gap: 0;
    background: var(--bg);
    color: var(--fg);
    grid-template-columns: 30% 1fr;
    grid-template-rows: auto 1fr auto;
    grid-template-areas: 'top top' 'list chat' 'foot foot';
  }
  main.phone {
    grid-template-columns: 1fr;
    grid-template-rows: auto auto 1fr auto;
    grid-template-areas: 'top' 'list' 'chat' 'foot';
  }
  header {
    grid-area: top;
    padding: 60px 16px 12px;
    border-bottom: 1px solid var(--border);
  }
  h1 {
    margin: 0;
    font-size: 1.1em;
  }
  nav {
    grid-area: list;
    overflow: auto;
    border-right: 1px solid var(--border);
  }
  main.phone nav {
    max-height: 30%;
    border-right: 0;
    border-bottom: 1px solid var(--border);
  }
  .more {
    margin: 0;
    padding: 8px 12px;
    color: var(--fg-soft);
    font-size: 13px;
  }
  .row {
    display: flex;
    width: 100%;
    gap: 8px;
    align-items: center;
    min-height: 44px;
    padding: 8px 16px;
    font: inherit;
    text-align: left;
    color: var(--fg);
    background: transparent;
    border: 0;
  }
  .row.on {
    background: var(--surface-2);
  }
  .row small {
    margin-left: auto;
    color: var(--fg-soft);
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--faint);
  }
  .working .dot {
    background: var(--ok);
  }
  .needs-you .dot {
    background: var(--warn);
  }
  .stopped .dot {
    background: var(--err);
  }
  section {
    grid-area: chat;
    display: flex;
    min-height: 240px;
  }
  fy-part {
    flex: 1;
  }
  footer {
    grid-area: foot;
    display: flex;
    gap: 8px;
    padding: 8px 16px;
    border-top: 1px solid var(--border);
  }
  footer button {
    min-height: 44px;
    min-width: 44px;
    padding: 8px 16px;
    font: inherit;
    color: var(--fg);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
  }
</style>
<script type="fy/face">
  const SAYS = { starting: 'starting', working: 'working', 'needs-you': 'needs you', waits: 'waits', idle: 'idle', stopped: 'stopped' };
  // Never more than this many rows: those that need the person first, the rest after them, and the true number of the others.
  const ROWS = 30;
  const ORDER = ['needs-you', 'working', 'starting', 'waits', 'idle', 'stopped'];
  const PLACES = [['home', 'Home'], ['agenda', 'Agenda'], ['board', 'Board']];

  // Pressing a row picks that ferret. \`data-tap="pick:3"\` arrives here with value "3".
  const [, choose] = state('chosen', 0);
  tap('pick', ({ value }) => choose(Number(value)));

  face(({ ferrets, needsYou, phone }) => {
    const [chosen] = state('chosen', 0);
    const pick = ferrets.find(f => f.id === chosen) ?? ferrets.find(f => f.state === 'needs-you') ?? ferrets[0];
    const sorted = [...ferrets].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.id - b.id);
    const more = Math.max(0, sorted.length - ROWS);
    const rows = sorted
      .slice(0, ROWS)
      .map(f => \`<button class="row \${f.state}\${pick && f.id === pick.id ? ' on' : ''}" data-tap="pick:\${f.id}">
        <span class="dot"></span><span>\${f.name}</span><small>\${SAYS[f.state]} \${f.minutes} min</small></button>\`)
      .join('') + (more > 0 ? \`<p class="more">\${more} more, quiet</p>\` : '');
    const places = PLACES.map(([place, words]) => \`<button data-go="\${place}">\${words}</button>\`).join('');
    const chat = pick ? \`<fy-part name="chat" ferret="\${pick.id}"></fy-part>\` : '<p>No ferrets yet.</p>';
    return \`<main class="\${phone ? 'phone' : 'wide'}">
      <header><h1>\${needsYou === 0 ? 'Nobody needs you' : \`\${needsYou} need you\`}</h1></header>
      <nav>\${rows}</nav>
      <section>\${chat}</section>
      <footer>\${places}</footer>
    </main>\`;
  });
</script>

## garden.html

<!-- fy face 1 -->
<title>Ferret garden</title>
<style>
  .garden {
    height: 100%;
    background: var(--bg);
    color: var(--fg);
  }
  .garden svg {
    display: block;
    width: 100%;
  }
  .sky0 { stop-color: #8fd3ff; }
  .sky1 { stop-color: #e4f5ff; }
  .grass0 { stop-color: #8fd36a; }
  .grass1 { stop-color: #62ad4b; }
  .dark .sky0 { stop-color: #0d1530; }
  .dark .sky1 { stop-color: #33437a; }
  .dark .grass0 { stop-color: #2a5a3c; }
  .dark .grass1 { stop-color: #1d3d2a; }
  .tuft { fill: none; stroke: rgba(76, 154, 60, 0.6); stroke-width: 2px; stroke-linecap: round; }
  .dark .tuft { stroke: rgba(63, 138, 85, 0.55); }
  .hill { fill: #7fc97a; }
  .hill2 { fill: #96d68a; }
  .dark .hill { fill: #234a38; }
  .dark .hill2 { fill: #2b5a44; }
  .fence { fill: #f6f1e6; }
  .dark .fence { fill: #56667a; }
  .trunk { fill: #7a5636; }
  .leaf { fill: #4f9d4e; }
  .leaf2 { fill: #66b45f; }
  .dark .trunk { fill: #4a3626; }
  .dark .leaf { fill: #24523a; }
  .dark .leaf2 { fill: #2d6347; }
  .mound { fill: #9b6b43; }
  .hole { fill: #2a1d16; }
  .dark .mound { fill: #5a3f2b; }
  .sun { fill: #ffd84d; }
  .glow { fill: rgba(255, 242, 168, 0.45); }
  .dark .sun { fill: #f3f1d6; }
  .dark .glow { fill: rgba(207, 214, 255, 0.2); }
  .cloud { fill: rgba(255, 255, 255, 0.85); }
  .dark .cloud { fill: rgba(255, 255, 255, 0.1); }
  .shadow { fill: rgba(0, 0, 0, 0.22); }
  .pill { fill: var(--surface); stroke: var(--border); }
  .pill-text { fill: var(--fg); font-size: 13px; font-weight: 700; }
  .legend { fill: var(--fg-soft); font-size: 10.5px; }
  .quiet { fill: var(--fg); font-size: 16px; font-weight: 600; text-anchor: middle; }
  .heap { fill: var(--fg); font-size: 12px; font-weight: 700; }
  .heapbox { cursor: pointer; }
  .listing { min-height: 100%; padding: 12px 16px 24px; background: var(--bg); color: var(--fg); }
  .listing h1 { margin: 12px 0 8px; font-size: 16px; }
  .listing .back, .listing .row { display: block; width: 100%; min-height: 44px; margin-top: 8px; padding: 8px 14px; font: inherit; text-align: left; color: var(--fg); background: var(--surface); border: 1px solid var(--border); border-radius: 12px; }
  .listing .back { font-weight: 700; }
  .listing .row.needs-you { border-color: var(--warn); }
  .listing .rest { margin: 12px 0 0; color: var(--fg-soft); }
  .ferret { cursor: pointer; }
  .hit { fill: transparent; stroke: transparent; stroke-width: 3px; }
  .ferret:focus-visible .hit { stroke: var(--accent); }
  .label-box { fill: var(--surface); stroke: var(--border); }
  .label { fill: var(--fg); font-size: 11px; font-weight: 700; text-anchor: start; }
  .zzz { fill: var(--fg-soft); font-size: 11px; font-weight: 700; text-anchor: middle; }
  .ldot { fill: var(--muted); }
  .working .ldot { fill: var(--ok); }
  .needs-you .ldot { fill: var(--warn); }
  .stopped .ldot { fill: var(--faint); }
  .bubble { fill: var(--surface); stroke: var(--warn); stroke-width: 2px; }
  .bubble-text { fill: var(--fg); font-size: 12px; font-weight: 700; text-anchor: middle; }
  .badge { fill: var(--warn); }
  .badge-text { fill: var(--bg); font-size: 13px; font-weight: 800; text-anchor: middle; }
  .bob, .breathe, .arm, .zzz, .pulse, .hop, .spray, .leg1, .leg2, .scratch, .scratch2 {
    transform-box: fill-box;
  }
  .bob { animation: bob 0.35s ease-in-out infinite alternate; }
  .breathe { transform-origin: 50% 100%; animation: breathe 2.8s ease-in-out infinite alternate; }
  .arm { transform-origin: 0% 100%; animation: wave 0.45s ease-in-out infinite alternate; }
  .zzz { animation: float 2.6s ease-in-out infinite; }
  .pulse { transform-origin: 50% 50%; animation: pulse 0.7s ease-in-out infinite alternate; }
  .hop { animation: hop 0.8s ease-in-out infinite alternate; }
  .spray { animation: spray 0.7s ease-out infinite; }
  .leg1 { transform-origin: 50% 0%; animation: stride 0.26s ease-in-out infinite alternate; }
  .leg2 { transform-origin: 50% 0%; animation: stride 0.26s ease-in-out infinite alternate-reverse; }
  .scratch { transform-origin: 0% 0%; animation: scratch 0.2s ease-in-out infinite alternate; }
  .scratch2 { transform-origin: 0% 0%; animation: scratch 0.2s ease-in-out infinite alternate-reverse; }
  /* A runner goes to and fro along its lane by CSS alone (no drawing by timer): a fixed share of the picture's width, linear, a turn at each end. */
  .run { transform-box: view-box; animation: run 10s linear infinite alternate; }
  .turn { transform-box: fill-box; transform-origin: 50% 50%; animation: turn 20s linear infinite; }
  .still * { animation: none; }
  @keyframes run {
    from { transform: translateX(0); }
    to { transform: translateX(72%); }
  }
  @keyframes turn {
    0% { transform: scaleX(1); }
    49.9% { transform: scaleX(1); }
    50% { transform: scaleX(-1); }
    100% { transform: scaleX(-1); }
  }
  @keyframes bob {
    from { transform: translateY(0); }
    to { transform: translateY(-3px); }
  }
  @keyframes breathe {
    from { transform: scaleY(1); }
    to { transform: scaleY(1.07); }
  }
  @keyframes wave {
    from { transform: rotate(-16deg); }
    to { transform: rotate(16deg); }
  }
  @keyframes float {
    from { transform: translateY(0); }
    to { transform: translateY(-8px); }
  }
  @keyframes pulse {
    from { transform: scale(1); }
    to { transform: scale(1.2); }
  }
  @keyframes hop {
    from { transform: translateY(0); }
    to { transform: translateY(-5px); }
  }
  @keyframes stride {
    from { transform: rotate(-32deg); }
    to { transform: rotate(32deg); }
  }
  @keyframes scratch {
    from { transform: rotate(-8deg); }
    to { transform: rotate(40deg); }
  }
  @keyframes spray {
    from { transform: translate(0, 0); }
    to { transform: translate(-10px, -8px); }
  }
</style>
<script type="fy/face">
  // A lawn seen from the side. Every ferret is a small SVG drawing with a posture for its state. THE RULE: each drawn ferret has a place of
  // its own that no other ferret's body, name or bubble can enter. A working one runs alone in a lane across the whole lawn (sideways, a turn
  // at each end, never standing still, dust behind it); the others stand in cells of a row, one ferret to a cell: an idle one sleeps curled,
  // a waiting one sits up, one that needs the person stands, hops and waves and says so in a bubble. Far rows are small, near rows big.
  // Names and bubbles are drawn above every body. A runner moves by CSS alone (transform only, no drawing by timer); on less motion nobody moves.
  const FUR = [['#c9a27a', '#f1e2c8'], ['#8a6a50', '#d8c3a5'], ['#d8cfc0', '#fff7ea'], ['#7a5a45', '#dcc4a4'], ['#b98b5e', '#ecd2ac'], ['#a8785a', '#e8c9a8']];
  const MASK = '#3a2d2b';
  const STOPPED = ['#7d7d85', '#b9b9c1'];
  // At most 14 ferrets are drawn one by one (8 on a phone) and at most this many small ones in the heap: 200 ferrets stay far below 2,000 elements.
  const HEAP_DRAWN = 12;
  const LIST_ROWS = 200;
  const ORDER = ['needs-you', 'working', 'starting', 'waits', 'idle', 'stopped'];
  const LEGEND = ['running = working · curled up = asleep', 'waving = needs you · sitting up = waiting', 'grey = stopped', 'dot by a name: green = working, orange = needs you', 'Tap a ferret to open its chat.'];
  // A tap on the heap opens the list of every ferret that is not drawn one by one; each row opens its chat.
  const [, setListing] = state('listing', false);
  tap('heap', () => setListing(true));
  tap('back', () => setListing(false));

  const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
  const frac = n => n - Math.floor(n);
  // A number from 0 to 1 that is the same for the same seed, and spreads evenly.
  const scatter = seed => Math.abs((Math.sin(seed * 127.1 + 311.7) * 43758.5453) % 1);
  // A name is text, never markup.
  const esc = text => String(text).replace(/[&<>"]/gu, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  // What a row or a label says about one ferret, in words a person would say.
  const says = f => (f.minutes === 0 ? \`\${f.name}, \${f.state === 'working' || f.state === 'starting' ? 'just started' : \`\${f.state} just now\`}\` : \`\${f.name}: \${f.state}, \${f.minutes} min\`);

  // The head: a mask over the eyes, a pale snout, two small round ears.
  const head = (x, y, fur, cream, closed) => \`
    <circle cx="\${x - 6}" cy="\${y - 8}" r="3.2" fill="\${fur}"/>
    <circle cx="\${x + 1}" cy="\${y - 9}" r="3.2" fill="\${fur}"/>
    <circle cx="\${x}" cy="\${y}" r="9.5" fill="\${fur}"/>
    <ellipse cx="\${x + 4}" cy="\${y + 4}" rx="6" ry="4.5" fill="\${cream}"/>
    <ellipse cx="\${x + 2}" cy="\${y - 1}" rx="7.5" ry="3.8" fill="\${MASK}"/>
    \${closed ? \`<path d="M\${x + 1} \${y - 1} q2.5 2.5 5 0" fill="none" stroke="#f4ead8" stroke-width="1.6" stroke-linecap="round"/>\` : \`<circle cx="\${x + 4}" cy="\${y - 1.5}" r="1.5" fill="#fff8e8"/>\`}
    <circle cx="\${x + 9}" cy="\${y + 3}" r="1.7" fill="\${MASK}"/>\`;

  // Long body, short legs that swing, thick tail: a ferret running, seen from the side.
  const runner = (fur, cream) => \`
    <ellipse class="shadow" cx="0" cy="2" rx="28" ry="5"/>
    <g class="bob body">
      <path d="M-24 -15 C-42 -18 -48 -30 -41 -39" fill="none" stroke="\${fur}" stroke-width="6" stroke-linecap="round"/>
      <path class="leg1" d="M-16 -10 v11" stroke="\${MASK}" stroke-width="5" stroke-linecap="round"/>
      <path class="leg2" d="M-6 -10 v11" stroke="\${MASK}" stroke-width="5" stroke-linecap="round"/>
      <path class="leg2" d="M12 -10 v11" stroke="\${MASK}" stroke-width="5" stroke-linecap="round"/>
      <path class="leg1" d="M21 -10 v11" stroke="\${MASK}" stroke-width="5" stroke-linecap="round"/>
      <ellipse cx="-2" cy="-16" rx="27" ry="10" fill="\${fur}"/>
      <ellipse cx="0" cy="-12" rx="20" ry="4.5" fill="\${cream}"/>
      \${head(26, -20, fur, cream, false)}
    </g>\`;

  const sleeper = (fur, cream, z) => \`
    <ellipse class="shadow" cx="0" cy="2" rx="26" ry="5"/>
    <g class="body">
      <path d="M-20 -8 C-36 -6 -36 -22 -22 -22" fill="none" stroke="\${fur}" stroke-width="6" stroke-linecap="round"/>
      <g class="breathe">
        <ellipse cx="-2" cy="-11" rx="23" ry="11" fill="\${fur}"/>
        <ellipse cx="2" cy="-6" rx="15" ry="4" fill="\${cream}"/>
      </g>
      \${head(16, -10, fur, cream, true)}
    </g>
    \${z === false ? '' : '<text class="zzz" x="26" y="-26">z</text>'}\`;

  // Up on its hind legs: a long slim body leaning forward, a thick tail on the ground, short arms, the head low.
  const upright = (fur, cream) => \`
    <ellipse class="shadow" cx="0" cy="2" rx="22" ry="4.5"/>
    <path d="M-8 -5 C-22 0 -32 -2 -40 -9" fill="none" stroke="\${fur}" stroke-width="7" stroke-linecap="round"/>
    <ellipse cx="-4" cy="-3" rx="9" ry="3.6" fill="\${fur}"/>
    <ellipse cx="9" cy="-3" rx="9" ry="3.6" fill="\${fur}"/>
    <ellipse cx="2" cy="-27" rx="9.5" ry="25" transform="rotate(10 2 -27)" fill="\${fur}"/>
    <ellipse cx="5" cy="-24" rx="5" ry="17" transform="rotate(10 5 -24)" fill="\${cream}"/>\`;
  const sitter = (fur, cream, hopping) => \`
    <g class="\${hopping ? 'hop body' : 'body'}">
      \${upright(fur, cream)}
      <path d="M9 -36 l3 11 M-2 -38 l-3 11" stroke="\${fur}" stroke-width="4.5" stroke-linecap="round"/>
      \${head(10, -56, fur, cream, false)}
    </g>\`;
  // Hops and waves with one arm held out to the side, a small paw at its end (never up beside the head).
  const waver = (fur, cream) => \`
    <g class="hop body">
      \${upright(fur, cream)}
      <path d="M-2 -38 l-3 11" stroke="\${fur}" stroke-width="4.5" stroke-linecap="round"/>
      <g class="arm">
        <path d="M12 -36 Q32 -38 36 -54" fill="none" stroke="\${fur}" stroke-width="5" stroke-linecap="round"/>
        <circle cx="36" cy="-55" r="4" fill="\${cream}"/>
      </g>
      \${head(10, -56, fur, cream, false)}
    </g>\`;

  const POSE = {
    working: runner,
    idle: sleeper,
    stopped: (fur, cream) => sleeper(fur, cream, false),
    waits: (fur, cream) => sitter(fur, cream, false),
    starting: (fur, cream) => sitter(fur, cream, true),
    'needs-you': waver,
  };

  face(({ ferrets, needsYou, width, height, dark, still, phone }) => {
    const w = Math.max(width, 300);
    const h = Math.max(height, 300);
    const narrow = phone || w < 600;
    const short = name => (name.length > 10 ? \`\${name.slice(0, 9)}…\` : name);
    const byId = (a, b) => a.id - b.id;
    const needing = ferrets.filter(f => f.state === 'needs-you').sort(byId);
    const working = ferrets.filter(f => f.state === 'working').sort(byId);
    const quiet = ferrets.filter(f => f.state !== 'needs-you' && f.state !== 'working').sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.id - b.id);
    // Who is drawn on the lawn: the lanes of the runners are kept (2 on a phone, 3 on a laptop), the other places go first to the ones that
    // need the person, then to the waiting ones, then to the sleeping and stopped ones when places are left. A working one is never drawn sitting.
    const cap = narrow ? 8 : 14;
    const runners = working.slice(0, narrow ? 2 : 3);
    const places = Math.max(0, cap - runners.length);
    const named = needing.slice(0, places);
    const waiting = quiet.filter(f => f.state === 'waits' || f.state === 'starting');
    const sleeping = quiet.filter(f => f.state === 'idle' || f.state === 'stopped');
    const waitSit = waiting.slice(0, Math.max(0, places - named.length));
    const sleepSit = sleeping.slice(0, Math.max(0, places - named.length - waitSit.length));
    const sitters = [...sleepSit, ...waitSit];
    const heap = [...needing.slice(named.length), ...working.slice(runners.length), ...waiting.slice(waitSit.length), ...sleeping.slice(sleepSit.length)];
    const drawnHeap = heap.slice(0, HEAP_DRAWN);
    const hidden = heap;
    // The words of the bar: who else needs the person (some names, then "and N more"), then the quiet ones that did not fit.
    const needRest = needing.length - named.length;
    const restNames = needing.slice(named.length, named.length + (narrow ? 2 : 3)).map(f => short(f.name));
    const needLine = needRest > 0 ? \`\${restNames.join(', ')}\${needRest > restNames.length ? \` and \${needRest - restNames.length} more\` : ''} need you\` : '';
    const inHeap = (...states) => heap.filter(f => states.includes(f.state)).length;
    const countLine = [
      [inHeap('working'), 'working'],
      [inHeap('waits', 'starting'), 'waiting'],
      [inHeap('idle'), 'asleep'],
      [inHeap('stopped'), 'stopped'],
    ]
      .filter(([n]) => n > 0)
      .map(([n, word]) => \`\${n} \${word}\`)
      .join(' · ');
    const heapWords = [needLine, countLine].filter(Boolean).join(' · ');
    const barLines = [needLine, countLine, 'tap to see them'].filter(Boolean);
    const pillH = 12 + 17 * barLines.length;

    // THE RULE: every drawn ferret has a place of its own that no other ferret's body, name or bubble can enter.
    // A runner is alone in a lane (a band across the whole lawn); the others stand in cells of a row, one ferret to a cell.
    const cellMin = narrow ? 112 : 150;
    const cols = Math.max(1, Math.floor((w - 16) / cellMin));
    const sitList = [...sitters, ...named];
    const sitRows = [];
    if (sitList.length > 0) {
      const rowsN = Math.ceil(sitList.length / cols);
      const base = Math.floor(sitList.length / rowsN);
      const extra = sitList.length - base * rowsN;
      let at = 0;
      for (let r = 0; r < rowsN; r += 1) {
        const n = base + (r >= rowsN - extra ? 1 : 0);
        sitRows.push(sitList.slice(at, at + n));
        at += n;
      }
    }
    const rows = [];
    for (let i = 0; i < Math.max(sitRows.length, runners.length); i += 1) {
      if (i < sitRows.length) rows.push({ lane: false, group: sitRows[i] });
      if (i < runners.length) rows.push({ lane: true, group: [runners[i]] });
    }
    const sFar = narrow ? 0.62 : 0.8;
    const sNear = narrow ? 0.85 : 1.15;
    const sizeOf = r => (rows.length <= 1 ? sNear : sFar + ((sNear - sFar) * r) / (rows.length - 1));
    const kOf = s => Math.min(1, s * 1.05);
    // How far a body reaches above its feet, by pose; a bubble adds its own height on top.
    const bodyUp = (pose, s) => (pose === 'needs-you' ? 100 * s : pose === 'working' ? 50 * s : pose === 'idle' || pose === 'stopped' ? 46 * s : 88 * s);
    const upOf = (f, s) => bodyUp(f.state, s) + (f.state === 'needs-you' ? 30 * kOf(s) + 6 : 4);
    const downOf = s => 36 + 4 * s;
    const GAP = 10;

    const TOP = 60; // our three buttons stand at the top right: nothing is written above this
    const SKY = Math.round(clamp(h * 0.27, 120, 170));
    const legendBottom = TOP + 36 + 14 + LEGEND.length * 15;
    const LT = ferrets.length === 0 ? SKY + 76 : legendBottom + 14;
    let cursor = LT;
    const geo = rows.map((row, r) => {
      const s = sizeOf(r);
      const y = cursor + Math.max(...row.group.map(f => upOf(f, s)));
      cursor = y + downOf(s) + GAP;
      return { s, y };
    });
    const lawnEnd = cursor;
    const heapCols = Math.max(3, Math.floor((w - 24) / 58));
    const heapTop = lawnEnd + 6;
    const moreWords = heap.length > drawnHeap.length ? \`and \${heap.length - drawnHeap.length} more\` : '';
    const heapZone = heap.length === 0 ? 0 : pillH + 16 + Math.ceil(drawnHeap.length / heapCols) * 62 + 16 + (moreWords ? 24 : 0);
    const H = Math.round(Math.max(h, lawnEnd + heapZone + 24, SKY + 200));

    const START = 0.14; // a runner starts at 14 % of the width and goes to 86 % (the share the css run moves it: 72 %)
    const placed = [];
    rows.forEach((row, r) => {
      const { s, y } = geo[r];
      if (row.lane) {
        // Sideways along its lane at a pace of its own (50 to 95 px a second, a little less on a phone); css moves it, a turn at each end.
        const f = row.group[0];
        const pace = (narrow ? 0.8 : 1) * (50 + 45 * scatter(f.id * 3.1));
        const secs = (0.72 * w) / pace;
        placed.push({ f, x: START * w, y, s, way: 1, pose: 'working', run: { secs: secs.toFixed(1), phase: (scatter(f.id * 5.7) * 2 * secs).toFixed(1) } });
      } else {
        const m = 8;
        const cell = (w - 2 * m) / row.group.length;
        row.group.forEach((f, i) => {
          const spare = Math.max(0, Math.min(14, (cell - 124) / 2 - 6));
          const x = m + (i + 0.5) * cell + (f.state === 'needs-you' ? -10 * s : 0) + (steady(\`\${f.name}j\`) - 0.5) * 2 * spare;
          placed.push({ f, x, y, s, way: f.id % 2 === 0 ? 1 : -1, pose: f.state });
        });
      }
    });
    // The ones in the heap, small, close together at the bottom, under the bar. They have no name, no bubble.
    drawnHeap.forEach((f, at) => {
      const col = at % heapCols;
      const x = 34 + col * ((w - 68) / Math.max(1, heapCols - 1)) + (steady(\`\${f.name}px\`) - 0.5) * 8;
      const y = heapTop + 2 + pillH + 62 + Math.floor(at / heapCols) * 62;
      placed.push({ f, x, y, s: 0.5, way: col % 2 === 0 ? 1 : -1, pose: f.state, small: true });
    });

    const label = (f, s) => {
      const name = short(f.name);
      const box = Math.round(name.length * 6.6 + 34);
      return \`<g transform="translate(0 \${Math.round(10 + 4 * s)})"><rect class="label-box" x="\${-box / 2}" y="0" width="\${box}" height="20" rx="10"/>
        <circle class="ldot" cx="\${-box / 2 + 12}" cy="10" r="4"/>
        <text class="label" x="\${-box / 2 + 22}" y="14">\${esc(name)}</text></g>\`;
    };
    // The body of one ferret: its drawing flips to face the way it goes. A running one leaves three puffs of dust behind it.
    const body = one => {
      const { f, x, y, s, way, pose } = one;
      const [fur, cream] = f.state === 'stopped' ? STOPPED : FUR[f.id % FUR.length];
      const delay = (steady(\`\${f.name}d\`) * 1.4).toFixed(2);
      const puffs =
        pose === 'working' && !one.small
          ? [0, 1, 2].map(i => \`<circle cx="\${Math.round(-way * (46 + i * 24) * s)}" cy="\${Math.round(-(6 + i * 6) * s)}" r="\${((11 - i * 2.5) * s).toFixed(1)}" fill="rgba(140,104,66,\${(0.8 - i * 0.2).toFixed(2)})"/>\`).join('')
          : '';
      return \`<g class="ferret \${f.state}" data-open="\${f.id}" role="button" tabindex="0" aria-label="\${esc(says(f))}" transform="translate(\${Math.round(x)} \${Math.round(y)})">
        <rect class="hit" x="\${Math.round(-52 * s)}" y="\${Math.round(-bodyUp(pose, s))}" width="\${Math.round(104 * s)}" height="\${Math.round(bodyUp(pose, s) + 8)}" rx="12"/>
        \${puffs}
        <g transform="scale(\${(way * s).toFixed(2)} \${s.toFixed(2)})" style="animation-delay: -\${delay}s">\${POSE[pose](fur, cream)}</g>
      </g>\`;
    };
    // The name and the bubble of one ferret, drawn in a layer above every body.
    const tag = one => {
      const { f, x, y, s } = one;
      const k = kOf(s).toFixed(2);
      const sign =
        f.state === 'needs-you'
          ? \`<g transform="translate(0 \${Math.round(-100 * s)}) scale(\${k})">
               <rect class="bubble" x="-44" y="-30" width="88" height="26" rx="13"/>
               <path class="bubble" d="M-6 -4 l6 9 l6 -9"/>
               <text class="bubble-text" x="0" y="-12">I need you!</text>
               <g transform="translate(58 -17)"><g class="pulse"><circle class="badge" r="10"/><text class="badge-text" y="5">!</text></g></g>
             </g>\`
          : '';
      return \`<g class="tag \${f.state}" data-open="\${f.id}" aria-hidden="true" transform="translate(\${Math.round(x)} \${Math.round(y)})">\${sign}\${label(f, s)}</g>\`;
    };
    placed.sort((a, b) => a.y - b.y);
    const go = (one, inner, turns) =>
      one.run === undefined
        ? inner
        : \`<g class="run" style="animation-duration: \${one.run.secs}s; animation-delay: -\${one.run.phase}s">\${turns ? \`<g class="turn" style="animation-duration: \${(one.run.secs * 2).toFixed(1)}s; animation-delay: -\${one.run.phase}s"><rect class="hit" x="\${Math.round(one.x - 110 * one.s)}" y="-1" width="\${Math.round(220 * one.s)}" height="1"/>\${inner}</g>\` : inner}</g>\`;
    const bodies = placed.map(one => go(one, body(one), true)).join('');
    const tags = placed.filter(one => one.small !== true).map(one => go(one, tag(one), false)).join('');
    const stripBottom = heapTop + 2 + pillH + 62 + Math.floor((drawnHeap.length - 1) / heapCols) * 62;
    const pillSvg =
      heap.length === 0
        ? ''
        : \`<g class="heapbox" data-tap="heap" role="button" tabindex="0" aria-label="\${heapWords}. Tap to see them"><rect class="pill" x="8" y="\${Math.round(heapTop + 2)}" width="\${w - 16}" height="\${pillH}" rx="16"/>\${barLines.map((line, at) => \`<text class="heap" x="20" y="\${Math.round(heapTop + 20 + at * 17)}">\${line}</text>\`).join('')}</g>\${moreWords ? \`<text class="heap" x="20" y="\${Math.round(stripBottom + 28)}">\${moreWords}</text>\` : ''}\`;

    // Tufts of grass, one path: a few dozen small arcs that stay where they are.
    let tufts = '';
    for (let at = 0; at < Math.min(60, Math.round((w * (H - SKY)) / 9000)); at += 1) {
      const tx = Math.round(scatter(at * 2 + 1) * (w - 20)) + 10;
      const ty = SKY + 40 + Math.round(scatter(at * 2 + 2) * (H - SKY - 60));
      tufts += \`M\${tx} \${ty} q-3 -8 -6 -10 M\${tx} \${ty} q0 -9 1 -13 M\${tx} \${ty} q3 -8 6 -10 \`;
    }
    const posts = [];
    for (let px = 6; px < w; px += 22) posts.push(\`M\${px} \${SKY - 6} v34 h9 v-34 z\`);
    const count = needsYou === 0 ? 'All quiet' : \`\${needsYou} \${needsYou === 1 ? 'needs' : 'need'} you\`;
    const countBox = Math.round(count.length * 7.4 + (needsYou === 0 ? 24 : 36));
    const legendBox = Math.round(Math.max(...LEGEND.map(line => line.length)) * 6.1 + 24);
    // The corner of the screen right-hand top belongs to the app's own button: nothing of ours under it.
    const sunX = w < 600 ? Math.round(w * 0.7) : w - 200;

    const [listing] = state('listing', false);
    if (listing && hidden.length > 0) {
      const shown = [...hidden].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.id - b.id).slice(0, LIST_ROWS);
      const rows = shown.map(f => \`<button class="row \${f.state}" data-open="\${f.id}">\${esc(says(f))}</button>\`).join('');
      const left = hidden.length - shown.length;
      return \`<main class="listing \${dark ? 'dark' : ''}">
        <button class="back" data-tap="back">Back to the garden</button>
        <h1>\${hidden.length} not in the garden view: \${heapWords}</h1>
        <div class="rows">\${rows}</div>
        \${left > 0 ? \`<p class="rest">and \${left} more (the quietest)</p>\` : ''}
      </main>\`;
    }
    return \`<main class="garden \${dark ? 'dark' : ''} \${still ? 'still' : ''}">
      <svg viewBox="0 0 \${w} \${H}" style="height: \${H}px" role="group" aria-label="A garden of ferrets">
        <defs>
          <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop class="sky0" offset="0"/><stop class="sky1" offset="1"/></linearGradient>
          <linearGradient id="grass" x1="0" y1="0" x2="0" y2="1"><stop class="grass0" offset="0"/><stop class="grass1" offset="1"/></linearGradient>
        </defs>
        <rect x="0" y="0" width="\${w}" height="\${SKY + 10}" fill="url(#sky)"/>
        <circle class="glow" cx="\${sunX}" cy="40" r="30"/>
        <circle class="sun" cx="\${sunX}" cy="40" r="16"/>
        <g class="cloud"><ellipse cx="\${Math.round(w * 0.2)}" cy="104" rx="34" ry="11"/><ellipse cx="\${Math.round(w * 0.2) + 20}" cy="96" rx="24" ry="12"/></g>
        <g class="cloud"><ellipse cx="\${Math.round(w * 0.55)}" cy="88" rx="28" ry="9"/><ellipse cx="\${Math.round(w * 0.55) - 16}" cy="83" rx="18" ry="9"/></g>
        <path class="hill2" d="M0 \${SKY - 6} Q\${w * 0.25} \${SKY - 50} \${w * 0.5} \${SKY - 14} T\${w} \${SKY - 20} V\${SKY + 14} H0 z"/>
        <path class="hill" d="M0 \${SKY} Q\${w * 0.3} \${SKY - 28} \${w * 0.62} \${SKY - 4} T\${w} \${SKY - 2} V\${SKY + 14} H0 z"/>
        <path class="fence" d="\${posts.join(' ')}"/>
        <rect class="fence" x="0" y="\${SKY + 4}" width="\${w}" height="5"/>
        <rect class="fence" x="0" y="\${SKY + 17}" width="\${w}" height="5"/>
        <rect x="0" y="\${SKY + 28}" width="\${w}" height="\${H - SKY - 28}" fill="url(#grass)"/>
        <path class="tuft" d="\${tufts}"/>
        <rect class="trunk" x="\${Math.round(w * 0.88) - 6}" y="\${SKY - 40}" width="12" height="62"/>
        <circle class="leaf" cx="\${Math.round(w * 0.88)}" cy="\${SKY - 56}" r="30"/>
        <circle class="leaf2" cx="\${Math.round(w * 0.88) - 22}" cy="\${SKY - 40}" r="22"/>
        <circle class="leaf2" cx="\${Math.round(w * 0.88) + 22}" cy="\${SKY - 38}" r="22"/>
        <rect class="pill" x="10" y="\${TOP}" width="\${countBox}" height="28" rx="14"/>
        \${needsYou === 0 ? '' : \`<circle class="badge" cx="26" cy="\${TOP + 14}" r="6"/>\`}
        <text class="pill-text" x="\${needsYou === 0 ? 22 : 38}" y="\${TOP + 19}">\${count}</text>
        \${ferrets.length === 0 ? '' : \`<rect class="pill" x="10" y="\${TOP + 36}" width="\${legendBox}" height="\${14 + LEGEND.length * 15}" rx="12"/>\${LEGEND.map((line, at) => \`<text class="legend" x="20" y="\${TOP + 52 + at * 15}">\${line}</text>\`).join('')}\`}
        \${ferrets.length === 0 ? \`<text class="quiet" x="\${w / 2}" y="\${SKY + 110}">No ferrets yet. Start one and it moves in here.</text>\` : ''}
        \${hidden.length === 0 ? '' : \`<g class="heapbox" data-tap="heap" aria-hidden="true"><rect class="hit" x="0" y="\${Math.round(heapTop)}" width="\${w}" height="\${heapZone}"/></g>\`}
        \${bodies}
        \${tags}
        \${pillSvg}
      </svg>
    </main>\`;
  });
</script>
`;
