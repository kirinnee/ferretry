import { type ReactNode, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * Draws its children in the phone title bar's back slot (`data-slot="phone-title-back"`), where the page's own words (a way back and a
 * name: "‹ Logins", a project's arrow and name) stand in place of the bar's own title. The slot is found after the bar has drawn it;
 * until then nothing is drawn, and where there is no bar (not a phone, or a page that covers it) nothing is drawn either unless the
 * caller gives a `fallback`, which then stands in the page where it was written.
 */
export function InTitleBar({ children, fallback }: { readonly children: ReactNode; readonly fallback?: ReactNode }) {
  // `undefined`: not looked for yet. `null`: looked, and there is no bar.
  const [slot, setSlot] = useState<Element | null | undefined>(undefined);
  useLayoutEffect(() => {
    setSlot(document.querySelector('[data-slot="phone-title-back"]'));
  }, []);
  if (slot === undefined) return null;
  return slot === null ? (fallback ?? null) : createPortal(children, slot);
}
