/**
 * `‹ 3 of 8 ›` IN THE HEAD OF AN OPEN ITEM, as version 4 had it, and the left and right arrow keys that do the same. The screen that knows the
 * list gives the steps by {@link AskStepsContext}; Answer quickly gives none (its own count and its own arrows stand there).
 *
 * The arrow keys are heard on the whole page, for a press on `›` draws a new page and nothing in it has the focus. They do nothing while a
 * person types, nor where an arrow already means something: a menu, a list to pick from, a row of tabs, a window above this page, or a wide
 * table that has the focus.
 */

import { useLayoutMode } from '@ferretry/app/ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { createContext, useContext, useEffect, useRef } from 'react';
import type { ItemSteps } from '../../hooks/use-item-steps.ts';
import { Button } from '../../shell.ts';

export const AskStepsContext = createContext<ItemSteps | undefined>(undefined);

/** Where an arrow key belongs to what has the focus. */
const OWNS_ARROWS =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="menu"], [role="listbox"], [role="tablist"], [role="radiogroup"], [role="slider"], [role="grid"], [role="tree"], audio, video';

/** A window or an open menu that lies above the page the head is in. */
const above = (head: Element): boolean =>
  [...document.querySelectorAll('[role="menu"], [role="listbox"], [aria-modal="true"]')].some(
    each => !each.contains(head),
  );

const scrollsSideways = (target: HTMLElement): boolean =>
  target !== document.body && target.tabIndex >= 0 && target.scrollWidth > target.clientWidth + 1;

export function AskSteps() {
  const steps = useContext(AskStepsContext);
  const box = useRef<HTMLDivElement | null>(null);
  const now = useRef(steps);
  now.current = steps;
  const shown = steps !== undefined;
  useEffect(() => {
    if (!shown) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      const step =
        event.key === 'ArrowLeft' ? now.current?.before : event.key === 'ArrowRight' ? now.current?.after : undefined;
      if (step === undefined || event.defaultPrevented || event.isComposing) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const { target } = event;
      if (target instanceof HTMLElement && (target.closest(OWNS_ARROWS) !== null || scrollsSideways(target))) return;
      if (box.current === null || above(box.current)) return;
      event.preventDefault();
      step();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shown]);
  // On a phone the head is ONE line (title, number, "...", X): the way to the other items stands in the "..." menu (`stepEntries`), and
  // the arrow keys go on working from here.
  const phone = useLayoutMode() === 'drawer';
  if (steps === undefined) return null;
  if (phone) return <span data-ask-steps="" hidden ref={box} />;
  const of = `${steps.of}${steps.more ? '+' : ''}`;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset draws a frame of its own; these are two buttons around one number
    <div aria-label="Items in this list" className="fy-ask-steps" data-ask-steps="" ref={box as never} role="group">
      <Button
        aria-label="Previous item"
        className="fy-ask-head__tool"
        data-ask-before=""
        disabled={steps.before === undefined}
        onClick={steps.before}
        title="Previous item (Left arrow)"
        type="button"
        variant="quiet"
      >
        <ChevronLeft aria-hidden="true" size={20} />
      </Button>
      <span className="fy-ask-head__count" data-ask-place="">{`${steps.at} of ${of}`}</span>
      <Button
        aria-label="Next item"
        className="fy-ask-head__tool"
        data-ask-after=""
        disabled={steps.after === undefined}
        onClick={steps.after}
        title="Next item (Right arrow)"
        type="button"
        variant="quiet"
      >
        <ChevronRight aria-hidden="true" size={20} />
      </Button>
    </div>
  );
}

/** The steps as entries of the "..." menu on a phone: where the item stands, Previous and Next (nothing outside a list). */
export function stepEntries(steps: ItemSteps | undefined): readonly {
  readonly key: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly onSelect: () => void;
}[] {
  if (steps === undefined) return [];
  const of = `${steps.of}${steps.more ? '+' : ''}`;
  return [
    { key: 'place', label: `Item ${steps.at} of ${of}`, disabled: true, onSelect: () => {} },
    { key: 'before', label: 'Previous item', disabled: steps.before === undefined, onSelect: () => steps.before?.() },
    { key: 'after', label: 'Next item', disabled: steps.after === undefined, onSelect: () => steps.after?.() },
  ];
}
