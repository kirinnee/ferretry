/**
 * ONE READ, PAINTED TWICE: first from what this device held (no request, `held` set), then from the daemon (an etag read: a 304
 * when nothing moved). A refusal AFTER a held paint keeps the held body and says so; with nothing held it is the error state.
 * `reload` asks again; `key` changes (a new loop, a new day) start over.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Reply, Refusal } from './loops-client.ts';

export type Held<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly value: T; readonly held: boolean; readonly refusal: Refusal | undefined }
  | { readonly status: 'error'; readonly refusal: Refusal };

export const useHeld = <T>(
  key: string,
  peek: () => Promise<T | undefined>,
  read: () => Promise<Reply<T>>,
): { readonly state: Held<T>; readonly reload: () => void } => {
  const [state, setState] = useState<Held<T>>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  const latest = useRef({ peek, read });
  latest.current = { peek, read };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` and `tick` ARE the read's identity; the two functions are read through `latest`
  useEffect(() => {
    let live = true;
    void (async () => {
      const heldValue = tick === 0 ? await latest.current.peek() : undefined;
      if (live && heldValue !== undefined)
        setState({ status: 'ready', value: heldValue, held: true, refusal: undefined });
      const answer = await latest.current.read();
      if (!live) return;
      if (answer.ok) setState({ status: 'ready', value: answer.value, held: false, refusal: undefined });
      else
        setState(previous =>
          previous.status === 'ready'
            ? { ...previous, refusal: answer.error }
            : { status: 'error', refusal: answer.error },
        );
    })();
    return () => {
      live = false;
    };
  }, [key, tick]);
  const reload = useCallback(() => setTick(count => count + 1), []);
  return { state, reload };
};
