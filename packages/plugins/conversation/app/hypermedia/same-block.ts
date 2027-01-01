import { useRef } from 'react';

/**
 * While a message arrives, every reading of it makes new blocks: one that says the same is the one that is drawn, so Durian's part keeps what the
 * reader did to it (a slider they moved, the step they are on) and is not laid out again.
 */
export function useSameBlock<B>(block: B, said: (block: B) => unknown): B {
  const held = useRef(block);
  if (held.current !== block && JSON.stringify(said(held.current)) !== JSON.stringify(said(block)))
    held.current = block;
  return held.current;
}
