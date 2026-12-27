import { type ReactNode, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePageCovered } from '../shell/overlay-layers.tsx';

/**
 * Draws its children in the phone title bar's back slot (`data-slot="phone-title-back"`), where the page's own words (a way back and a
 * name: "‹ Logins", a project's arrow and name) stand in place of the bar's own title. The slot is found after the bar has drawn it;
 * until then nothing is drawn, and where there is no bar (not a phone, or a page that covers it) nothing is drawn either unless the
 * caller gives a `fallback`, which then stands in the page where it was written. An overlay over the page takes the whole bar away and
 * draws a NEW one when it closes, so the place is looked for again each time the page is covered or uncovered.
 */
export function InTitleBar({ children, fallback }: { readonly children: ReactNode; readonly fallback?: ReactNode }) {
  // `undefined`: not looked for yet. `null`: looked, and there is no bar.
  const [slot, setSlot] = useState<Element | null | undefined>(undefined);
  const covered = usePageCovered();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `covered` is the trigger: the bar is replaced when an overlay opens and closes.
  useLayoutEffect(() => {
    setSlot(document.querySelector('[data-slot="phone-title-back"]'));
  }, [covered]);
  if (slot === undefined) return null;
  return slot === null ? (fallback ?? null) : createPortal(children, slot);
}
