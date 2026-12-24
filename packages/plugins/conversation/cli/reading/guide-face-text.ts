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

A **face** is one text file. When the person presses **Use this look**, it becomes the whole front of the app on that device. You write one function: ferrets in, HTML out. Check the file with \`fy render check garden.html\`. It reads the file and never runs it, so a green check is not a promise that it works: keep it simple.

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
face(({ ferrets, needsYou }) => \`<main>
  <h1>\${needsYou} need you</h1>
  \${ferrets.map(f => \`<button class="\${f.state}" data-open="\${f.id}">\${f.name}: \${f.state}, \${f.minutes} min</button>\`).join('')}
</main>\`)
</script>
\`\`\`

The first line, one \`<title>\`, any \`<style>\`, exactly one \`<script type="fy/face">\`. Nothing else sits outside the script.

## The words

| Word                               | Does                                                                                                     |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| \`face(world => html)\`              | called again when anything changes; returns HTML text                                                    |
| \`state(name, start)\`               | \`const [n, setN] = state('n', 0)\`; setting it draws again; works anywhere                                |
| \`tap(name, fn)\`                    | \`data-tap="pick:3"\` calls \`tap('pick', ({ value }) => ...)\` with value "3"; call it once, outside \`face\` |
| \`key(fn)\`                          | arrows, Space, Enter; never a letter                                                                     |
| \`every(seconds, fn)\`               | a clock, 0.1 s or more; call it once, outside \`face\`                                                     |
| \`glide(name, target, seconds)\`     | a number that moves softly to its target                                                                 |
| \`steady(text)\`                     | 0 to 1, always the same for the same text                                                                |
| \`open(id)\`, \`close()\`, \`go(place)\` | our real chat; \`go\` takes \`home\`, \`agenda\`, \`board\`                                                      |

All types: \`fy render guide face-types\`.

## What the face gets

\`world.ferrets\`: \`id\` (1, 2, 3, made up), \`name\` ("Wren" or "Ferret 3"), \`state\` (\`starting working needs-you waits idle stopped\`), \`minutes\` in that state, \`harness\` (a short word), \`helperOf\` (a lead's id), \`asks\` (how many). Also \`needsYou\` (a count), \`open\`, \`width\`, \`height\`, \`phone\`, \`dark\`, \`still\` ("reduce motion": do not move).

**Not given:** titles, status lines, chat words, projects, folders, real ids. Write your own headline from name, state and minutes.

## Not there, and what to do instead

- No \`document\`, \`window\`, \`fetch\`, \`import\`, React, \`addEventListener\`: return HTML from \`face(...)\`; press with \`data-tap\`, \`data-open\`, \`data-go\`.
- No picture from an address, no link, no sound, no text field.
- A press: \`data-open="3"\`, \`data-go="agenda"\` and \`data-tap="name"\` work on a \`button\`, and on an SVG \`g\`, shape or \`text\` (give it \`role="button"\` and \`tabindex="0"\`).
- Draw with \`div\`, \`span\`, \`button\`, \`table\` and SVG shapes (no \`canvas\`). A real chat goes in a hole: \`<fy-part name="chat" ferret="3"></fy-part>\`.
- A gradient is a \`<linearGradient>\` or \`<radialGradient>\` in \`<defs>\`; a gradient, clip or mask is named in the attribute, \`fill="url(#sky)"\`, never in \`style\` or CSS. A stop may take a colour in its style: \`<stop style="stop-color:var(--bg)"/>\`.
- A drawing has a cost. Blur, \`drop-shadow\`, \`box-shadow\`, \`clip-path\` are slow to paint, and the drawer refuses a drawing that is too heavy: use flat colours and borders. CSS masks, blend modes, 3D, \`will-change\`, \`zoom\` and \`@container\` are gone (use \`@media\` or \`world.width\`).
- CSS, short: write a name (\`--card: #fff\`) once, in \`:root\`, as a plain value, or write the value itself; \`@keyframes\` and \`transition\` move only \`transform\`, \`opacity\` and colours (grow a bar with \`transform: scaleX(...)\`); \`:hover\`, \`:focus\` change only colours, shadows, outline, \`opacity\` and \`transform\` (a tooltip is \`opacity\` 0 to 1); \`animation\` and \`transition\` are written as their parts (\`animation-name\`, \`animation-duration\`, ...); no \`!important\`, no rules inside rules, no \`:has()\`; columns are \`grid\`, not \`columns\`; \`content\` is 32 characters or fewer. No \`role="alert"\`, \`dialog\` or \`aria-live\`; \`fill="url(#g)"\` goes on a shape, not on a \`g\`.
- \`fy render check\` says each of these with its line and what to write instead.

## Phone and laptop

\`world.phone\` and \`world.width\`: stack on a phone, spread on a laptop. Every press target is 44 px or more. Never scroll sideways: no fixed width over 360.

## Dark and light

Use our colours: \`var(--fg)\`, \`var(--fg-soft)\`, \`var(--muted)\`, \`var(--faint)\`, \`var(--bg)\`, \`var(--surface)\`, \`var(--surface-2)\`, \`var(--border)\`, \`var(--accent)\`, \`var(--accent-soft)\`, \`var(--ok)\`, \`var(--warn)\`, \`var(--err)\`. They follow \`world.dark\` by themselves.

## A bigger face

Copy one and change it: \`fy render guide face-examples\` has \`single\` (one chat), \`today\` (list left, chat right, places below) and \`garden\` (ferrets that walk).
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
    background: var(--bg);
    color: var(--fg);
  }
  header {
    display: flex;
    gap: 12px;
    align-items: baseline;
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
  }
  header strong {
    font-size: 1.2em;
  }
  header span {
    color: var(--fg-soft);
  }
  .urgent {
    color: var(--warn);
  }
  fy-part {
    flex: 1;
    min-height: 360px;
  }
  p {
    padding: 24px;
    color: var(--fg-soft);
  }
</style>
<script type="fy/face">
  // One chat, nothing else. The ferret that needs you comes first; if none does, the first one.
  face(({ ferrets, needsYou }) => {
    const next = ferrets.find(f => f.state === 'needs-you') ?? ferrets[0];
    if (!next) return \`<main><p>No ferrets yet.</p></main>\`;
    const others = needsYou > 1 ? \`<span class="urgent">\${needsYou - 1} more need you</span>\` : '';
    return \`<main>
      <header><strong>\${next.name}</strong>\${others}</header>
      <fy-part name="chat" ferret="\${next.id}"></fy-part>
    </main>\`;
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
    padding: 12px 16px;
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
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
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
  const PLACES = [['home', 'Home'], ['agenda', 'Agenda'], ['board', 'Board']];

  // Pressing a row picks that ferret. \`data-tap="pick:3"\` arrives here with value "3".
  const [, choose] = state('chosen', 0);
  tap('pick', ({ value }) => choose(Number(value)));

  face(({ ferrets, needsYou, phone }) => {
    const [chosen] = state('chosen', 0);
    const pick = ferrets.find(f => f.id === chosen) ?? ferrets.find(f => f.state === 'needs-you') ?? ferrets[0];
    const rows = ferrets
      .map(f => \`<li><button class="row \${f.state}\${pick && f.id === pick.id ? ' on' : ''}" data-tap="pick:\${f.id}">
        <span class="dot"></span><span>\${f.name}</span><small>\${SAYS[f.state]} \${f.minutes} min</small></button></li>\`)
      .join('');
    const places = PLACES.map(([place, words]) => \`<button data-go="\${place}">\${words}</button>\`).join('');
    const chat = pick ? \`<fy-part name="chat" ferret="\${pick.id}"></fy-part>\` : '<p>No ferrets yet.</p>';
    return \`<main class="\${phone ? 'phone' : 'wide'}">
      <header><h1>\${needsYou === 0 ? 'Nobody needs you' : \`\${needsYou} need you\`}</h1></header>
      <nav><ul>\${rows}</ul></nav>
      <section>\${chat}</section>
      <footer>\${places}</footer>
    </main>\`;
  });
</script>

## garden.html

<!-- fy face 1 -->
<title>Garden</title>
<style>
  main {
    height: 100%;
    background: var(--bg);
    color: var(--fg);
  }
  svg {
    display: block;
    width: 100%;
    height: 100%;
  }
  .grass {
    fill: var(--surface);
  }
  .ferret {
    cursor: pointer;
  }
  .ferret circle {
    fill: var(--fg-soft);
  }
  .ferret.working circle {
    fill: var(--ok);
  }
  .ferret.needs-you circle {
    fill: var(--warn);
  }
  .ferret.stopped circle {
    fill: var(--faint);
  }
  .ferret text {
    fill: var(--fg);
    font-size: 14px;
    text-anchor: middle;
  }
  .ferret:focus-visible {
    outline: 3px solid var(--accent);
  }
  .count {
    fill: var(--fg);
    font-size: 18px;
  }
</style>
<script type="fy/face">
  // A garden: ferrets walk to a new spot every few seconds; the ones that need you wait at the gate (bottom middle).
  const [, setStep] = state('step', 0);
  every(3, () => setStep(n => n + 1));

  face(({ ferrets, needsYou, width, height }) => {
    const [step] = state('step', 0);
    const w = Math.max(width, 280);
    const h = Math.max(height, 280);
    let waiting = 0;
    const bodies = ferrets
      .map(f => {
        const gate = f.state === 'needs-you';
        const at = gate ? waiting++ : 0;
        const x = glide(\`x\${f.id}\`, gate ? w / 2 + (at - 1) * 56 : 40 + steady(\`\${f.name}\${step}x\`) * (w - 80), 2.5);
        const y = glide(\`y\${f.id}\`, gate ? h - 50 : 70 + steady(\`\${f.name}\${step}y\`) * (h - 170), 2.5);
        return \`<g class="ferret \${f.state}" data-open="\${f.id}" transform="translate(\${Math.round(x)} \${Math.round(y)})"
          role="button" tabindex="0" aria-label="\${f.name}, \${f.state}">
          <circle r="24"/><text y="42">\${f.name}</text></g>\`;
      })
      .join('');
    return \`<main><svg viewBox="0 0 \${w} \${h}" role="img" aria-label="A garden of ferrets">
      <rect class="grass" x="0" y="0" width="\${w}" height="\${h}"/>
      <text class="count" x="16" y="30">\${needsYou} need you</text>
      \${bodies}
    </svg></main>\`;
  });
</script>
`;
