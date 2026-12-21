/**
 * The registries this browser has joined, read once when Find opens (and again on a person's "try again"), without ever
 * holding the page: `reading` is true only until the FIRST read ends, and what it found is kept in memory, never stored.
 * The rows of the copies saved on this device are shown first, after the first paint and without waiting for anything; the
 * live read then replaces them whole, so a registry that answers is never shown twice and its rows keep their ids.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { LIVE_TIMEOUT_MS, type LiveRead, NO_LIVE, readLive, readSaved } from './find-live.ts';
import type { SharedPort } from './find-open.ts';

export interface FindLiveHandle extends LiveRead {
  /** The first read of the joined registries has not ended yet. */
  readonly reading: boolean;
  /** A read has ended at least once. */
  readonly settled: boolean;
  readonly refresh: () => void;
}

export function useFindLive(
  members: SharedPort,
  now: () => number,
  timeoutMs: number = LIVE_TIMEOUT_MS,
): FindLiveHandle {
  const [read, setRead] = useState<LiveRead>(NO_LIVE);
  const [settled, setSettled] = useState(false);
  const generation = useRef(0);
  const nowRef = useRef(now);
  nowRef.current = now;

  const start = useCallback((): void => {
    const mine = ++generation.current;
    let live = false;
    void readSaved(members, { now: () => nowRef.current() }).then(answer => {
      if (mine === generation.current && !live) setRead(answer);
    });
    void readLive(members, { now: () => nowRef.current(), timeoutMs }).then(
      answer => {
        if (mine !== generation.current) return;
        live = true;
        setRead(answer);
        setSettled(true);
      },
      () => {
        if (mine !== generation.current) return;
        live = true;
        setRead(NO_LIVE);
        setSettled(true);
      },
    );
  }, [members, timeoutMs]);

  useEffect(() => {
    start();
    return () => {
      generation.current += 1;
    };
  }, [start]);

  return { ...read, reading: !settled, settled, refresh: start };
}
