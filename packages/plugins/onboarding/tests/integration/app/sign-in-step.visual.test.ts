/**
 * THE SIGN IN STEP (O6b, the Antigravity row and the built-in row), the BLOCKING part of its matrix, in three files so the three
 * matrices run side by side: this one is the Sign in page itself; `sign-in-step-agy.visual.test.ts` is the Antigravity row and
 * `sign-in-step-builtin.visual.test.ts` the built-in row.
 *
 * The rig is `../support/sign-in-step-rig.ts`; `onboarding/tests/realworld/sign-in-step.visual.test.ts` runs the FULL matrix with the same assertions
 * (every style x its default palette x light + dark x four widths, and the three palette sweeps), nightly and on a manual dispatch of the
 * Realworld workflow. This file keeps every state (scene) of its matrix at 390 light and 1440 dark in ONE look per cell (the sample:
 * Gen Z, the roundest, leads), and `FY_VISUAL_GRID=full` adds Studio. It drops the other 15 styles, the 768 and 1860 widths, and the
 * palette sweeps.
 */
import { registerSignInStep } from '../support/sign-in-step-rig.ts';

registerSignInStep({
  pairs: [
    [390, 'light'],
    [1_440, 'dark'],
  ],
  styles: ['genz', 'studio'],
  palettes: false,
  sample: true,
  parts: ['sign-in'],
});
