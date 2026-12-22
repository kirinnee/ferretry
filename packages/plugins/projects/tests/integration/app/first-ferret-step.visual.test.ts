/**
 * THE FIRST FERRET STEP (O7), the BLOCKING part of its matrix.
 *
 * The rig is `../support/first-ferret-step-rig.ts`; `projects/tests/realworld/first-ferret-step.visual.test.ts` runs the FULL matrix with the same assertions
 * (every style x its default palette x light + dark x four widths, and every palette on one style), nightly and on a manual dispatch
 * of the Realworld workflow. This file keeps every state (scene) of the page at 390 light and 1440 dark, in Studio (the default style) and
 * Gen Z (the roundest), and drops the other 15 styles, the 768 and 1860 widths, and the palette sweep.
 */
import { cells } from '@ferretry/app/testing/browser';
import { registerFirstFerretStep } from '../support/first-ferret-step-rig.ts';

/** The whole width x scheme grid; `cells()` keeps the phone-light and the desktop-dark pair, and every pair under FY_VISUAL_GRID=full. */
const GRID = [
  { width: 390, scheme: 'light' },
  { width: 390, scheme: 'dark' },
  { width: 768, scheme: 'light' },
  { width: 768, scheme: 'dark' },
  { width: 1_440, scheme: 'light' },
  { width: 1_440, scheme: 'dark' },
  { width: 1_860, scheme: 'light' },
  { width: 1_860, scheme: 'dark' },
] as const;

registerFirstFerretStep({
  pairs: cells(GRID).map(cell => [cell.width, cell.scheme] as const),
  styles: ['studio', 'genz'],
  palettes: false,
});
