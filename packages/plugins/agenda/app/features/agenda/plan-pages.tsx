/**
 * HOW MUCH OF A LONG PLAN WAS READ HERE. The item's own copy of a long plan goes over more than one tab, and Approve is the yes to all of them, so
 * it waits until every one of them was open. The line under the page says how many were, and leads to the next one.
 */

import { Button } from '../../shell.ts';

/** Approve waits for a text that is on another tab: said where the person is, with the way to it. */
export function PlanFirst({ onOpen }: { readonly onOpen: () => void }) {
  return (
    <div className="fy-ask-page__line fy-plan-newer" data-plan-first="" role="status">
      <span>Open the plan first, then you can approve it.</span>
      <Button data-plan-open="" onClick={onOpen} size="sm" type="button">
        Open the plan
      </Button>
    </div>
  );
}

export function PlanPages({
  pages,
  unread,
  waits,
  onOpen,
}: {
  /** The tabs of the copy, in their order. */
  readonly pages: readonly string[];
  /** Those that did not stand on the screen yet. */
  readonly unread: readonly string[];
  /** Whether a yes is still to be given here. */
  readonly waits: boolean;
  readonly onOpen: (tab: string) => void;
}) {
  if (pages.length < 2) return null;
  const [next] = unread;
  return (
    <div className="fy-ask-page__line fy-plan-newer" data-plan-pages="" role="status">
      <span>
        {`You have read ${String(pages.length - unread.length)} of ${String(pages.length)} pages of this plan.`}
        {next !== undefined && waits ? ' Read them all, then you can approve it.' : ''}
      </span>
      {next === undefined ? null : (
        <Button data-plan-next-page="" onClick={() => onOpen(next)} size="sm" type="button">
          {`Read page ${String(pages.indexOf(next) + 1)}`}
        </Button>
      )}
    </div>
  );
}
