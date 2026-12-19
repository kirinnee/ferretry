/**
 * THE FIRST FERRET STEP (O7), the FULL matrix (moved out of the merge gate for the 60-minute integration cap).
 *
 * Every style x its default palette x light + dark x 390 / 768 / 1440 / 1860, and every palette on one style, with the same assertions as
 * the blocking file `../integration/app/first-ferret-step.visual.test.ts` (both run `../integration/support/first-ferret-step-rig.ts`). It runs in the
 * Realworld workflow (nightly ~09:17 UTC and on a manual dispatch), where a failure files an issue instead of failing a pull request.
 */
import { registerFirstFerretStep } from '../integration/support/first-ferret-step-rig.ts';

registerFirstFerretStep({
  pairs: [
    [390, 'light'],
    [390, 'dark'],
    [768, 'light'],
    [768, 'dark'],
    [1440, 'light'],
    [1440, 'dark'],
    [1860, 'light'],
    [1860, 'dark'],
  ],
  palettes: true,
});
