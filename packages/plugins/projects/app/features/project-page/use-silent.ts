import { useEffect, useState } from 'react';

/** How long a read may stay silent before the page says it is still being checked (a normal page answers well before). */
export const SILENT_MS = 5000;

/** Whether `ms` have passed since the caller mounted: the page's own clock for "this read has been quiet for a while". */
export function useSilentFor(ms: number = SILENT_MS): boolean {
  const [silent, setSilent] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSilent(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return silent;
}
