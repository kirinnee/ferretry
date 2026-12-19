/**
 * THE SIGN IN STEP (O6b, the Antigravity row and the built-in row), the BLOCKING part of its matrix.
 *
 * The rig is `../support/sign-in-step-rig.ts`; `onboarding/tests/realworld/sign-in-step.visual.test.ts` runs the FULL matrix with the same assertions
 * (every style x its default palette x light + dark x four widths, and the three palette sweeps), nightly and on a manual dispatch of the
 * Realworld workflow. This file keeps every state (scene) of the three matrices at 390 light and 1440 dark, in Studio (the default style)
 * and Gen Z (the roundest), and drops the other 15 styles, the 768 and 1860 widths, and the palette sweeps.
 */
import { registerSignInStep } from '../support/sign-in-step-rig.ts';

registerSignInStep({
  pairs: [
    [390, 'light'],
    [1_440, 'dark'],
  ],
  styles: ['studio', 'genz'],
  palettes: false,
});
