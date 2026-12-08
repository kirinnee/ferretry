/**
 * THE STEP FRAME IN A REAL BROWSER, the blocking part: its geometry, the long page, the phone keyboard, the heading, the step bar,
 * every style and every palette, and the choice list, on a 1440 desktop in light. The single cases (tall page 390 and 1440, the 390
 * keyboard, the heading) run as they always did. DROPPED from the full matrix, which moved to
 * `tests/realworld/step-frame-centred.visual.test.ts` with no assertion removed: the 390, 768 and 1860 widths and the dark scheme
 * (docs/standards/testing, "Moving a matrix"). The shared rig is `support/step-frame-centred-rig.ts`.
 */
import { registerStepFrameCentred } from './support/step-frame-centred-rig.ts';

registerStepFrameCentred({ widths: [1_440], schemes: ['light'] });
