/** Which part of a chart is lit: set by mouse hover, by focus and by a tap, cleared when the mouse leaves or focus goes. */
import { useRef, useState } from 'react';

export function useLit() {
  const [lit, setLit] = useState<string | null>(null);
  const before = useRef<string | null>(null);
  const mouse = (event: { readonly pointerType?: string }): boolean => event.pointerType === 'mouse';
  /** Handlers for the part named `key`. A tap sticks until another is tapped (iOS does not focus a tapped button); a second tap on the lit part clears it. */
  const bind = (key: string) => ({
    // Taken before the tap's own focus lights the part, so a second tap can tell it was already lit.
    onPointerDown: (event: { readonly pointerType?: string }) => {
      before.current = mouse(event) ? null : lit;
    },
    onPointerEnter: (event: { readonly pointerType?: string }) => mouse(event) && setLit(key),
    onPointerLeave: (event: { readonly pointerType?: string }) => mouse(event) && setLit(null),
    onClick: () => {
      setLit(before.current === key ? null : key);
      before.current = null;
    },
    onFocus: () => setLit(key),
    onBlur: () => setLit(null),
  });
  return { lit, bind };
}
