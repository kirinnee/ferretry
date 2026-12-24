import { type RefObject, useEffect, useRef } from 'react';

/** Whether this component is still on the page: read when an answer arrives, to know if its own words can be seen by anyone. */
export function useDrawn(): RefObject<boolean> {
  const drawn = useRef(true);
  useEffect(() => {
    drawn.current = true;
    return () => {
      drawn.current = false;
    };
  }, []);
  return drawn;
}
