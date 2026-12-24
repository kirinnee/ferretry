import { useEffect, useState } from 'react';

/** How long a ferret counts as only just started: it has written nothing yet, and that is no fault. */
export const FRESH_FERRET_MS = 20_000;

/**
 * Whether this ferret was started moments ago. The start is the machine's clock and "now" this device's, so a device whose
 * clock is off by more than {@link FRESH_FERRET_MS} never says it; none says it for longer than that after it read the ferret.
 */
export function useFreshFerret(createdAt: string | undefined): boolean {
  const [grown, setGrown] = useState<string>();
  const left = createdAt === undefined ? 0 : FRESH_FERRET_MS - Math.abs(Date.now() - Date.parse(createdAt));
  const fresh = left > 0 && grown !== createdAt;
  // biome-ignore lint/correctness/useExhaustiveDependencies: armed once for a ferret; a later render must not push the end away.
  useEffect(() => {
    if (!fresh) return;
    const timer = setTimeout(() => setGrown(createdAt), left);
    return () => clearTimeout(timer);
  }, [createdAt, fresh]);
  return fresh;
}
