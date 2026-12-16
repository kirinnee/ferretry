/**
 * THE SLOW-CONNECTION INDICATOR: a small icon in the top chrome (the shell's `indicators` slot: the phone's title bar and the
 * side bar's top row) while the link mode is `saver`. It is a status, not an error, and not a full-width banner: the
 * connection works, it is only slow (owner: "the slow thing should be an indicator, not the full thing").
 *
 * A tap opens one small panel that is ONE LINE ("Slow connection: saving data.") and an (i); the (i) opens the detail: what the
 * mode does and WHY it is on — only what was measured. A second tap, Escape or a tap outside closes it. "Hide for this visit" removes the icon until the page is reloaded; within the visit it comes back once
 * the link was fine and then slow again, or when a NEW outage lands while it is hidden, because either is a new thing to say. The mode is always automatic, so there is no
 * switch to offer.
 *
 * The shell may draw the indicator in more than one place at once (the title bar, and the phone's menu), so what is shared —
 * hidden for this visit — lives in this module, not in one copy's state.
 */

import { Info, Snail } from 'lucide-react';
import { createElement, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { LinkModePort } from '../../../contract/index.ts';
import type { ConnectionStatsLog } from '../../lib/connection-stats.ts';
import { ConnectionStatsBlock } from '../carrier/connection-stats-block.tsx';
import { DROPS_WINDOW_MS, type LinkReason } from './detector.ts';

/** The panel's one line: the state, in four words. */
export const LINK_INDICATOR_TEXT = 'Slow connection: saving data.';
/** What the mode really does, behind the (i): pictures and files wait for a tap, the voice stays on the machine (smaller pieces), the page does not wait on an update check. */
export const LINK_INDICATOR_DETAIL =
  'Pictures and files wait for a tap. Voice stays on the machine, in smaller pieces. Pages open without waiting for an update check.';
const LINK_INDICATOR_INFO = 'Why and what it does';
/** The icon's name for a screen reader (it has no visible words). */
export const LINK_INDICATOR_LABEL = 'Slow connection: saving data. Show why';
const LINK_INDICATOR_HIDE = 'Hide for this visit';

const seconds = (ms: number): string => (ms / 1000).toFixed(1);

/** What the detector measured when it turned on, as words that follow "because". */
export const linkReasonWords = (reason: LinkReason | undefined): string => {
  if (reason?.kind === 'slow') return `replies take about ${seconds(reason.medianMs)}\u00a0s`;
  if (reason?.kind === 'drops')
    return `the connection dropped ${String(reason.outages)} times in ${String(DROPS_WINDOW_MS / 60_000)} minutes`;
  return 'this device says its network is slow, or saving data is on';
};

/** The one line that says why the indicator is up. */
export const linkIndicatorWhy = (reason: LinkReason | undefined): string => `Shown because ${linkReasonWords(reason)}.`;

interface LinkIndicatorSource extends LinkModePort {
  /** Why the mode is on; `undefined` while it is off. */
  reason(): LinkReason | undefined;
  /** How many new outages this page has seen; a source without drops has none. */
  outages?(): number;
}

export interface LinkIndicatorPorts {
  readonly mode: LinkIndicatorSource;
  /** What the link is doing now, for the whole device; absent, the panel shows only the reason. */
  readonly stats?: Pick<ConnectionStatsLog, 'read'>;
}

/* ---------- hidden for this visit: one value for every copy, gone on reload ---------- */

/** The outage count when the icon was hidden, or `undefined` while it is not hidden: a higher count is a new outage. */
let hiddenAt: number | undefined;
const hideListeners = new Set<() => void>();
const setHidden = (next: number | undefined): void => {
  if (next === hiddenAt) return;
  hiddenAt = next;
  for (const listener of [...hideListeners]) listener();
};
const subscribeHidden = (listener: () => void): (() => void) => {
  hideListeners.add(listener);
  return () => {
    hideListeners.delete(listener);
  };
};
const readHidden = (): number | undefined => hiddenAt;

/** Test-only: start a new visit, as a reload does. */
export const newVisitForTest = (): void => {
  hiddenAt = undefined;
};

/** Where the panel opens: in the drawer's notices row when the icon is in the drawer (its own row, covering nothing, inside the
 * phone drawer's focus trap); in the phone's title bar, on the bar itself; otherwise under the icon, kept on screen with a
 * 16 px gutter. */
const PANEL_WIDTH = 288;
interface PanelPlace {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  /** The drawer's notices row, when the icon is drawn in the drawer. */
  readonly row?: HTMLElement;
}
const placeUnder = (button: HTMLElement): PanelPlace => {
  const row = button.closest('[data-slot="drawer"]')?.querySelector<HTMLElement>('[data-slot="drawer-notices"]');
  if (row !== null && row !== undefined) return { top: 0, left: 0, width: 0, row };
  const box = button.getBoundingClientRect();
  const width = Math.min(PANEL_WIDTH, window.innerWidth - 32);
  // In the phone's title bar the panel sits ON the bar (one 44 px row, its one line the same height), so it covers only
  // chrome and never the page's own first row (the Mine / All / Agents filters) that starts just under the bar. It ends
  // 4 px before the icon, so the icon stays uncovered and a second tap on it still closes the panel.
  const bar = button.closest('[data-slot="phone-title"]');
  if (bar !== null) {
    const end = box.left - 4;
    const fit = Math.min(width, end - 16);
    return { top: bar.getBoundingClientRect().top, left: end - fit, width: fit };
  }
  const left = Math.min(Math.max(16, box.right - width), window.innerWidth - width - 16);
  return { top: box.bottom + 4, left, width };
};

function LinkIndicator({ held }: { readonly held: LinkIndicatorPorts }) {
  const mode = useSyncExternalStore(held.mode.subscribe, held.mode.linkMode, () => 'normal' as const);
  const outages = useSyncExternalStore(
    held.mode.subscribe,
    () => held.mode.outages?.() ?? 0,
    () => 0,
  );
  const hiddenWhen = useSyncExternalStore(subscribeHidden, readHidden, readHidden);
  // Hidden only for the outage it was hidden at: a new one is news.
  const hidden = hiddenWhen !== undefined && outages <= hiddenWhen;
  const saver = mode === 'saver';
  const [open, setOpen] = useState<PanelPlace | undefined>(undefined);
  const [detail, setDetail] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const detailId = useId();
  // The link is fine again: what was hidden is over, so the next slow spell is told afresh.
  useEffect(() => {
    if (!saver) {
      setHidden(undefined);
      setOpen(undefined);
      setDetail(false);
    }
  }, [saver]);
  const close = useCallback((refocus: boolean) => {
    setOpen(undefined);
    setDetail(false);
    if (refocus) button.current?.focus();
  }, []);
  // Escape closes (focus back on the icon). The floating panel also closes on a tap outside it; the in-flow notice
  // (a row of the drawer's own) never does: it would collapse on pointer-down, move the control under the finger and
  // swallow that control's first click. It closes only by its own control and Escape.
  useEffect(() => {
    if (open === undefined) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close(true);
    };
    const onPointer = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (target !== null && (button.current?.contains(target) || panel.current?.contains(target))) return;
      close(false);
    };
    document.addEventListener('keydown', onKey);
    if (open.row === undefined) document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open, close]);
  if (!saver || hidden) return null;
  return createElement(
    'span',
    { className: 'inline-flex', 'data-link-indicator': '' },
    createElement(
      'button',
      {
        ref: button,
        type: 'button',
        'aria-label': LINK_INDICATOR_LABEL,
        'aria-expanded': open !== undefined,
        'aria-controls': panelId,
        'data-link-indicator-button': '',
        onClick: (event: { currentTarget: HTMLButtonElement }) =>
          open === undefined ? setOpen(placeUnder(event.currentTarget)) : close(false),
        className:
          'inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-control bg-transparent text-accent hover:bg-surface',
      },
      createElement(Snail, { size: 18, 'aria-hidden': true }),
    ),
    open === undefined
      ? null
      : createPortal(
          createElement(
            'div',
            {
              ref: panel,
              id: panelId,
              role: 'dialog',
              'aria-label': 'Slow connection',
              'data-link-indicator-panel': '',
              style:
                open.row === undefined
                  ? { position: 'fixed', top: open.top, left: open.left, width: open.width, zIndex: 60 }
                  : undefined,
              className:
                open.row === undefined
                  ? 'flex flex-col gap-1 rounded-control border border-border bg-surface py-0 pl-3 pr-1 text-meta text-fg shadow-lg'
                  : 'flex flex-col gap-1 rounded-control border border-border bg-surface py-0 pl-3 pr-1 text-meta text-fg',
            },
            createElement(
              'div',
              { className: 'flex items-center justify-between gap-2', 'data-link-indicator-line': '' },
              createElement('p', { className: 'm-0 min-w-0 truncate' }, LINK_INDICATOR_TEXT),
              createElement(
                'button',
                {
                  type: 'button',
                  'aria-label': LINK_INDICATOR_INFO,
                  'aria-expanded': detail,
                  'aria-controls': detailId,
                  'data-link-indicator-info': '',
                  onClick: () => setDetail(shown => !shown),
                  className:
                    'inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-control bg-transparent text-accent hover:bg-surface',
                },
                createElement(Info, { size: 16, 'aria-hidden': true }),
              ),
            ),
            detail
              ? createElement(
                  'div',
                  { id: detailId, className: 'flex flex-col gap-1', 'data-link-indicator-detail': '' },
                  createElement('p', { className: 'm-0' }, LINK_INDICATOR_DETAIL),
                  createElement(
                    'p',
                    { className: 'm-0 text-muted', 'data-link-indicator-why': '' },
                    linkIndicatorWhy(held.mode.reason()),
                  ),
                  held.stats === undefined ? null : createElement(ConnectionStatsBlock, { source: held.stats }),
                  createElement(
                    'button',
                    {
                      type: 'button',
                      'data-link-indicator-hide': '',
                      onClick: () => {
                        setOpen(undefined);
                        setDetail(false);
                        setHidden(held.mode.outages?.() ?? 0);
                      },
                      className:
                        'inline-flex min-h-[44px] items-center self-start bg-transparent text-accent underline',
                    },
                    LINK_INDICATOR_HIDE,
                  ),
                )
              : null,
          ),
          open.row ?? document.body,
        ),
  );
}

/** The indicator the shell draws in its top chrome. `ports` is read when drawn: `undefined` until the connect parts exist. */
export function linkIndicatorView(ports: () => LinkIndicatorPorts | undefined) {
  return function LinkIndicatorView() {
    const held = ports();
    return held === undefined ? null : createElement(LinkIndicator, { held });
  };
}
