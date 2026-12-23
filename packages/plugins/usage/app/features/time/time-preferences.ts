/**
 * WHAT THIS DEVICE REMEMBERS about the Time page: how to draw the time (added up first, or in order) and how to draw a pack. One
 * choice each, kept in this browser like the theme; never daemon data.
 */
import { devicePreference, localKey } from '@ferretry/app';
import type { FlameMode } from './flame-model.ts';

/** Added up answers "where did it go" at one glance, so it is the first view; "in order" is one tap away. */
export const timeHow = devicePreference<FlameMode>(localKey('usage', 'time-how'), ['added', 'order'], 'added');

export type PackHow = 'lanes' | 'added';

export const packHow = devicePreference<PackHow>(localKey('usage', 'pack-how'), ['added', 'lanes'], 'added');
