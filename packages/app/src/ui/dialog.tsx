/**
 * THE DIALOG: the app's modal, centred by default, full-screen, or a panel from the left (`BottomSheet` slides up from the edge). Focus trap, Escape,
 * focus back to whatever opened it (all `useDialogFocus`), the page behind made `inert` while it is open, and ONE scroll
 * container, the body, that shows a scroll bar only when its content overflows (`dialog.css` owns the geometry).
 *
 * It is drawn in `document.body`, so no ancestor's `overflow` or `transform` can clip or move it, and it stays part of the
 * caller's React tree, so the caller's state survives. It knows no domain words: a caller gives it a title (or an
 * `ariaLabel`), a body and, optionally, a footer.
 */
import { X } from 'lucide-react';
import { type CSSProperties, type ReactNode, type RefObject, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBackDismiss } from './hooks/use-back-dismiss.ts';
import { useDialogBackground } from './hooks/use-dialog-background.ts';
import { useDialogFocus } from './hooks/use-dialog-focus.ts';
import { useFootRoom } from './hooks/use-foot-room.ts';
import { useScrimDismiss } from './hooks/use-scrim-dismiss.ts';
import { cn } from './lib/class-names.ts';
import { scrollerOf } from './lib/scroller-of.ts';

interface DialogBase {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
  /** Buttons along the foot, outside the scrolling body. */
  readonly footer?: ReactNode;
  /** When given, the header carries a close button with these words. A dialog with a Cancel of its own leaves it out. */
  readonly closeLabel?: string;
  /** Full-screen follows the visible viewport, including the on-screen keyboard. `left`: a list that comes from the left edge of `within`. */
  readonly variant?: 'centred' | 'fullscreen' | 'left';
  /** For `left`: something in the view the panel belongs to. Where that view is a column of the screen the panel stands in it; on a phone it takes the screen's height. */
  readonly within?: RefObject<HTMLElement | null>;
  /** False blocks incidental dismissal, including in-app Back. Real browser departures remain possible (see theme standard). */
  readonly dismissible?: boolean;
  /** `body` (default): the body scrolls. `content`: the body clips and a child owns the one scroller (a search box above a list). */
  readonly scroller?: 'body' | 'content';
  /** A CSS length for the centred variant: the widest the panel gets (still never over 92 vw). */
  readonly width?: string;
  /** Tailwind's z class; dialogs are z-50. A dialog opened from inside another passes a higher one. */
  readonly zIndexClass?: string;
  readonly className?: string;
  /**
   * False: a window that comes by itself over a page being used. The page stays live (not inert, no scroll lock, no scrim), nothing
   * takes the cursor, Tab is not trapped, and keys keep going where they were typed; the window is reached by a press or by Tab.
   * Default true: the ordinary modal.
   */
  readonly modal?: boolean;
}
/** A dialog is named by a visible title or, failing that, an `ariaLabel`; never by neither. */
export type DialogProps = DialogBase &
  (
    | { readonly title: string; readonly ariaLabel?: string }
    | { readonly title?: undefined; readonly ariaLabel: string }
  );

/** The place of the view that holds `within` (the nearest ancestor that scrolls); `null` when that is as wide as the screen, or there is none. */
interface Area {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}
const areaOf = (within: HTMLElement | null): Area | null => {
  const box = scrollerOf(within)?.getBoundingClientRect();
  if (box === undefined || box.width === 0 || box.width >= window.innerWidth - 1) return null;
  return { left: box.left, top: box.top, width: box.width, height: box.height };
};

/** That place while the panel is open, followed when the window changes. */
function useArea(open: boolean, within: RefObject<HTMLElement | null> | undefined): Area | null {
  const [area, setArea] = useState<Area | null>(null);
  useLayoutEffect(() => {
    if (!open || within === undefined) return undefined;
    const read = (): void => setArea(areaOf(within.current));
    read();
    window.addEventListener('resize', read);
    return () => window.removeEventListener('resize', read);
  }, [open, within]);
  return area;
}

export function Dialog({
  open,
  onClose,
  title,
  ariaLabel,
  children,
  footer,
  closeLabel,
  variant = 'centred',
  within,
  dismissible = true,
  scroller = 'body',
  width,
  zIndexClass = 'z-50',
  className,
  modal = true,
}: DialogProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const area = useArea(open && variant === 'left', within);
  const dismiss = () => {
    if (dismissible) onClose();
  };
  // Restore inertness BEFORE the focus hook restores the opener, including on unmount.
  useDialogBackground(open && modal, hostRef);
  useFootRoom(open && !modal, panelRef);
  const { onKeyDown } = useDialogFocus(
    open,
    panelRef,
    dismiss,
    modal ? {} : { autoFocus: false, trap: false, escapeNotFrom: 'input, textarea, select, [contenteditable="true"]' },
  );
  const scrim = useScrimDismiss(dismiss);
  useBackDismiss(open && variant !== 'centred', onClose, { dismissible });
  if (!open || typeof document === 'undefined') return null;
  return createPortal(
    <div
      className={cn('fy-dialog kt-overlay', zIndexClass)}
      data-area={area === null ? undefined : ''}
      data-modal={modal ? undefined : 'false'}
      data-variant={variant}
      ref={hostRef}
      style={
        area === null
          ? undefined
          : ({
              '--area-left': `${area.left}px`,
              '--area-top': `${area.top}px`,
              '--area-width': `${area.width}px`,
              '--area-height': `${area.height}px`,
            } as CSSProperties)
      }
    >
      {modal ? <div aria-hidden="true" className="fy-dialog__scrim" {...scrim} /> : null}
      <div
        aria-label={title === undefined ? ariaLabel : undefined}
        aria-labelledby={title === undefined ? undefined : titleId}
        aria-modal={modal ? 'true' : undefined}
        className={cn('kt-panel fy-dialog__panel', className)}
        onKeyDown={onKeyDown}
        ref={panelRef}
        role="dialog"
        style={width === undefined ? undefined : ({ '--dialog-width': width } as CSSProperties)}
        tabIndex={-1}
      >
        {title === undefined && (closeLabel === undefined || !dismissible) ? null : (
          <div className="fy-dialog__head">
            {title === undefined ? (
              <span />
            ) : (
              <h2 className="fy-dialog__title" id={titleId}>
                {title}
              </h2>
            )}
            {closeLabel === undefined || !dismissible ? null : (
              <button aria-label={closeLabel} className="fy-dialog__close" onClick={onClose} type="button">
                <X aria-hidden="true" size={18} />
              </button>
            )}
          </div>
        )}
        <div
          className={scroller === 'content' ? 'fy-dialog__body' : 'fy-dialog__body fy-outer-room'}
          data-dialog-body=""
          data-scroller={scroller}
        >
          {children}
        </div>
        {footer === undefined ? null : <div className="fy-dialog__foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
