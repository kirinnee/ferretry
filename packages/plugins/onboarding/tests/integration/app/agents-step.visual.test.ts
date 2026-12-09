/**
 * THE AI TOOLS STEP (O5c), the BLOCKING part of its matrix.
 *
 * The rig is `../support/agents-step-rig.ts`; `onboarding/tests/realworld/agents-step.visual.test.ts` runs the FULL matrix with the same assertions
 * (every style x its default palette x light + dark x four widths, and every palette on one style), nightly and on a manual dispatch
 * of the Realworld workflow. This file keeps every state (scene) of the page at 390 light and 1440 dark, in Studio (the default style) and
 * Gen Z (the roundest), and drops the other 15 styles, the 768 and 1860 widths, and the palette sweep.
 */
import { registerAgentsStep } from '../support/agents-step-rig.ts';

registerAgentsStep({
  pairs: [
    [390, 'light'],
    [1_440, 'dark'],
  ],
  styles: ['studio', 'genz'],
  palettes: false,
});
