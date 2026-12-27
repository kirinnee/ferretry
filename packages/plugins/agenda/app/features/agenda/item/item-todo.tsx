/**
 * THE STEPS OF A TO-DO: big checkboxes, each with its words and (small, under them) its detail. A tick shows at once. "2 of 5 done" and one
 * button, "Mark all as done" (ticks what is left, then answers the round); with every step done it says "Finish the list".
 */

import { useState } from 'react';
import type { AgendaRound, AgendaRoundReply } from '../../../lib/agenda-round.ts';
import { doneCount, type ItemPageView, todoReply } from '../../../lib/item-page.ts';
import { Button, WorkProse } from '../../../shell.ts';
import { useTellReply } from '../ask-form.tsx';
import type { ItemTicks } from './use-item-ticks.ts';

export function ItemTodo({
  read,
  page,
  ticks,
  canTick,
  disabled,
  open,
  pressed,
  onAnswer,
  onWorking,
  wordsStay,
  byArrow,
  onReply,
}: {
  readonly read: AgendaRound;
  readonly page: ItemPageView;
  readonly ticks: ItemTicks;
  readonly canTick: boolean;
  readonly disabled: boolean;
  /** The round is open: a closed to-do keeps its ticks and its count but has no button to press. */
  readonly open: boolean;
  readonly pressed: string | null;
  readonly onAnswer: (round: AgendaRound, reply: AgendaRoundReply) => void;
  /** Pressed (`true`): the host may refuse (`false` back); `false`: it came to nothing. */
  readonly onWorking?: ((on: boolean) => boolean) | undefined;
  /** Words wait in the message box: they are not sent with this. */
  readonly wordsStay: boolean;
  /** Something is typed or attached in the message box, whose arrow sends the ticks with it; absent: no box can send this. */
  readonly byArrow?: { readonly typed: boolean } | undefined;
  /** Told what the ticks answer now; nothing while none is set. */
  readonly onReply?: ((reply: AgendaRoundReply | undefined) => void) | undefined;
}) {
  const [working, setWorking] = useState(false);
  const everyOne = page.steps.every(step => ticks.isDone(step.id));
  const ticked = page.steps.filter(step => ticks.isDone(step.id));
  useTellReply(
    open && ticked.length > 0 ? todoReply(read.action, page.steps, new Set(ticked.map(step => step.id))) : undefined,
    onReply,
  );
  // One way to send: with a tick or words the arrow of the message box takes both; the button is for the list as it stands untouched.
  const arrowSends = byArrow !== undefined && (ticked.length > 0 || byArrow.typed) && !working;
  const finish = async (): Promise<void> => {
    if (!canTick || working) return;
    if (onWorking?.(true) === false) return;
    setWorking(true);
    try {
      // Nothing is answered for him when the machine did not keep every tick: the page says which one went back.
      if (!(await ticks.tickAll())) {
        onWorking?.(false);
        return;
      }
      const done = new Set(page.steps.map(step => step.id));
      onAnswer(read, todoReply(read.action, page.steps, done));
    } finally {
      setWorking(false);
    }
  };
  return (
    <section aria-label="Steps" className="fy-item__steps" data-item-steps="">
      <ul className="fy-item__stepList">
        {page.steps.map(step => {
          const on = ticks.isDone(step.id);
          const inputId = `item-step-${read.id}-${step.id}`;
          return (
            <li className="fy-item__step" data-done={on ? '' : undefined} data-step={step.id} key={step.id}>
              <input
                aria-describedby={step.detail === undefined ? undefined : `${inputId}-detail`}
                checked={on}
                className="fy-item__box"
                disabled={!canTick || working}
                id={inputId}
                onChange={() => ticks.toggle(step.id)}
                type="checkbox"
              />
              <label className="fy-item__stepText" htmlFor={inputId}>
                {step.text}
              </label>
              {step.detail === undefined ? null : (
                <div className="fy-item__stepDetail" id={`${inputId}-detail`}>
                  <WorkProse docKey={`agenda:${read.id}:step:${step.id}`} text={step.detail} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {ticks.refused === null ? null : (
        <p className="fy-item__refused" data-item-refused="" role="alert">
          {ticks.refused}
        </p>
      )}
      <div className="fy-item__foot">
        <p className="fy-item__count" data-item-count="" role="status">
          {doneCount(page.steps, ticks.isDone)}
        </p>
        {wordsStay && canTick ? (
          <p className="fy-item__line" data-item-words="">
            Your words in the message box are not sent with a to-do. They stay there.
          </p>
        ) : null}
        {open && !arrowSends ? (
          <Button
            busy={working || pressed === 'form' || pressed === 'got-it'}
            className="fy-item__main"
            data-item-finish=""
            disabled={disabled || !canTick}
            onClick={() => void finish()}
            type="button"
            // Beside "2 of 5 done" a loud button reads as Send: it is an ordinary one until every step is done.
            variant={everyOne ? 'primary' : 'secondary'}
          >
            {everyOne ? 'Finish the list' : 'Mark all as done'}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
