import { createContext, useContext, useEffect } from 'react';
import type { BodyReadState } from './conversation-bodies.ts';

export interface ConversationBodyControl {
  readonly states: ReadonlyMap<string, BodyReadState>;
  readonly load: (id: string) => Promise<void>;
}
export const ConversationBodyContext = createContext<ConversationBodyControl | null>(null);

/** Opening a result requests that record alone; a collapsed result keeps only its bounded preview. */
export function useWholeRecord(id: string | undefined, open: boolean): void {
  const control = useContext(ConversationBodyContext);
  const load = control?.load;
  useEffect(() => {
    if (open && id !== undefined) void load?.(id);
  }, [load, id, open]);
}

/** A cut row always names the unfinished read, its failure, or the host's explicit storage limit. */
export function RecordRest({ id }: { readonly id: string | undefined }) {
  const control = useContext(ConversationBodyContext);
  if (id === undefined) return null;
  const state = control?.states.get(id);
  return (
    <div className="px-3 py-1 text-meta text-muted" data-record-rest={id} role="status">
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
