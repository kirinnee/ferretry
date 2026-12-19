/**
 * WHICH ENGINE A DEVICE DICTATES WITH WHEN NOBODY HAS PICKED ONE — from the on-device speech research
 * of 2026-10-22 (`research-numbers.ts`), and the owner's call of 2026-11-20 ("voice default to parakeet 110M"):
 *
 *   - EVERY device, phone or computer, defaults to Parakeet TDT 110M: its text arrives 1.7 s after Stop on a
 *     phone-speed CPU, with a download of about 150 MB. Parakeet 0.6B · live (the larger Parakeet 0.6B, run on
 *     LiteRT) and the browser's own voice are the other two engines (V-6b cut the rest). A pick is never
 *     changed — only an unset engine reads as 110M; a pick naming a removed engine reads as unset.
 *
 * The order is: the device's own choice (Settings › Voice), then the machine's default (`voice.yaml`,
 * chosen in setup) — whose "parakeet" means "Parakeet on this device", so it resolves to this device
 * default — then this device default. A default never downloads anything: until it is installed,
 * pressing the microphone says to install it.
 *
 * "Phone" is still a coarse guess (a touch-first pointer or at most 4 GB of reported memory); it no longer
 * changes the default engine, but a device class keeps its own table so the two can differ again.
 */

import type { OnDeviceModelId } from './model-catalog.ts';
import type { DictationEngineId } from './stt-settings.ts';

export type DeviceClass = 'phone' | 'computer';

/** The engine each kind of device dictates with by default. */
export const DEFAULT_ON_DEVICE_ENGINE: Readonly<Record<DeviceClass, OnDeviceModelId>> = {
  phone: 'parakeet-tdt-110m',
  computer: 'parakeet-tdt-110m',
};

/** The slice of the page the guess reads. */
export interface DeviceClassGlobalLike {
  matchMedia?(query: string): { readonly matches: boolean };
  readonly navigator?: { readonly deviceMemory?: unknown };
}

/** A phone when its main pointer is a finger or it reports at most 4 GB of memory; a computer otherwise. */
export const deviceClassOf = (global: DeviceClassGlobalLike): DeviceClass => {
  const memory = global.navigator?.deviceMemory;
  const touchFirst = global.matchMedia?.('(pointer: coarse)').matches === true;
  return touchFirst || (typeof memory === 'number' && memory <= 4) ? 'phone' : 'computer';
};

/** The engine this device dictates with: its own choice, else the machine's default, else the device's. */
export const effectiveEngine = (
  chosen: DictationEngineId | null,
  machineDefault: 'parakeet' | 'browser' | null,
  device: DeviceClass,
): DictationEngineId => {
  if (chosen !== null) return chosen;
  if (machineDefault === 'browser') return 'browser';
  return DEFAULT_ON_DEVICE_ENGINE[device];
};
