/**
 * THE DEVICE SETTING "ASK BEFORE CLOSING" (Settings › This device): whether closing a tab that a ferret or a job is
 * using asks first. On by default. Off, every close goes straight through, in use or not.
 *
 * A reader preference kept in this browser, never daemon data: it changes how THIS device closes things, so a machine
 * switch must not change it. One owner for every surface that closes something (terminals first; browser pages and jobs
 * follow), so they all obey the one switch.
 */
import { devicePreference } from '../storage/device-preference.ts';
import { localKey } from '../storage/names.ts';

/** `fy:app:ask-before-closing`. */
export const ASK_BEFORE_CLOSING_KEY = localKey('app', 'ask-before-closing');

type AskBeforeClosing = 'on' | 'off';

const preference = devicePreference<AskBeforeClosing>(ASK_BEFORE_CLOSING_KEY, ['on', 'off'], 'on');

export const readAskBeforeClosing = preference.read;
export const writeAskBeforeClosing = preference.write;
/** The live value, `on` for static rendering. */
export const useAskBeforeClosing = preference.use;
