import { useEffect, useState } from 'react';
import type { ContentSide, PullContentAnswer } from '../../../contract/index.ts';

/** Reads one Markdown file of the PR on one side. The files view builds it over the daemon's content route. */
export type ContentOf = (side: ContentSide, path: string) => Promise<PullContentAnswer>;

export type ContentState =
  | { readonly status: 'none' }
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly answer: PullContentAnswer }
  | { readonly status: 'failed'; readonly message: string };

type Held = { readonly key: string; readonly state: ContentState };

/**
 * One side's text, read when `path` is given (`undefined`: this side does not exist, so nothing is asked). A new `read`
 * (the PR moved) or a different path starts over; a stale answer never shows under another file.
 */
export function usePullContent(read: ContentOf, side: ContentSide, path: string | undefined): ContentState {
  const key = path === undefined ? '' : `${side}:${path}`;
  const [held, setHeld] = useState<Held>({ key: '', state: { status: 'none' } });
  useEffect(() => {
    if (path === undefined) return;
    let live = true;
    read(side, path)
      .then(answer => {
        if (live) setHeld({ key, state: { status: 'ready', answer } });
      })
      .catch((cause: unknown) => {
        const message =
          cause instanceof Error && cause.message !== '' ? cause.message : 'The file could not be loaded.';
        if (live) setHeld({ key, state: { status: 'failed', message } });
      });
    return () => {
      live = false;
    };
  }, [read, side, path, key]);
  if (path === undefined) return { status: 'none' };
  return held.key === key ? held.state : { status: 'loading' };
}
