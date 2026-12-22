/** Which part of a chart is lit: set by mouse hover, by focus and by a tap, cleared when the mouse leaves or focus goes. */
import { useState } from 'react';

export function useLit() {
  const [lit, setLit] = useState<string | null>(null);
  const mouse = (event: { readonly pointerType?: string }): boolean => event.pointerType === 'mouse';
  /** Handlers for the part named `key`. A tap sticks until another is tapped (iOS does not focus a tapped button). */
  const bind = (key: string) => ({
    onPointerEnter: (event: { readonly pointerType?: string }) => mouse(event) && setLit(key),
    onPointerLeave: (event: { readonly pointerType?: string }) => mouse(event) && setLit(null),
    onClick: () => setLit(key),
    onFocus: () => setLit(key),
    onBlur: () => setLit(null),
  });
  return { lit, bind };
}
