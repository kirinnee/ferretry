import { AtMarkedWords } from '@ferretry/app';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

/** What was found in the selection, and the marked words themselves, which the actions stand at. */
interface Floating<Found> {
  readonly found: Found;
  readonly range: Range;
}

/**
 * A region in which selecting text offers actions. `read` turns the live selection into what the region understands (or
 * nothing); the actions stand at the marked words where the app's own Quote button stands (`AtMarkedWords`: on a phone clear of the
 * system's menu), in ONE state change, so the page draws once per selection. The button keeps the selection when it is pressed
 * (`mousedown` is not allowed to move focus); a phone clears it at the touch all the same, so while a press is on its way the
 * actions stay.
 */
export function SelectionScope<Found>({
  read,
  actions,
  children,
  name,
}: {
  readonly read: (root: HTMLElement, selection: Selection) => Found | undefined;
  readonly actions: (found: Found, done: () => void) => ReactNode;
  readonly children: ReactNode;
  readonly name: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const pressing = useRef(false);
  const [floating, setFloating] = useState<Floating<Found> | undefined>(undefined);

  const refresh = useCallback(() => {
    if (pressing.current) return;
    const element = root.current;
    const selection = element === null ? null : window.getSelection();
    if (element === null || selection === null || selection.rangeCount === 0 || selection.isCollapsed) {
      setFloating(previous => (previous === undefined ? previous : undefined));
      return;
    }
    const found = read(element, selection);
    if (found === undefined) {
      setFloating(previous => (previous === undefined ? previous : undefined));
      return;
    }
    setFloating({ found, range: selection.getRangeAt(0).cloneRange() });
  }, [read]);

  useEffect(() => {
    const elsewhere = (event: PointerEvent): void => {
      if (!pressing.current || (event.target instanceof Node && bar.current?.contains(event.target) === true)) return;
      // The press slid off the actions: what is marked by now is read again.
      pressing.current = false;
      refresh();
    };
    document.addEventListener('selectionchange', refresh);
    document.addEventListener('pointerdown', elsewhere, true);
    return () => {
      document.removeEventListener('selectionchange', refresh);
      document.removeEventListener('pointerdown', elsewhere, true);
    };
  }, [refresh]);

  const done = useCallback(() => {
    pressing.current = false;
    window.getSelection()?.removeAllRanges();
    setFloating(undefined);
  }, []);

  return (
    <div className="relative min-w-0" data-selection-scope={name} ref={root}>
      {children}
      {floating !== undefined && (
        <AtMarkedWords layer={bar} range={floating.range}>
          <div
            className="flex max-w-[calc(100vw-16px)] flex-wrap gap-xs rounded-control border border-border-strong bg-surface p-xs shadow-popover"
            aria-label="Selection actions"
            data-selection-actions={name}
            // The press must not move the selection away from the text it is about.
            onMouseDown={event => event.preventDefault()}
            onPointerDown={() => {
              pressing.current = true;
            }}
            role="toolbar"
          >
            {actions(floating.found, done)}
          </div>
        </AtMarkedWords>
      )}
    </div>
  );
}
