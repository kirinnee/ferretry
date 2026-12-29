import { Monitor } from 'lucide-react';
import type { ReactNode } from 'react';

/** The button a cover offers, in the one shape every cover uses. */
export const REMOTE_BROWSER_COVER_BUTTON =
  'mt-3 min-h-[44px] rounded-control border border-border bg-surface px-3 text-ui font-medium text-fg hover:bg-accent-soft disabled:opacity-60';

export interface RemoteBrowserCoverProps {
  /** Something went wrong, rather than being simply not there. */
  readonly failed?: boolean;
  /** Without anything to press it lets the pointer through. */
  readonly pressable?: boolean;
  /** Seen only when it stands for more than a moment: an ordinary new page is there before, and nothing flashes. */
  readonly late?: boolean;
  readonly children: ReactNode;
}

/** What covers the display whenever it has no live picture to show: nothing behind it can be read as live. */
export function RemoteBrowserCover({
  failed = false,
  pressable = false,
  late = false,
  children,
  ...rest
}: RemoteBrowserCoverProps) {
  return (
    <div
      {...rest}
      className={`absolute inset-0 flex items-center justify-center bg-code-bg px-panel text-center ${pressable ? '' : 'pointer-events-none'} ${late ? 'fy-remote-browser-late' : ''}`}
    >
      <div className="max-w-xs">
        <Monitor size={30} aria-hidden="true" className={`mx-auto ${failed ? 'text-err' : 'text-muted'}`} />
        {children}
      </div>
    </div>
  );
}
