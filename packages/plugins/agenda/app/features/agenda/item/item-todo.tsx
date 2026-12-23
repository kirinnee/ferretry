/**
 * THE STEPS OF A TO-DO: big checkboxes, each with its words and (small, under them) its detail. A tick shows at once. "2 of 5 done" and one
 * button, "Mark all as done" (ticks what is left, then answers the round); with every step done it says "Finish the list".
 */

import { useState } from 'react';
import { doneCount, type ItemPageView, todoReply } from '../../../lib/item-page.ts';
import type { AgendaRound, AgendaRoundReply } from '../../../lib/agenda-round.ts';
import { Button, WorkProse } from '../../../shell.ts';
import type { ItemTicks } from './use-item-ticks.ts';

export function ItemTodo({
  read,
  page,
  ticks,
  canTick,
  disabled,
  pressed,
  onAnswer,
}: {
  readonly read: AgendaRound;
  readonly page: ItemPageView;
  readonly ticks: ItemTicks;
  readonly canTick: boolean;
  readonly disabled: boolean;
  readonly pressed: string | null;
  readonly onAnswer: (round: AgendaRound, reply: AgendaRoundReply) => void;
}) {
  const [working, setWorking] = useState(false);
  const everyOne = page.steps.every(step => ticks.isDone(step.id));
  const finish = async (): Promise<void> => {
    if (!canTick || working) return;
    setWorking(true);
    try {
      // Nothing is answered for him when the machine did not keep every tick: the page says which one went back.
      if (!(await ticks.tickAll())) return;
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
                checked={on}
                className="fy-item__box"
                disabled={!canTick}
                id={inputId}
                onChange={() => ticks.toggle(step.id)}
                type="checkbox"
              />
              <label className="fy-item__stepText" htmlFor={inputId}>
                {step.text}
              </label>
              {step.detail === undefined ? null : (
                <div className="fy-item__stepDetail">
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
        <Button
          busy={working || pressed === 'form' || pressed === 'got-it'}
          className="fy-item__main"
          data-item-finish=""
          disabled={disabled || !canTick}
          onClick={() => void finish()}
          type="button"
          variant="primary"
        >
          {everyOne ? 'Finish the list' : 'Mark all as done'}
        </Button>
      </div>
    </section>
  );
}
