/**
 * THE DEVICE SETTING "TAB BAR" (Settings › This device): whether the ferret page's tabs run along the top or down a slim rail at
 * the side of the panel. Horizontal by default. A reader preference kept in this browser, never daemon data: how THIS device lays
 * its tabs out must not change when the reader switches machine. A phone always draws the top row, whatever this says.
 */
import { devicePreference } from '../storage/device-preference.ts';
import { localKey } from '../storage/names.ts';

/** `fy:app:tab-orientation`. */
export const TAB_ORIENTATION_KEY = localKey('app', 'tab-orientation');

export type TabOrientation = 'horizontal' | 'vertical';

const preference = devicePreference<TabOrientation>(TAB_ORIENTATION_KEY, ['horizontal', 'vertical'], 'horizontal');

export const readTabOrientation = preference.read;
export const writeTabOrientation = preference.write;
/** The live value, `horizontal` for static rendering. */
export const useTabOrientation = preference.use;
