/**
 * THE ONE TAP ON A FORM'S PICTURE (docs/input-requests.md, "The first automatic fill of a form", W1-12c): a Use-automatically
 * account met a form it has never filled, so the card asks once. The picture below is the machine's, taken before anything
 * was typed, with a box on each field that would be filled. Yes: the machine records this form as seen and fills it, and
 * this form never asks again. Not now: nothing is sent, nothing fills, the account's switch is not touched, and the card
 * stays an ordinary card the owner can fill by hand or cancel.
 *
 * The words come from the daemon's facts (`preapproval`), never from the ferret. No value is anywhere near this.
 */
import { Button } from '@ferretry/app/ui';
import { useState } from 'react';
import type { InputRequest } from '../../../contract/index.ts';
import { approveForm } from '../../lib/input-api.ts';
import { inputFailure } from '../../lib/input-card.ts';
import type { VaultClient } from '../../shell.tsx';

export function FormAsk({
  client,
  request,
  onRefresh,
}: {
  readonly client: VaultClient;
  readonly request: InputRequest;
  readonly onRefresh?: (() => void) | undefined;
}) {
  const [busy, setBusy] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (declined) return null;
  const yes = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await approveForm(client, request);
      onRefresh?.();
    } catch (cause) {
      setProblem(inputFailure(cause, request.target.kind).text);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      aria-label="First fill of this form"
      className="flex min-w-0 flex-col gap-2 rounded-panel border border-border-strong bg-surface-2 p-panel"
      data-input-form-ask=""
    >
      <p className="m-0 text-ui font-semibold text-fg">First time on this form</p>
      <p className="m-0 text-ui text-muted">
        An account you set to Use automatically would fill the outlined boxes below. Say yes once and this form never
        asks again.
      </p>
      {problem === null ? null : (
        <p className="m-0 text-meta text-err" data-input-form-ask-failure="" role="alert">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button className="min-h-[44px]" data-input-form-no="" onClick={() => setDeclined(true)} type="button">
          Not now
        </Button>
        <Button
          busy={busy}
          busyLabel="Filling…"
          className="min-h-[44px] justify-center"
          data-input-form-yes=""
          onClick={() => void yes()}
          type="button"
          variant="primary"
        >
          Fill this form
        </Button>
      </div>
    </section>
  );
}
