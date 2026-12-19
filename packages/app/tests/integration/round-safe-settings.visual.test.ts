/**
 * EVERY SETTINGS TAB IS ROUND-SAFE, the blocking part (owner ask &B210): the two roundest looks (Gen Z: pill controls; Neumorphism: the
 * widest radii and the most padding) on a phone, in light. Every distinct round-safe behaviour of a tab is proved once here.
 * DROPPED from the full matrix, which moved to `tests/realworld/round-safe-settings.visual.test.ts` with no assertion removed:
 * Studio, the 1440 desktop and the dark scheme (docs/standards/testing, "Moving a matrix"). The shared rig is
 * `support/round-safe-settings-rig.ts`.
 */
import { registerRoundSafeSettings } from './support/round-safe-settings-rig.ts';

registerRoundSafeSettings({ looks: ['genz', 'neumorphism'], viewports: ['390'], schemes: ['light'] });
