import { createContext, useContext, useEffect, useRef } from 'react';
import { type ReadPress, readPress } from '@ferretry/app/ui';
import type { BodyReadState } from './conversation-bodies.ts';

export interface ConversationBodyControl {
  readonly states: ReadonlyMap<string, BodyReadState>;
  readonly load: (id: string, owner?: symbol) => Promise<void>;
  readonly cancel?: (id: string, owner?: symbol) => void;
  readonly holes?: ReadonlyMap<string, { readonly loading: boolean; readonly error?: string }>;
  readonly fillGap?: (id: string, press?: ReadPress) => Promise<void>;
}
export const ConversationBodyContext = createContext<ConversationBodyControl | null>(null);

/** How far from what is read a cut record or a hole is already asked for. */
const NEAR = '320px';
/** What that distance is measured around: the chat's own box, whose soft edge cuts it off when it is measured around the window. Outside a chat: the window. */
const chatBox = (element: Element): Element | null => element.closest('.fy-transcript');

/** A cut row always names the unfinished read, its failure, or the host's explicit storage limit. */
export function RecordRest({ id }: { readonly id: string | undefined }) {
  const control = useContext(ConversationBodyContext);
  const host = useRef<HTMLDivElement | null>(null);
  const owner = useRef(Symbol('record-rest')).current;
  const load = control?.load;
  const cancel = control?.cancel;
  useEffect(() => {
    const element = host.current;
    if (element === null || id === undefined || load === undefined) return;
    if (typeof IntersectionObserver === 'undefined') {
      void load(id, owner);
      return () => cancel?.(id, owner);
    }
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) void load(id, owner);
        else cancel?.(id, owner);
      },
      { root: chatBox(element), rootMargin: NEAR },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancel?.(id, owner);
    };
  }, [id, load, cancel, owner]);
  if (id === undefined) return null;
  const state = control?.states.get(id);
  return (
    <div ref={host} className="px-3 py-1 text-meta text-muted" data-record-rest={id} role="status">
      {state?.kind === 'failed' ? (
        <>
          <span>Couldn’t load the rest: {state.reason} </span>
          <button type="button" className="underline" onClick={() => void control?.load(id, owner)}>
            Try again
          </button>
        </>
      ) : state?.kind === 'limited' ? (
        <>The full-record read reached its size limit.</>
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
      { root: chatBox(element), rootMargin: NEAR },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [id, fill, available]);
  if (hole === undefined) return null;
  return (
    <div ref={host} className="px-3 py-1 text-meta text-muted" data-conversation-gap={id} role="status">
      {hole.error === undefined ? null : <span>Couldn’t fill this gap: {hole.error} </span>}
      <button
        type="button"
        className="underline"
        disabled={hole.loading}
        onClick={() => void control?.fillGap?.(id, readPress(true))}
      >
        {hole.loading ? 'Loading missing rows…' : 'Load missing rows'}
      </button>
    </div>
  );
}
