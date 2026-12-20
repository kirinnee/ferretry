import { createContext, useContext, useEffect, useRef } from 'react';
import type { BodyReadState } from './conversation-bodies.ts';

export interface ConversationBodyControl {
  readonly states: ReadonlyMap<string, BodyReadState>;
  readonly load: (id: string) => Promise<void>;
  readonly cancel?: (id: string) => void;
  readonly holes?: ReadonlyMap<string, { readonly loading: boolean; readonly error?: string }>;
  readonly fillGap?: (id: string) => Promise<void>;
}
export const ConversationBodyContext = createContext<ConversationBodyControl | null>(null);

/** A cut row always names the unfinished read, its failure, or the host's explicit storage limit. */
export function RecordRest({ id }: { readonly id: string | undefined }) {
  const control = useContext(ConversationBodyContext);
  const host = useRef<HTMLDivElement | null>(null);
  const load = control?.load;
  const cancel = control?.cancel;
  useEffect(() => {
    const element = host.current;
    if (element === null || id === undefined || load === undefined) return;
    if (typeof IntersectionObserver === 'undefined') {
      void load(id);
      return () => cancel?.(id);
    }
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) void load(id);
        else cancel?.(id);
      },
      { rootMargin: '320px' },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancel?.(id);
    };
  }, [id, load, cancel]);
  if (id === undefined) return null;
  const state = control?.states.get(id);
  return (
    <div ref={host} className="px-3 py-1 text-meta text-muted" data-record-rest={id} role="status">
      {state?.kind === 'failed' ? (
        <>
          <span>Couldn’t load the rest: {state.reason} </span>
          <button type="button" className="underline" onClick={() => void control?.load(id)}>
            Try again
          </button>
        </>
      ) : state?.kind === 'shortened' ? (
        <>The log shortened this record; its full text was {state.length} bytes.</>
      ) : (
        'Loading the rest…'
      )}
    </div>
  );
}

/** The hole remains between its two pieces while loading, after a failure, and after its ten-page budget. */
export function ConversationGap({ id }: { readonly id: string }) {
  const control = useContext(ConversationBodyContext);
  const hole = control?.holes?.get(id);
  const host = useRef<HTMLDivElement>(null);
  const fill = control?.fillGap;
  const available = hole !== undefined;
  useEffect(() => {
    const element = host.current;
    if (!available || element === null || fill === undefined || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) void fill(id);
      },
      { rootMargin: '320px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [id, fill, available]);
  if (hole === undefined) return null;
  return (
    <div ref={host} className="px-3 py-1 text-meta text-muted" data-conversation-gap={id} role="status">
      {hole.error === undefined ? null : <span>Couldn’t fill this gap: {hole.error} </span>}
      <button type="button" className="underline" disabled={hole.loading} onClick={() => void control?.fillGap?.(id)}>
        {hole.loading ? 'Loading missing rows…' : 'Load missing rows'}
      </button>
    </div>
  );
}
