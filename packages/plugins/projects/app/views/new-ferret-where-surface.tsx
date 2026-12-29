/**
 * WHERE THE FOLDER FINDER AND THE GITHUB LINKS OPEN, on the New ferret page: a bottom sheet on a phone (the app's one modal
 * shell, portalled out of any transformed box), the shared Dialog elsewhere. Closed it draws nothing, so neither state moves
 * the fields around it. Both surfaces are the app's own, so each traps focus, closes on Escape and gives focus back to what
 * opened it however it closed; the heading below is the sheet's own, the Dialog draws its title itself.
 */
import { BottomSheet, Dialog, useLayoutMode } from '@ferretry/app/ui';
import { X } from 'lucide-react';
import { type CSSProperties, type ReactNode, useId } from 'react';
import { createPortal } from 'react-dom';

export interface WhereSurfaceProps {
  readonly open: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export function WhereSurface({ open, title, onClose, children }: WhereSurfaceProps) {
  const phone = useLayoutMode() === 'drawer';
  const headingId = useId();
  if (phone) {
    return createPortal(
      <BottomSheet
        id={`fy-where-${headingId.replace(/:/gu, '')}`}
        labelledBy={headingId}
        closeLabel={`Close: ${title}`}
        onClose={onClose}
        open={open}
        panelClassName="gap-sm p-md"
      >
        <header className="flex min-w-0 items-center justify-between gap-sm">
          <h2 className="m-0 min-w-0 flex-1 truncate text-ui font-semibold text-fg" id={headingId}>
            {title}
          </h2>
          <button
            aria-label={`Close ${title}`}
            className="kt-btn h-11 w-11 shrink-0 p-0"
            data-variant="ghost"
            data-where-close=""
            onClick={onClose}
            type="button"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto" data-where-surface="sheet">
          {children}
        </div>
      </BottomSheet>,
      document.body,
    );
  }
  return (
    <Dialog closeLabel={`Close: ${title}`} onClose={onClose} open={open} title={title} width="40rem">
      <div
        data-where-surface="dialog"
        // The window's body scrolls with its own panel padding: the folder finder's foot is pinned that far lower, and keeps
        // 2px of each side clear for the window's drawn side lines.
        style={
          {
            '--explorer-foot-room': 'var(--pad-panel)',
            '--explorer-foot-bleed': 'calc(var(--pad-panel) - 2px)',
          } as CSSProperties
        }
      >
        {children}
      </div>
    </Dialog>
  );
}
