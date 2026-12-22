# Ferretry brand

The mark is the **ferret's head**: a blue-violet ferret with a cream face, a dark mask, amber eyes and pink cheeks, painted by the owner and redrawn here as shapes. The same head is the mascot in the app (`Ferret`, `packages/app/src/ui/ferret/`) and the logo (`BrandMark`).

| File                                          | Use                                                                                                                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mark-64.svg` · `mark-32.svg` · `mark-16.svg` | The head, redrawn for 64, 32 and 16 px. Pick by the room it gets.                                                                                                   |
| `mark-mono.svg`                               | One colour (paints with `currentColor`): a silhouette, face cut out.                                                                                                |
| `badge.svg`                                   | Notification badge. White on nothing: Android uses the alpha only.                                                                                                  |
| `maskable.svg`                                | Phone home-screen icon (a square the phone crops; head in the safe zone).                                                                                           |
| `app-icon.svg`                                | The app icon as a rounded tile.                                                                                                                                     |
| `wordmark.svg` · `wordmark-dark.svg`          | The head and the name; letters drawn as strokes, no font file.                                                                                                      |
| `png/`                                        | Renders: `mark-512`, `mark-16-at-12x` (the real 16 px drawing, magnified), `app-icon-512`, `maskable-512`, `badge-on-dark-96`, `wordmark-960`, `wordmark-dark-960`. |

<img src="mark-64.svg" width="128"> <img src="mark-32.svg" width="64"> <img src="mark-16.svg" width="32"> <img src="app-icon.svg" width="128">

![wordmark](png/wordmark-960.png)

## Where each file is used

`packages/app/public/icons/` holds the files the app ships: `favicon.svg` (the 32 px head), `favicon-16.png`, `favicon-32.png`, `apple-touch-icon.png` (full bleed), `icon-any-192/512.png` (app icon), `icon-192/512.png` (maskable), `badge-96.png` (badge). The manifest and the notification code name them by these paths.

## Changing it

Never edit these files by hand. Change the drawing in `packages/app/src/ui/ferret/marks.tsx` (or `scripts/brand-files.tsx` for an icon's background), then run `bun scripts/local/gen-brand.ts`. It rewrites every svg and renders every png with Chrome. A test (`packages/app/tests/unit/brand-files.test.tsx`) fails when a committed svg differs from what the generator writes; the pngs are committed and not tested.
