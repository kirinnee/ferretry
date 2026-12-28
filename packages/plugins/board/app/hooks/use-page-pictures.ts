/**
 * THE PICTURES OF ONE VERSION, each fetched when a page that shows it is on the screen, the one nearest to what the reader sees first and a few at a
 * time. One that is here stays by its checksum, so going back to a page fetches nothing.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DesignPart, DesignPicture } from '../../contract/index.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';
import type { DaemonConnection } from '../lib/machine.ts';

/** How many are on their way at once. */
const AT_ONCE = 3;

export type PictureRead = Extract<DesignPart, { readonly kind: 'picture' }> | { readonly why: string };

export interface PagePictures {
  /** The pictures a page of this version may show. */
  readonly pictures: readonly DesignPicture[];
  /** What came of one; undefined: not here yet. */
  readonly read: (sha: string) => PictureRead | undefined;
  /** A page shows this picture at this place. The answer takes the wish back. */
  readonly want: (sha: string, place: Element) => () => void;
  /** Asks again for every one that could not be read. */
  readonly retry: () => void;
}

const away = (place: Element): number => {
  const { top, bottom } = place.getBoundingClientRect();
  return Math.max(0, top - window.innerHeight, -bottom);
};

export const usePagePictures = (
  store: DaemonBoardStore,
  machine: DaemonConnection,
  design: { readonly task: string; readonly pictures: readonly DesignPicture[] },
): PagePictures => {
  const { task, pictures } = design;
  const [here, setHere] = useState<ReadonlyMap<string, PictureRead>>(new Map());
  const wanted = useRef(new Map<Element, string>());
  const coming = useRef(new Set<string>());
  const gone = useRef(false);
  const next = useRef<() => void>(() => undefined);
  next.current = () => {
    while (!gone.current && coming.current.size < AT_ONCE) {
      const [first] = [...wanted.current]
        .filter(([, sha]) => !here.has(sha) && !coming.current.has(sha))
        .sort(([one], [other]) => away(one) - away(other));
      if (first === undefined) return;
      const [, sha] = first;
      coming.current.add(sha);
      const done = (read: PictureRead): void => {
        coming.current.delete(sha);
        if (!gone.current) setHere(before => new Map(before).set(sha, read));
      };
      store.designPart(machine, task as Parameters<typeof store.designPart>[1], sha).then(
        part => done(part.kind === 'picture' ? part : { why: 'it is a page, not a picture' }),
        reason => done({ why: reason instanceof Error ? reason.message : String(reason) }),
      );
    }
  };
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: one that came (or is asked for again) makes room for the next
  useEffect(() => next.current(), [here]);
  const want = useCallback((sha: string, place: Element) => {
    wanted.current.set(place, sha);
    // After all pictures of this page said where they stand: the nearest is asked for first.
    queueMicrotask(() => next.current());
    return () => {
      wanted.current.delete(place);
    };
  }, []);
  const retry = useCallback(
    (): void => setHere(before => new Map([...before].filter(([, read]) => !('why' in read)))),
    [],
  );
  return useMemo(() => ({ pictures, read: sha => here.get(sha), want, retry }), [pictures, here, want, retry]);
};
