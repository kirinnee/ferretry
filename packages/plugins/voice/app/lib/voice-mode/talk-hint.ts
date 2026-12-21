/** Whether this device has already dismissed the Talk button's one-time hint. */
import { VOICE_MODE_HINT_STORAGE_KEY } from '../storage-names.ts';

/** A denied or absent storage reads as "not yet": the hint then shows once per load. */
export function hintSeen(): boolean {
  try {
    return globalThis.localStorage?.getItem(VOICE_MODE_HINT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function rememberHint(): void {
  try {
    globalThis.localStorage?.setItem(VOICE_MODE_HINT_STORAGE_KEY, '1');
  } catch {
    // Storage denied (private mode, quota): the hint is gone for this page load only.
  }
}
