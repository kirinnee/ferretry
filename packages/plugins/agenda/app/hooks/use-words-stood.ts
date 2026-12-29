/**
 * WHETHER HE CAN HAVE READ THE WORDS THAT STAND HERE. A press on a Request is the item's Got it too (one press, not two), and a ferret may write the item
 * anew at any moment, also while his finger is down. The words that stood there when the page was opened count at once. Words that took their place while
 * he was here count only after they stood in front of him for a while, and a page in the background shows him nothing.
 */
import { useCallback, useEffect, useRef } from 'react';

/** In ms; an object so a test can shorten it. */
export const NEW_WORDS = { ms: 5_000 };

interface Stood {
  readonly item: string;
  readonly etag: string;
  /** `opened`: they stood there from the start. `unseen`: they came while the page was in the background. */
  readonly since: number | 'opened' | 'unseen';
}

const now = (): number | 'unseen' => (document.visibilityState === 'visible' ? performance.now() : 'unseen');

export function useWordsStood(item: string, etag: string | undefined): () => boolean {
  const stood = useRef<Stood | undefined>(undefined);
  useEffect(() => {
    const before = stood.current;
    if (etag === undefined || (before?.item === item && before.etag === etag)) return;
    stood.current = { item, etag, since: before?.item === item ? now() : 'opened' };
  }, [item, etag]);
  useEffect(() => {
    const back = (): void => {
      if (stood.current?.since === 'unseen') stood.current = { ...stood.current, since: now() };
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);
  return useCallback(() => {
    const since = stood.current?.since;
    return since === 'opened' || (typeof since === 'number' && performance.now() - since >= NEW_WORDS.ms);
  }, []);
}
