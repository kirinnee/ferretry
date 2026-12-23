import { useEffect, useMemo, useRef } from 'react';

/**
 * The read of the exact sum with the zoomed name kept on it. `keep` is a pure function of the new read and the one before it (and of what
 * is zoomed to, which it closes over); the read it returns is the one the next read is compared with.
 */
export function useKeptNames<T>(read: T, keep: (next: T, previous: T | undefined) => T): T {
  const before = useRef<T | undefined>(undefined);
  const kept = useMemo(() => keep(read, before.current), [read, keep]);
  useEffect(() => {
    before.current = kept;
  }, [kept]);
  return kept;
}
