/**
 * The WHOLE GRID of the folding pages (Time, Calls, Pack, Context, Insights) in a real browser, over invented data: closed at first,
 * then every section open, then the menu, at a phone and at a desk width, in light and dark and in the Paint style with Watercolour
 * colours: 30 cells. Each cell checks that nothing runs sideways and that a heading is a tap target of at least 44 px; the 390 light
 * Time and Context cells also check Cool and the Context citation. Set `FY_FOLDS_SHOTS_DIR` to keep the pictures (every cell, closed,
 * open and with the menu).
 *
 * MOVED HERE from tests/integration/app/folds.visual.test.ts (docs/standards/testing, "Moving a matrix"): the gate keeps ONE page load
 * at 390 light with all five pages under each other, which proves each distinct behaviour once; this file keeps every assertion for
 * every cell, nightly. The rig is tests/integration/support/folds-rig.ts, the scene folds-scene.tsx.
 */
import { describe, it } from 'bun:test';
import { foldsCell, foldsScene, LOOKS, PAGES, WIDTHS } from '../integration/support/folds-rig.ts';

const scene = foldsScene();

for (const width of WIDTHS)
  for (const look of LOOKS)
    describe(`folding pages, ${String(width)} px, ${look.name}`, () => {
      for (const name of PAGES)
        it(`${name}: closed, then open, and it fits`, () => foldsCell(scene, { name, width, look }));
    });
