import { useEffect, useState } from 'react';

/**
 * Whether the panel this element stands in is the one ON SHOW. On a phone every side panel stays mounted behind the chip that
 * is chosen and only that one is marked `data-phone-shown` (inside a slot marked `data-phone-active`); on a wide page a panel
 * that is mounted is shown. An element that is in no panel is shown. Read again whenever the shell moves the mark.
 */
export function usePanelShown(element: HTMLElement | null): boolean {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const panel = element?.closest<HTMLElement>('.fy-panel') ?? null;
    if (panel === null) {
      setShown(true);
      return undefined;
    }
    const slot = panel.closest<HTMLElement>('[data-phone-active]');
    const read = (): void => setShown(slot === null || panel.hasAttribute('data-phone-shown'));
    read();
    const watcher = new MutationObserver(read);
    watcher.observe(panel, { attributes: true, attributeFilter: ['data-phone-shown'] });
    return () => watcher.disconnect();
  }, [element]);
  return shown;
}
