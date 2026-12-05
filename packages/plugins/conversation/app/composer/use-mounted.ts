import { type RefObject, useEffect, useRef } from 'react';

/** Is the component still on screen? Read from something that ends after it has gone — a send's answer — before touching its state. */
export const useMounted = (): RefObject<boolean> => {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
};
