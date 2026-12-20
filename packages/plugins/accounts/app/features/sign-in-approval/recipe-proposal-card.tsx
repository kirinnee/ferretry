/**
 * A ferret's suggested sign-in recipe, drawn on its ask card with the owner's two answers. Everything on it is the daemon's
 * masked answer about that proposal, drawn as plain text: the account and place, "The ferret says: …" and the WHOLE change.
 * "Approve" is offered only while the recipe is still the one the ferret changed; "Decline" always is.
 */

import { Button } from '@ferretry/app/ui';
import { useState } from 'react';
import { Check, X } from '../../shell.tsx';
import { RECIPE_CARD_WORDS, type RecipeCardModel } from '../../lib/recipe-proposal-card.ts';
import { RecipeDiff } from '../accounts/recipe-diff.tsx';

type Ready = Extract<RecipeCardModel, { readonly kind: 'ready' | 'stale' }>;

export interface RecipeProposalCardProps {
  readonly model: RecipeCardModel;
  /** Sends the owner's answer. Rejects with the daemon's words. */
  readonly onDecide: (model: Ready, decision: 'approve' | 'decline') => Promise<void>;
}

export function RecipeProposalCard({ model, onDecide }: RecipeProposalCardProps) {
  const [settled, setSettled] = useState<'approve' | 'decline' | null>(null);
  /** Which answer is on its way; only that button shows the spinner, and both wait. */
  const [sending, setSending] = useState<'approve' | 'decline' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  if (model.kind === 'gone' || model.kind === 'unreadable')
    return (
      <p className="m-0 min-w-0 break-words text-cell text-muted" data-recipe-proposal-state={model.kind}>
        {RECIPE_CARD_WORDS[model.kind]}
      </p>
    );
  if (settled !== null)
    return (
      <p className="m-0 min-w-0 break-words text-cell text-fg" data-recipe-proposal-state="done">
        {settled === 'approve' ? RECIPE_CARD_WORDS.approved : RECIPE_CARD_WORDS.declined}
      </p>
    );

  const answer = async (decision: 'approve' | 'decline'): Promise<void> => {
    if (sending !== null) return;
    setSending(decision);
    setFailure(null);
    try {
      await onDecide(model, decision);
      setSettled(decision);
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(null);
    }
  };

  return (
    <div
      className="flex min-w-0 flex-col gap-3"
      data-recipe-proposal={model.proposal}
      data-recipe-proposal-state={model.kind}
    >
      <p className="m-0 min-w-0 break-words text-ui font-medium text-fg" data-recipe-proposal-where="">
        {model.who} · {model.place}
      </p>
      <p className="m-0 min-w-0 break-words text-cell text-fg" data-recipe-proposal-why="">
        The ferret says: {model.why}
      </p>
      <RecipeDiff base={model.base} recipe={model.recipe} />
      {model.hosts === undefined ? null : (
        <p className="m-0 min-w-0 break-words text-cell text-fg" data-recipe-proposal-hosts="">
          Approving binds it to exactly: {model.hosts.join(', ')}
        </p>
      )}
      {model.steps === undefined ? null : (
        <p className="m-0 min-w-0 break-words text-cell text-fg" data-recipe-proposal-steps="">
          Approving records these steps: {model.steps.join(' → ')}
        </p>
      )}
      {model.kind === 'stale' ? (
        <p className="m-0 min-w-0 break-words text-cell text-warn" data-recipe-proposal-stale="">
          {RECIPE_CARD_WORDS.stale}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {model.kind === 'ready' ? (
          <Button
            busy={sending === 'approve'}
            busyLabel="Approving…"
            className="min-h-[44px]"
            data-recipe-proposal-approve=""
            disabled={sending !== null}
            icon={<Check aria-hidden="true" size={14} />}
            onClick={() => void answer('approve')}
            type="button"
            variant="primary"
          >
            Approve
          </Button>
        ) : null}
        <Button
          busy={sending === 'decline'}
          busyLabel="Declining…"
          className="min-h-[44px]"
          data-recipe-proposal-decline=""
          disabled={sending !== null}
          icon={<X aria-hidden="true" size={14} />}
          onClick={() => void answer('decline')}
          type="button"
        >
          Decline
        </Button>
      </div>
      {failure === null ? null : (
        <p className="m-0 min-w-0 break-words text-cell text-err" data-recipe-proposal-refused="" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}
