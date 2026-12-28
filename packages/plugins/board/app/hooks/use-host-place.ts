/**
 * THE PLACE A HOST STANDS ITS OWN BUTTONS IN, told once as it comes and once as it goes. Who was told of a place is told that it goes, also when the
 * host has taken its offer back in the same moment: else it would keep one that is on no page any more.
 */
import { type RefCallback, useCallback, useRef } from 'react';

export const useHostPlace = (
  onActions: ((place: HTMLElement | null) => void) | undefined,
): RefCallback<HTMLElement> => {
  const offer = useRef(onActions);
  offer.current = onActions;
  return useCallback((place: HTMLElement) => {
    const tell = offer.current;
    tell?.(place);
    return () => tell?.(null);
  }, []);
};
