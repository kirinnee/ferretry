/**
 * HOW MUCH OF A LONG PLAN WAS READ HERE. The item's own copy of a long plan goes over more than one tab, and Approve is the yes to all of them: the
 * line under the page says how many of them stood on the screen, and leads to the next one. It never holds the yes back.
 */

import { Button } from '../../shell.ts';

export function PlanPages({
  pages,
  read,
  onOpen,
}: {
  /** The tabs of the copy, in their order. */
  readonly pages: readonly string[];
  readonly read: ReadonlySet<string>;
  readonly onOpen: (tab: string) => void;
}) {
  if (pages.length < 2) return null;
  const next = pages.find(page => !read.has(page));
  return (
    <div className="fy-ask-page__line fy-plan-newer" data-plan-pages="" role="status">
      <span>{`You have read ${String(pages.filter(page => read.has(page)).length)} of ${String(pages.length)} pages of this spec.`}</span>
      {next === undefined ? null : (
        <Button data-plan-next-page="" onClick={() => onOpen(next)} size="sm" type="button">
          {`Read page ${String(pages.indexOf(next) + 1)}`}
        </Button>
      )}
    </div>
  );
}
