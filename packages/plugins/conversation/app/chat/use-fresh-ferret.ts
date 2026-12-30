import { useEffect, useState } from 'react';

/** How long after its start, or after the first message to it, a ferret may have written nothing yet: that is no fault. */
export const FRESH_FERRET_MS = 20_000;

/** An answer that is there within this time needs no words before it: they would be gone before anybody read them. */
export const FIRST_WORDS_MS = 1_000;

/**
 * Whether `since` (the ferret's start, or the first message to it) was moments ago. That is the machine's clock and "now" this
 * device's: where the two differ it is said too late or for an older ferret, but never for longer than `ms` after
 * the chat read it.
 */
export function useFreshFerret(since: string | undefined, ms = FRESH_FERRET_MS): boolean {
  const [grown, setGrown] = useState<string>();
  const left = since === undefined ? 0 : ms - Math.abs(Date.now() - Date.parse(since));
  const fresh = left > 0 && grown !== since;
  // biome-ignore lint/correctness/useExhaustiveDependencies: armed once for a ferret; a later render must not push the end away.
  useEffect(() => {
    if (!fresh) return;
    const timer = setTimeout(() => setGrown(since), left);
    return () => clearTimeout(timer);
  }, [since, fresh]);
  return fresh;
}
