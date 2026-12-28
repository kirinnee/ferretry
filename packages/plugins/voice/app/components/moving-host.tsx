/**
 * Draws something in ONE element that can stand at its own place or be moved to another, without being drawn anew: words typed into it, its
 * timers and its state stay. (Two places with a portal each would begin it again at every move.)
 */
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export function MovingHost({ to, children }: { readonly to: HTMLElement | null; readonly children: ReactNode }) {
  const home = useRef<HTMLSpanElement | null>(null);
  const [host] = useState(() => {
    if (typeof document === 'undefined') return null;
    const element = document.createElement('div');
    element.className = 'contents';
    return element;
  });
  useLayoutEffect(() => {
    if (host === null) return undefined;
    (to ?? home.current)?.appendChild(host);
    return () => host.remove();
  }, [host, to]);
  return (
    <>
      <span className="contents" ref={home} />
      {host === null ? children : createPortal(children, host)}
    </>
  );
}
