/**
 * THE SIGN IN STEP (O6b, the Antigravity row and the built-in row), the FULL matrix (moved out of the merge gate for the 60-minute integration cap).
 *
 * Every style x its default palette x light + dark x 390 / 768 / 1440 / 1860, and the three palette sweeps, with the same assertions as the
 * blocking file `../integration/app/sign-in-step.visual.test.ts` (both run `../integration/support/sign-in-step-rig.ts`). It runs in the
 * Realworld workflow (nightly ~09:17 UTC and on a manual dispatch), where a failure files an issue instead of failing a pull request.
 */
import { registerSignInStep } from '../integration/support/sign-in-step-rig.ts';

registerSignInStep({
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
