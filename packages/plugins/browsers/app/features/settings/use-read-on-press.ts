import { useEffect, useRef } from 'react';

/**
 * READS WHEN THE PART IS DRAWN, AND ONCE MORE FOR EACH PRESS of "Confirm it’s you to see this". Only the read of a press is the person's own
 * (`load(true)`: it may show the passkey prompt); every other one is the page's.
 */
export function useReadOnPress(load: (pressed: boolean) => () => void, presses: number, online = true): void {
  const answered = useRef(presses);
  useEffect(() => {
    if (!online) return undefined;
    const pressed = answered.current !== presses;
    answered.current = presses;
    return load(pressed);
  }, [load, presses, online]);
}
