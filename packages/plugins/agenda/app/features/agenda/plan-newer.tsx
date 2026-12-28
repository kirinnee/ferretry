/**
 * THIS SPEC OR DESIGN WAS REWRITTEN while its item was open: the old text cannot be approved any more (the machine refuses it, and closes this item), and the
 * line leads to the item of the new text. It stands first on the page, so nobody reads a plan to its end that is over.
 */

import type { NextPlan } from '../../lib/next-plan.ts';
import type { PlanOnPage } from '../../hooks/use-plan-ask.ts';
import { Button } from '../../shell.ts';

export function PlanNewer({
  plan,
  newer,
  onOpen,
}: {
  readonly plan: PlanOnPage['plan'];
  readonly newer: NonNullable<PlanOnPage['newer']>;
  /** Goes to an item; absent where the page belongs to a frame that goes on by itself (Answer quickly). */
  readonly onOpen: ((row: NextPlan['row']) => void) | undefined;
}) {
  const { next } = newer;
  const what = plan.kind === 'design' ? 'design' : 'spec';
  return (
    <div className="fy-ask-page__line fy-plan-newer" data-plan-newer={newer.version ?? ''} role="status">
      <span>
        {`This ${what} was rewritten, so this version cannot be approved any more.`}
        {next === undefined
          ? newer.looked
            ? ' No new version waits for your yes now.'
            : ''
          : onOpen === undefined
            ? ` Version ${String(next.version)} waits in your agenda.`
            : ''}
      </span>
      {next === undefined || onOpen === undefined ? null : (
        <Button data-plan-open-newer="" onClick={() => onOpen(next.row)} size="sm" type="button" variant="primary">
          {`Read version ${String(next.version)}`}
        </Button>
      )}
    </div>
  );
}

/** The text the yes is for cannot be read here, so there is no yes to press: said beside the buttons, with the way that is left. */
export function PlanUnseen({ plan }: { readonly plan: PlanOnPage['plan'] }) {
  return (
    <p className="fy-ask-page__error" data-plan-unseen="" role="status">
      {`The ${plan.kind === 'design' ? 'design' : 'spec'} can’t be shown here, so it can’t be approved here. Open ${plan.task} on the board, or ask for changes.`}
    </p>
  );
}
