# Faces: the whole front of the app, written by a ferret

A **face** is one text file. When the person presses **Use this look**, it becomes the whole front of the app there. You write one function: ferrets in, HTML out. Check: `fy render check garden.html`. It only reads the file: green is no promise that it works.

**There can be 200 ferrets.** Draw 30 at most one by one, those that need the person first, the rest as a heap with its true number. A drawing of more than 2,000 elements (`::before` and `::after` counted) is refused.

## A face that works

```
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
  return `<main>
  <h1>${needsYou} need you</h1>
  ${first.map(f => `<button class="${f.state}" data-open="${f.id}">${f.name}: ${f.state}, ${f.minutes} min</button>`).join('')}
  <p>${Math.max(0, ferrets.length - MAX)} more in a heap</p>
</main>`
})
</script>
```

The first line, one `<title>`, any `<style>`, exactly one `<script type="fy/face">`.

## The words

| Word                               | Does                                                                                                     |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `face(world => html)`              | called again when anything changes; returns HTML text                                                    |
| `state(name, start)`               | `const [n, setN] = state('n', 0)`; setting it draws again; works anywhere                                |
| `tap(name, fn)`                    | `data-tap="pick:3"` calls `tap('pick', ({ value }) => ...)` with value "3"; call it once, outside `face` |
| `key(fn)`                          | arrows, Space, Enter; never a letter                                                                     |
| `every(seconds, fn)`               | a clock, 0.1 s or more; call it once, outside `face`                                                     |
| `glide(name, target, seconds)`     | a number that moves softly to its target                                                                 |
| `steady(text)`                     | 0 to 1, always the same for the same text                                                                |
| `open(id)`, `close()`, `go(place)` | our real chat; `go` takes `home`, `agenda`, `board`                                                      |

All types: `fy render guide face-types`.

## What the face gets

`world.ferrets`: `id` (made up), `name` ("Wren" or "Ferret 3"), `state` (`starting working needs-you waits idle stopped`), `minutes` in that state, `harness`, `helperOf`, `asks`. Also `needsYou`, `open`, `width`, `height`, `phone`, `dark`, `still` (less motion).

**Not given:** titles, status lines, chat words, projects, folders, real ids. Write your own headline from name, state and minutes.

## Not there, and what to do instead

- No `document`, `window`, `fetch`, `import`, React, `addEventListener`: return HTML from `face(...)`; press with `data-tap`, `data-open`, `data-go`.
- No picture from an address, no link, no sound, no text field.
- A press: `data-open="3"`, `data-go="agenda"` and `data-tap="name"` work on a `button`, and on an SVG `g`, shape or `text` (give it `role="button"` and `tabindex="0"`).
- Draw with `div`, `span`, `button`, `table` and SVG shapes (no `canvas`). A chat goes in: `<fy-part name="chat" ferret="3"></fy-part>`. The chat brings its own name and message box: give it the whole height, and write the name nowhere else.
- A gradient is a `<linearGradient>` or `<radialGradient>` in `<defs>`; a gradient, clip or mask is named in the attribute, `fill="url(#sky)"`, never in `style` or CSS. A stop may take a colour in its style: `<stop style="stop-color:var(--bg)"/>`.
- Say in one line what a tap does: "Tap a ferret to open its chat."
- A drawing has a cost, and the drawer refuses a heavy one: flat colours and borders; `rgba()` colours, not `opacity`; no blur, `drop-shadow`, `box-shadow`, `clip-path`, masks, blend modes, 3D, `will-change`, `zoom`, `@container`.
- CSS, short: write a name (`--card: #fff`) once, in `:root`, as a plain value, or write the value itself; `@keyframes` and `transition` move only `transform`, `opacity` and colours; `:hover`, `:focus` change only colours, `opacity`, `cursor` and `transform` (`scale` up to 1.5, `translate` up to 40px, never `::before`); no `!important`, no rules inside rules, no `:has()`; a list has no points or numbers; `content` is 32 characters or fewer. No `role="alert"`, `dialog` or `aria-live`; `fill="url(#g)"` goes on a shape, not on a `g`.
- No `+` or `~` in selectors; no `currentColor` in a `background` (write the colour); at most 8 of `opacity`/`filter`/`clip-path`/`mask` in one another, and 8 layout boxes (grid, flex, table, scroll, `%` height); 32 elements deep; 64 attributes a tag; `<svg width/height>` a number, px or % only; `repeat(auto-fill)` only in `grid-template-columns`, 80px columns or more.

## Phone and laptop

`world.phone` and `world.width`: stack on a phone, spread on a laptop. Press targets 44 px or more. No sideways scroll.

## Dark and light

Use our colours as `var(--fg)`: fg, fg-soft, muted, faint, bg, surface, surface-2, border, accent, accent-soft, ok, warn, err. They follow `world.dark`.

## A bigger face

Copy one and change it: `fy render guide face-examples` has `single` (one chat), `today` (list, chat, places) and `garden` (ferrets that walk).
