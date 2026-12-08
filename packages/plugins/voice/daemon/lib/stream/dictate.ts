import { StreamStartV2Schema } from '../../../contract/index.ts';

/**
 * DICTATION ON THE MACHINE (V-6a): a device with no engine that fits sends its speech to the machine's transcriber and gets
 * the final text back once. V-0 lays the seam: nothing on the live path reaches it, because the stream accepts the v1 start only.
 */

const NOT_BUILT = 'not built: V-6a';

/** Begins a machine dictation for one stream. */
export function startDictate(): never {
  throw new Error(NOT_BUILT);
}

/**
 * The dispatch point for a v2 `dictate` start: `true` when `record` is one (and the hook was called, so it throws until V-6a),
 * `false` for anything else. The stream asks only once it accepts v2 starts (V-2 turns that on); today it never does.
 */
export function dispatchDictate(record: unknown): boolean {
  const start = StreamStartV2Schema.safeParse(record);
  if (!start.success || start.data.purpose !== 'dictate') return false;
  return startDictate();
}
