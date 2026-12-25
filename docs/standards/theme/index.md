---
id: theme
title: Theme and Round-Safe Geometry
---

# Theme and Round-Safe Geometry

The app draws in one of several **styles** (how things are drawn: type, radii, strokes, shadows, spacing) and one of the
**palettes** (which colours), in light or dark. A style may round its controls into pills and its panels past 20px
(Gen Z, Neumorphism, Glass, Lucid, Briefing). **Every surface is written for the highest rounding, not only for the
default.** The owner has said this twice (r11-3 Themes gate line 3, then 2026-11-25: "for high rounded, we need to take
that into consideration when writing — now its just looks buggy"), so it is a rule of the theme and a gate, not a
per-component fix.

The token layer is [`packages/app/src/styles/`](../../../packages/app/src/styles/themes.css): `tokens/base-style.css` holds
every style-owned token's default, `theme/packs/style/<id>/style.css` one style's values (a style is a pack: its `style.ts` names it, its `style.css` draws it), `tokens/floors.css` the touch-target floors.

## The look a person starts with

Paint with Watercolour is the look of a device that never picked one (owner, 2026-12-22: "make paint the default
theme"). It is data, not code: the style pack flagged `default: true` is `theme/packs/style/paint/style.ts` and the palette
pack is `theme/packs/palette/watercolour/palette.ts`; `DEFAULT_STYLE` and `DEFAULT_PALETTE` (`theme/catalog.ts`) read them,
and the generator checks there is exactly one of each. `public/pre-paint.js` says the same two ids so the first frame is the
default look; `tests/unit/pre-paint.test.ts` fails if the two ever differ.

- **Who chose.** A device with no `fy:app:theme` record, or a record with no style and no palette, never chose and
  starts on Paint. A record that names a style or a palette is a choice and is never repainted, Studio included. Only a press on a
  style, a palette or "keep my colours" writes the look; changing the mode or the text size alone writes those two keys and
  leaves the look unwritten (`ThemePreferenceStore`).
- **Studio is named, not inherited.** Anything that wants the plain look says `studio` by name (a palette no style brings,
  `lookOfPalette`'s fallback; a test about something other than the default look). The accessibility look, High contrast, comes
  with the Accessible style and is untouched.
- **The bare stylesheet is Studio's, by its own flag.** What a page with no `data-palette` draws in dark mode is one more
  fact, so it has its own flag: the palette pack marked `baseline: true` (Studio) supplies the unqualified dark block, and the
  generator checks there is exactly one. Moving the default look moves none of the bare tokens.
- **No flash.** The first frame is Paint already: `pre-paint.js` sets the attributes before the stylesheet paints, the
  manifest's launch colour is Watercolour's night sky, and the page preloads the heading font so no heading jumps when it arrives.

## The rule

Two halves, both in `tokens/base-style.css` under "ROUND-SAFE GEOMETRY", so every panel, banner, toast, dialog, input and
tile inherits them:

1. **The radius is capped by the box.** "Fully round" is `--radius-round` (= `--radius-cap`, 22px: half of the 44px touch
   target). A single-line control, 28 to 44px tall, is still a full pill, because the browser clamps a radius to half the
   box's height. A tall or multi-line box, such as a banner, a tile or a panel, gets an ordinary 22px corner and is **never a
   stadium**. A style says `var(--radius-round)` and **never** `999px`; `--radius-pill` is the same value.
2. **Inline padding grows with the radius.** A style states the padding it wants (`--pad-control-x-want`,
   `--pad-panel-want`); what a control or a panel gets (`--pad-control-x`, `--pad-panel`) is never less than half its own
   corner radius, so text never meets the curve.

## Writing a surface

| You are drawing       | Use                                                      | Never                                         |
| --------------------- | -------------------------------------------------------- | --------------------------------------------- |
| A panel, banner, tile | `rounded-panel` and `p-panel` / `px-panel`               | `rounded-control` on a multi-line box         |
| A button, field, chip | `rounded-control` and `px-control-x` (or `kt-btn`)       | A literal `px-1` on a box that paints a curve |
| A fully round thing   | `var(--radius-round)` in CSS, `rounded-pill` in Tailwind | `999px`, `9999px` in a style or a component   |
| A dot or an avatar    | `rounded-full` on a square box                           | `rounded-full` on a box that can grow tall    |

A centred figure is centred with `margin-inline: auto`, not by hoping the column is as wide as the figure.

## Loaders sit in the part they load

The one loading system is `packages/app/src/ui/loading.tsx` (its header is the full rule). Owner, 2026-12-22: "when loading
context etc, can you center the loader so it makes sense that each component is properly loading?"

| Wait                                                                    | Draw                                                                                                           | Never                                                                             |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| The FIRST read of a panel, section, tab or dialog (nothing to show yet) | `<Loading kind="panel" label="Reading context…" />`: in the middle of that part, both ways, with its few words | An empty box, or a bar at the top of the window for a part that has nothing on it |
| A REFRESH behind content that stands there                              | `kind="bar"`: the one top bar; nothing moves                                                                   | A loader over content that is already shown                                       |
| A whole page or settings tab                                            | `kind="page"`                                                                                                  | One per panel inside it                                                           |
| A page whose own code has not come after 10 s                           | The shell adds one sentence and **Try again** under the page loader (`shell/long-wait.tsx`)                    | A loader that runs for ever and offers nothing                                    |

A panel loader needs no fixed height (it holds a small minimum that leaves with it), keeps the 300 ms gate and reduced motion,
and keeps only its words when its own page already shows a page loader above it in the same column (one wait, one wheel). A read that fails, or answers "nothing", ends its loader and shows its
sentence or its empty page: a wheel that never stops is worse than an empty panel.

## Full-screen dialogs

The shared `Dialog` exported by `@ferretry/app/ui` accepts `variant="fullscreen"` (the default remains `centred`).
It paints the whole visible viewport in the current panel tokens, in light or dark, with square screen edges and
safe-area padding inside the panel. The header and footer stay outside its one scrolling body; the overlay follows
the software keyboard's visible box. Entry motion runs only when reduced motion is not requested.

Use `dismissible={false}` when a Request must be answered or explicitly dismissed. That blocks Escape, scrim taps,
the header close button, and dismissal by in-app Back. The caller supplies answer/dismiss actions in the body or
footer and closes through `open`. Full-screen dialogs use the platform `CloseWatcher` API where supported, with one
same-address history entry as a best-effort fallback on other engines. Neither path re-arms after Back.

This does not prevent real browser navigation: CloseWatcher cancellation has user-activation limits, and Chromium
may skip history entries made before interaction. An unanswered Request can leave the screen when the browser
departs. The Requests host (`core/asks`, [PR 3671](https://github.com/kirinnee/ferretry/pull/3671)) re-lists waiting
Requests on return; the Dialog primitive owns no persistence. See the [platform close-request rules](https://html.spec.whatwg.org/multipage/interaction.html#close-requests-and-close-watchers).

All Dialogs lock document scrolling, trap focus, and restore the opener on close or unmount. Only the top dialog
host is interactive; lower dialog hosts and the page are inert, including when several portals mount together.
Closing the top restores the lower one, and the page stays locked until the last dialog closes.

This is the primitive only: the vault input/Requests migration is a separate change.

## Outer room: each style says how far it paints beyond a box

A hard shadow (3px to 12px in Neo, Anti-Posh, Gen Z, Pixel), a soft one, a glow and a focus ring all paint **outside** their box,
and any ancestor that cuts (`overflow` other than visible, `contain: paint`, `clip-path`) shaves them off. Owner, 22 Dec 2026:
"each theme needs to describe its own space" (the "+ New ferret" button, its shadow and corner cut off by the list around it).

1. **A style declares its room**, per side, beside its shadows in `style.css`: `--room-control-{top,right,bottom,left}` for a button,
   chip or row, `--room-panel-*` for a tile or bubble. `tokens/base-style.css` defaults every one to `0px`. A soft shadow counts by
   offset + spread + **half** its blur; a hard shadow and an outline count in full. A style that lifts a hovered box up and left (Gen Z buttons -2px, its tiles -3px) adds that to its top and left, and a press (`--press-translate`) counts to the right and bottom.
2. **A test holds the declaration** (`tests/unit/theme-outer-room.test.ts`): for every style, light and dark, it reads the style's own
   `--shadow-*`, `--bubble-shadow`, `--card-shadow`, `--ghost-shadow`, `--nav-sel-shadow`, `--md-code-shadow` and focus tokens and fails
   by name and side when a declared room is smaller. A new style that forgets fails. A shadow is never shrunk to pass.
3. **A box that cuts gives the room back inside itself** with ONE class, `fy-outer-room` ([`styles/outer-room.css`](../../../packages/app/src/styles/outer-room.css)):
   padding by the room, taken back by a negative margin, so content stays at the same x and y and a style with room 0 changes nothing. A
   box with its own padding says so (`--room-pad`, `--room-pad-x` ...) and only the missing part is added; a box with its own edge,
   background or border sets `--room-bleed: 0` (or one side, `--room-bleed-top`), and its padding is raised instead. No page writes a pixel number.
   The class's inputs (`--room-pad*`, `--room-bleed*`, `--room-margin*`) are registered with `@property { inherits: false }`, so a box with the class
   inside another one gets its own room once, never the outer box's numbers again (Safari 16.4+, Firefox 128+; an older engine ignores the registration and the inner box shows the inherited padding, nothing is cut).
4. **A browser check** (`tests/support/browser/outer-room.ts`) measures it as drawn: for every painted control and panel, box + shadow +
   outline must lie inside every ancestor that cuts, unless it is simply scrolled out. `outer-room.visual.test.ts` runs it on the real
   ferret list (40 rows) over EVERY style folder, light and dark, at 390 and 1280, on one page that only switches `data-style` (at rest, under the pointer, with the keyboard ring), and holds that nothing moves in Studio (against numbers measured on the train tip). The unit test is the fast first look; the browser check is what the button really draws. Known cuts are pinned there by name (Neumorphism's hover edge).

What it does not judge: a shadow written straight into a rule instead of a token (the unit test reads tokens; only the browser check sees it, and only for the button), a tilt (a rotation grows a box by an amount that depends on the box), a `filter: drop-shadow`, a pseudo-element a
style draws itself, a sticky header (it sticks at the scroll box's edge, so give it `top: var(--room-ex-top)`), and every cutting box not yet
on the class (the settings pages, chip rows and sideways scrollers: found by running the check over each page).

## A page scrolls in `.fy-main`, or fills it

A page scrolls in `.fy-main`, or it fills it and scrolls inside; never a scroll box without a height. `.fy-main` is a plain block: a
child with `flex: 1` has nothing to fill, so a scroll box in it grows with its rows and never scrolls (the ferret list on a phone, 22 Dec 2026).
A page that wants the whole area puts `fy-page-fill` (`styles/shell.css`) on its root: a column as tall as `.fy-main`, with a `min-height` so a
very low window scrolls in `.fy-main` instead. Only inside `.fy-main` (the same screen in the drawer keeps its own slot). Today only the ferret list screen uses it.

## The gate

[`tests/support/browser/round-safe.ts`](../../../packages/app/tests/support/browser/round-safe.ts) is geometric, not a human
look. It reads every rounded, painted box on a page in a real browser and fails when the four corners of any content inside
it (a line of text, an icon, a nested button) fall outside the box's **inner rounded rectangle**: the border box inset by
its borders, with the used radii (scaled down together when two corners would overlap, as CSS does).

**Partly inside is a miss.** Content in the box's normal flow that is only part of the way inside (a button 4px past the
banner's left edge near its bottom corner, the owner's bug) fails, whichever edge or corner it crosses. Content that sits
outside the box altogether, or out of flow (`position: absolute` / `fixed`: a popover, a badge), or that a clipping or scrolling
box cuts (`overflow` other than `visible`, an ellipsis: a truncated title is judged where it is seen), is judged only where it
sits inside the box.

**Current limits (what it cannot judge):** a box that paints nothing (no fill, border or shadow), a phrase that wraps over
lines, a box under 28px a side (a dot, a badge, a check mark), a painted child or icon in a box that clips to its own curve, and
anything a browser skips (a closed `<details>`). It reads a page as drawn: a state nobody opens (a hover, a menu, a route with
no fake data) is not judged. The gate is judged itself: `tests/unit/round-safe.test.ts` holds its arithmetic.

No browser test runs it over whole pages any more: those were removed on 2026-12-21 with 99% of the browser tests. Check a
new surface by eye at 390 and 1440 in the roundest looks (Gen Z, Neumorphism). Fix the surface (or the token), never the rule.
