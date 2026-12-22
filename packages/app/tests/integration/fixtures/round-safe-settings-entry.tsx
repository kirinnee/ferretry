/**
 * The entry of the settings SWEEP scene: every shipped plugin's real settings tab, answered by the fixed fake machine
 * (`settings-sweep-register.ts`), drawn in the real settings shell (`settings-shell-scene.tsx`). The registration is made BEFORE the
 * shell scene is imported, because that scene reads it once.
 */
import { registerSettingsSweep } from './settings-sweep-register.ts';

registerSettingsSweep();
await import('./settings-shell-scene.tsx');
