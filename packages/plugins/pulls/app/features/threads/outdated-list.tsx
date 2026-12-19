import type { ReactNode } from 'react';
import type { ReviewThread } from '../../../contract/index.ts';
import type { Placement } from './place.ts';
import { ThreadCard } from './thread-card.tsx';

/**
 * The threads that are not on a diff row: those GitHub marks outdated (their line is gone from the current diff) and
 * those whose line is not on a row drawn here. They are listed with their file and line, never placed on a guess.
 */
export function OutdatedThreads({
  placement,
  actions,
}: {
  readonly placement: Placement;
  /** What the page adds under each card (Resolve, Reopen): these threads have no inline reply box to carry it. */
  readonly actions?: (thread: ReviewThread) => ReactNode;
}) {
  const { outdated, elsewhere } = placement;
  if (outdated.length === 0 && elsewhere.length === 0) return null;
  return (
    <section className="grid gap-sm" aria-label="Threads not on the diff" data-outdated-threads="">
      {outdated.length > 0 && (
        <div className="grid gap-xs" data-outdated-group="outdated">
          <h3 className="m-0 text-label font-semibold uppercase tracking-label text-faint">
            Outdated ({outdated.length})
          </h3>
          {outdated.map(thread => (
            <div className="grid gap-xs" key={thread.id}>
              <ThreadCard thread={thread} showPath />
              {actions?.(thread)}
            </div>
          ))}
        </div>
      )}
      {elsewhere.length > 0 && (
        <div className="grid gap-xs" data-outdated-group="elsewhere">
          <h3 className="m-0 text-label font-semibold uppercase tracking-label text-faint">
            Not on a line shown here ({elsewhere.length})
          </h3>
          {elsewhere.map(thread => (
            <div className="grid gap-xs" key={thread.id}>
              <ThreadCard thread={thread} showPath />
              {actions?.(thread)}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
