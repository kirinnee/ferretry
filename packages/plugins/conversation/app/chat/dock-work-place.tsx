/**
 * THE WORK PLACE: the first of the dock's four places (work line, answers, box, row; `docs` in the owner's dock brief), the one
 * line that says the ferret is at work. It stands over the box, under every notice (a permission card, an error), and touches the
 * box when no answers stand between. A place with nothing in it has no height, no margin and no line (`.fy-dock-work:empty`), so a
 * ferret at rest costs the messages nothing.
 *
 * Under it, touching the box, stands the ANSWERS' PLACE: Agenda puts the answers of the one item that waits there (`chat-answers.tsx`); empty, it
 * is not drawn either.
 */
import type { ReactNode } from 'react';

export function DockWorkPlace({
  children,
  answers = true,
}: {
  readonly children?: ReactNode;
  /** False while the item itself stands open over the chat: its answers are there. */
  readonly answers?: boolean;
}) {
  return (
    <>
      <div className="fy-dock-work" data-dock-place="work">
        {children}
      </div>
      {answers ? <div data-dock-place="chat-answers" /> : null}
    </>
  );
}
