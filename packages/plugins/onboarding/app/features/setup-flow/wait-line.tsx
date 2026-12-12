/**
 * A WAIT INSIDE A SETUP PAGE, as one line: the busy mark and the words for what it waits on, drawn at once (B5-9). The page-sized
 * waits (the cover, machine discovery) are the app's `Loading`; this is for a read that sits inside a page that is already drawn
 * (the installed tools, the provider list, the permission answers), where a bare sentence looked like a page that had stopped.
 */
import { Spinner } from '@ferretry/app/ui';
import type { ReactNode } from 'react';

export function WaitLine({
  children,
  mark,
}: {
  readonly children: ReactNode;
  readonly mark: `data-${string}`;
}): ReactNode {
  return (
    <p className="m-0 flex items-center gap-2 text-cell text-muted" role="status" {...{ [mark]: '' }}>
      <Spinner size={14} />
      {children}
    </p>
  );
}
