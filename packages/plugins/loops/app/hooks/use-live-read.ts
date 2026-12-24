/**
 * ONE LIVE READ OF A CARD (`ask:loops`): reads once on mount and again whenever `reload` is called (after an act, or after the
 * daemon refused one). While it reads again the last good answer STAYS, so a card with typed words is never blanked; a read
 * that fails after a good one replaces it with the failure, never with a silent empty card.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { refusalWords } from '../lib/ask-words.ts';

export type LiveRead<T> =
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed'; readonly why: string }
  | { readonly kind: 'ready'; readonly value: T };

export function useLiveRead<T>(
  read: () => Promise<T>,
  identity: readonly unknown[],
): {
  readonly state: LiveRead<T>;
  readonly reload: () => void;
} {
  const [state, setState] = useState<LiveRead<T>>({ kind: 'reading' });
  const [reads, setReads] = useState(0);
  const latest = useRef(read);
  latest.current = read;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `identity` names what is read, `reads` re-runs it
  useEffect(() => {
    let current = true;
    latest.current().then(
      value => {
        if (current) setState({ kind: 'ready', value });
      },
      failure => {
        if (current) setState({ kind: 'failed', why: refusalWords(failure) });
      },
    );
    return () => {
      current = false;
    };
  }, [reads, ...identity]);
  const reload = useCallback(() => setReads(count => count + 1), []);
  return { state, reload };
}
