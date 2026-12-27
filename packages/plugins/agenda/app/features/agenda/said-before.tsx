/**
 * "SAID BEFORE, 3": the thread of an agenda item keeps every round that was answered and went on. One quiet line (14 px, no card, no heading) says how
 * many, closed; a press opens what was said in place, each round as its own "Your answer" card, oldest first. Nothing here sends anything.
 */

import { useEffect, useId, useRef, useState } from 'react';
import type { AgendaRound } from '../../lib/agenda-round.ts';
import type { FerretName } from '../../lib/ferret-names.ts';
import { answeredLead } from './answered-by.ts';
import { YourAnswer } from './your-answer.tsx';

/**
 * The earlier rounds of the thread that were answered (the last round is the one on the page, whatever it holds). A round he put away
 * (dismissed) gave no answer and is not counted.
 */
export const earlierRounds = (round: AgendaRound): AgendaRound['agenda']['rounds'] =>
  round.agenda.rounds.slice(0, -1).filter(each => {
    const reply = (each as { readonly reply?: { readonly answer?: { readonly effect?: string } } }).reply;
    return reply !== undefined && reply.answer?.effect !== 'dismiss';
  });

export function SaidBefore({
  round,
  names,
}: {
  readonly round: AgendaRound;
  readonly names: ReadonlyMap<string, FerretName>;
}) {
  const earlier = earlierRounds(round);
  const [open, setOpen] = useState(false);
  const body = useId();
  const list = useRef<HTMLDivElement>(null);
  // A press that opens the list on a phone would show nothing (the list opens below the buttons and the message box): the first answer comes into view.
  // Only the page's own scrolling box moves: scrollIntoView would also move the boxes that must never scroll (the fixed shell, the column).
  useEffect(() => {
    const first = open ? list.current?.firstElementChild : undefined;
    if (first === undefined || first === null) return;
    for (let node = first.parentElement; node !== null; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if (overflow !== 'auto' && overflow !== 'scroll') continue;
      const delta = first.getBoundingClientRect().top - node.getBoundingClientRect().top - 12;
      if (delta > 0) node.scrollTop += delta;
      return;
    }
  }, [open]);
  if (earlier.length === 0) return null;
  return (
    <div className="fy-said-before" data-said-before="">
      <button
        aria-controls={body}
        aria-expanded={open}
        className="fy-said-before__toggle"
        data-said-before-toggle=""
        onClick={() => setOpen(!open)}
        type="button"
      >
        Said before, {earlier.length}
      </button>
      {open ? (
        <div className="fy-said-before__list" data-said-before-list="" id={body} ref={list}>
          {earlier.map((each, at) => {
            // Each earlier round is read as the page would read it if it were the last: its own action and its own reply. How the WHOLE item
            // ended (closedAs) says nothing of this round: it was answered, whatever became of the item after.
            const alone = {
              ...round,
              action: each.action,
              closedAs: undefined,
              agenda: { ...round.agenda, rounds: [each] },
            } as AgendaRound;
            return (
              <YourAnswer
                // Rounds only ever grow at the end, so a round's place in the thread is its identity.
                // biome-ignore lint/suspicious/noArrayIndexKey: the thread is append-only
                key={at}
                facts={undefined}
                lead={answeredLead(alone, names)}
                question={undefined}
                round={alone}
              />
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
