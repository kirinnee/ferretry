/**
 * THE DIALOG: the app's modal, centred by default or full-screen (`BottomSheet` slides up from the edge). Focus trap, Escape,
 * focus back to whatever opened it (all `useDialogFocus`), the page behind made `inert` while it is open, and ONE scroll
 * container, the body, that shows a scroll bar only when its content overflows (`dialog.css` owns the geometry).
 *
 * It is drawn in `document.body`, so no ancestor's `overflow` or `transform` can clip or move it, and it stays part of the
 * caller's React tree, so the caller's state survives. It knows no domain words: a caller gives it a title (or an
 * `ariaLabel`), a body and, optionally, a footer.
 */
import { X } from 'lucide-react';
import { type CSSProperties, type ReactNode, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useBackDismiss } from './hooks/use-back-dismiss.ts';
import { useDialogBackground } from './hooks/use-dialog-background.ts';
import { useDialogFocus } from './hooks/use-dialog-focus.ts';
import { useScrimDismiss } from './hooks/use-scrim-dismiss.ts';
import { cn } from './lib/class-names.ts';

interface DialogBase {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
  /** Buttons along the foot, outside the scrolling body. */
  readonly footer?: ReactNode;
  /** When given, the header carries a close button with these words. A dialog with a Cancel of its own leaves it out. */
  readonly closeLabel?: string;
  /** Full-screen follows the visible viewport, including the on-screen keyboard. */
  readonly variant?: 'centred' | 'fullscreen';
  /** False blocks incidental dismissal, including in-app Back. Real browser departures remain possible (see theme standard). */
  readonly dismissible?: boolean;
  /** `body` (default): the body scrolls. `content`: the body clips and a child owns the one scroller (a search box above a list). */
  readonly scroller?: 'body' | 'content';
  /** A CSS length for the centred variant: the widest the panel gets (still never over 92 vw). */
  readonly width?: string;
  /** Tailwind's z class; dialogs are z-50. A dialog opened from inside another passes a higher one. */
  readonly zIndexClass?: string;
  readonly className?: string;
}
/** A dialog is named by a visible title or, failing that, an `ariaLabel`; never by neither. */
export type DialogProps = DialogBase &
  (
    | { readonly title: string; readonly ariaLabel?: string }
    | { readonly title?: undefined; readonly ariaLabel: string }
  );

export function Dialog({
  open,
  onClose,
  title,
  ariaLabel,
  children,
  footer,
  closeLabel,
  variant = 'centred',
  dismissible = true,
  scroller = 'body',
  width,
  zIndexClass = 'z-50',
  className,
}: DialogProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const dismiss = () => {
    if (dismissible) onClose();
  };
  // Restore inertness BEFORE the focus hook restores the opener, including on unmount.
  useDialogBackground(open, hostRef);
  const { onKeyDown } = useDialogFocus(open, panelRef, dismiss);
  const scrim = useScrimDismiss(dismiss);
  useBackDismiss(open && variant === 'fullscreen', onClose, { dismissible });
  if (!open || typeof document === 'undefined') return null;
  return createPortal(
    <div className={cn('fy-dialog kt-overlay', zIndexClass)} data-variant={variant} ref={hostRef}>
      <div aria-hidden="true" className="fy-dialog__scrim" {...scrim} />
      <div
        aria-label={title === undefined ? ariaLabel : undefined}
        aria-labelledby={title === undefined ? undefined : titleId}
        aria-modal="true"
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
