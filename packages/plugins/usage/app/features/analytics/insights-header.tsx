/**
 * THE HEAD OF INSIGHTS, in ONE row where the room is small (a phone): the three pages (Overview | Query | System) at the left and one
 * icon button "View options" at the right. Behind the button, in the app's own dialog: Practical or Cool, and Days in. Where there
 * is room (measured on this head's own width, never the window), everything stands in one row as before and there is no button.
 *
 * Nothing is hidden without a word: where Cool is chosen or the days are counted in another zone than this device's, the button
 * carries a small mark and its name says so ("View options: Cool, days in Tokyo"). The switch itself is the same one every page
 * uses; only its place moves.
 */
import { DataViewSwitch, Dialog, useDataView } from '@ferretry/app/ui';
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';

import { DEVICE_TIME_ZONE } from '../../lib/insights-time-zone.ts';
import { INSIGHTS_COLUMN_CLASS } from '../../shell/insights-frame.tsx';
import { InsightsTimeZonePicker } from './insights-time-zone-picker.tsx';

/** Below this width the head is one row with the button. */
export const INSIGHTS_HEAD_WIDE_PX = 640;

/** The width in pixels of an element, kept current while it is resized; 0 until it is measured (and where there is no ResizeObserver). */
function useWidthOf(target: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = target.current;
    if (node === null) return;
    const measure = (): void => setWidth(node.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watcher = new ResizeObserver(measure);
    watcher.observe(node);
    return () => watcher.disconnect();
  }, [target]);
  return width;
}

/** "Tokyo" for "Asia/Tokyo", "New York" for "America/New_York". */
const placeOf = (zone: string): string => (zone.split('/').pop() ?? zone).replace(/_/gu, ' ');

/** The name of the button: what is set away from the default is said in it. */
export const viewOptionsName = (cool: boolean, zoneChoice: string): string => {
  const set = [
    ...(cool ? ['Cool'] : []),
    ...(zoneChoice === DEVICE_TIME_ZONE ? [] : [`days in ${placeOf(zoneChoice)}`]),
  ];
  return set.length === 0 ? 'View options' : `View options: ${set.join(', ')}`;
};

export interface InsightsHeaderProps {
  /** The three pages' switch, drawn as it is. */
  readonly pages: ReactNode;
  readonly zoneChoice: string;
  readonly onChooseZone: (choice: string) => void;
  /** The head's width in pixels where a caller measures it itself (a test); absent: measured here. */
  readonly width?: number;
}

function SlidersIcon() {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      height="18"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth="2"
      viewBox="0 0 24 24"
      width="18"
    >
      <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
      <circle cx="16" cy="6" r="2" />
      <circle cx="10" cy="12" r="2" />
      <circle cx="18" cy="18" r="2" />
    </svg>
  );
}

export function InsightsHeader({ pages, zoneChoice, onChooseZone, width }: InsightsHeaderProps) {
  const ref = useRef<HTMLElement>(null);
  const measured = useWidthOf(ref);
  const [open, setOpen] = useState(false);
  const cool = useDataView() === 'cool';
  const room = width ?? measured;
  // Until the head is measured there is no telling: the wide head is drawn, as before.
  const narrow = room > 0 && room < INSIGHTS_HEAD_WIDE_PX;
  const name = viewOptionsName(cool, zoneChoice);
  const marked = cool || zoneChoice !== DEVICE_TIME_ZONE;
  return (
    <header
      ref={ref}
      className={`${INSIGHTS_COLUMN_CLASS} flex shrink-0 items-center justify-between gap-x-md gap-y-sm pt-3 sm:pt-4 ${narrow ? '' : 'flex-wrap'}`}
      data-insights-head={narrow ? 'narrow' : 'wide'}
    >
      <h2 className={narrow ? 'sr-only' : 'm-0 text-title font-semibold leading-tight text-fg'}>Insights</h2>
      {narrow ? (
        <>
          <div className="min-w-0 max-w-full flex-1">{pages}</div>
          <button
            aria-haspopup="dialog"
            aria-label={name}
            className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-control border border-border bg-surface-2 text-fg"
            data-view-options=""
            onClick={() => setOpen(true)}
            type="button"
          >
            <SlidersIcon />
            {marked ? (
              <span
                aria-hidden="true"
                className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-accent"
                data-view-options-mark=""
              />
            ) : null}
          </button>
          <Dialog closeLabel="Close" onClose={() => setOpen(false)} open={open} title="View options">
            <div className="grid gap-4" data-view-options-body="">
              <DataViewSwitch />
              <InsightsTimeZonePicker choice={zoneChoice} onChoose={onChooseZone} />
            </div>
          </Dialog>
        </>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-x-md gap-y-sm">
          <InsightsTimeZonePicker choice={zoneChoice} onChoose={onChooseZone} />
          <DataViewSwitch />
          <div className="min-w-0 max-w-full">{pages}</div>
        </div>
      )}
    </header>
  );
}
