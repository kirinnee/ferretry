/**
 * THE STEP FRAME IN A REAL BROWSER, the full matrix: 390 / 768 / 1440 / 1860, light and dark, every style x its default palette,
 * every palette, the step bar and the choice list. It costs ~700 s of the integration tier, so it runs here (nightly and on demand,
 * never blocking) and the blocking part is `tests/integration/step-frame-centred.visual.test.ts` (docs/standards/testing,
 * "Moving a matrix"). The shared rig is `tests/integration/support/step-frame-centred-rig.ts`.
 */
import { registerStepFrameCentred } from '../integration/support/step-frame-centred-rig.ts';

registerStepFrameCentred({ widths: [390, 768, 1_440, 1_860], schemes: ['light', 'dark'] });
