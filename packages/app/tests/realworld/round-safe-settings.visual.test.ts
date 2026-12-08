/**
 * EVERY SETTINGS TAB IS ROUND-SAFE, the full matrix (owner ask &B210): every look x a phone and a desktop x light and dark. It costs
 * ~1,700 s of the integration tier, so it runs here (nightly and on demand, never blocking) and the blocking part is
 * `tests/integration/round-safe-settings.visual.test.ts` (docs/standards/testing, "Moving a matrix"). The shared rig is
 * `tests/integration/support/round-safe-settings-rig.ts`.
 */
import { registerRoundSafeSettings } from '../integration/support/round-safe-settings-rig.ts';

registerRoundSafeSettings({
  looks: ['studio', 'genz', 'neumorphism'],
  viewports: ['390', '1440'],
  schemes: ['light', 'dark'],
});
