/**
 * IS THE PHONE'S KEYBOARD UP — the one seam the remote browser pane asks before it re-lays out the page.
 *
 * The app asks the browser to resize the layout for a keyboard (`interactive-widget=resizes-content`), so the pane's box
 * shrinks with it, and a pane that followed would tell the daemon to re-lay out the real page at every keyboard press.
 * This reads the VISUAL viewport (`window.visualViewport`, else the window) and says whether it is at least
 * {@link KEYBOARD_MIN_SHRINK_PX} shorter than its tallest at the current width (`trackViewport`). It answers through a
 * function that reads a ref, so asking never re-renders the pane.
 */
import { useCallback, useEffect, useRef } from 'react';
import { trackViewport, type ViewportTrack } from '../lib/remote-browser.ts';

const read = (): { readonly width: number; readonly height: number } => ({
  width: window.visualViewport?.width ?? window.innerWidth,
  height: window.visualViewport?.height ?? window.innerHeight,
});

export function useKeyboardUp(): () => boolean {
  const track = useRef<ViewportTrack>({ width: 0, tallest: 0 });
  const up = useRef(false);
  useEffect(() => {
    const update = (): void => {
      const next = trackViewport(track.current, read());
      track.current = next.track;
      up.current = next.keyboardUp;
    };
    update();
    const view = window.visualViewport;
    view?.addEventListener('resize', update);
    window.addEventListener('resize', update);
    return () => {
      view?.removeEventListener('resize', update);
      window.removeEventListener('resize', update);
    };
  }, []);
  return useCallback(() => up.current, []);
}
