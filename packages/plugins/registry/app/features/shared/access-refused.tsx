/**
 * "Access refused": the publisher no longer accepts this browser's key.
 *
 * The key is still here. "Try again" asks once more with it, because one refusal can be a dropped
 * connection. Nothing is deleted until the person taps Forget and confirms, and joining again needs a
 * new link from the owner, which this screen says and does not fetch.
 */

import { CircleAlert } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@ferretry/app/ui';
import { FailureLine } from '../registries/registry-parts.tsx';
import { ownerRefusal } from '../registries/registries-model.ts';
import type { Attempt } from './shared-controller.ts';
import {
  FORGET_REGISTRY,
  FORGET_NOTE,
  REFUSED_JOIN_AGAIN,
  REFUSED_JOIN_AGAIN_NOTE,
  REFUSED_SENTENCE,
  REFUSED_TITLE,
  STILL_REFUSED_SENTENCE,
} from './shared-model.ts';
import { CONFIRM_FORGET, CONFIRM_FORGET_YES, KEEP, TRY_AGAIN, WORKING } from './shared-screens-model.ts';

/** "Join again with a new link": says what to do. Joining needs a link only the owner can make, so it fetches nothing. */
export function JoinAgain() {
  const [explained, setExplained] = useState(false);
  return (
    <div className="flex min-w-0 flex-col items-start gap-xs">
      <Button type="button" onClick={() => setExplained(true)} data-join-again="">
        {REFUSED_JOIN_AGAIN}
      </Button>
      {explained ? (
        <p className="m-0 text-cell" role="status" data-join-again-note="">
          {REFUSED_JOIN_AGAIN_NOTE}
        </p>
      ) : null}
    </div>
  );
}

export function AccessRefused({
  label,
  level,
  onTryAgain,
  onForget,
}: {
  /** The person's own name for the publisher. */
  readonly label: string;
  /** The heading level, so the title sits right under whatever heading the page already has. */
  readonly level: 2 | 3;
  /** Asks the publisher once more with the kept key. */
  readonly onTryAgain: () => Promise<Attempt<void>>;
  readonly onForget: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  /** Which press is working, so only that button shows the spinner. */
  const [working, setWorking] = useState<'again' | 'forget' | null>(null);
  const busy = working !== null;
  const [again, setAgain] = useState<string | null>(null);
  const [forgetProblem, setForgetProblem] = useState<string | null>(null);
  const tryAgain = async (): Promise<void> => {
    if (busy) return;
    setWorking('again');
    setAgain(null);
    try {
      const attempt = await onTryAgain();
      if (attempt.kind === 'refused') setAgain(STILL_REFUSED_SENTENCE);
      else if (attempt.kind === 'failed') setAgain(attempt.problem.sentence);
    } finally {
      setWorking(null);
    }
  };
  const Heading = level === 2 ? 'h2' : 'h3';
  const forget = async (): Promise<void> => {
    if (busy) return;
    setWorking('forget');
    setForgetProblem(null);
    try {
      await onForget();
    } catch (error) {
      setForgetProblem(ownerRefusal(error).sentence);
    } finally {
      setWorking(null);
    }
  };
  return (
    <section
      className="flex min-w-0 flex-col gap-sm rounded-panel border border-err-border bg-err-bg p-panel py-2 text-err"
      aria-label={`${REFUSED_TITLE}: ${label}`}
      data-access-refused=""
    >
      <Heading className="m-0 flex items-center gap-2 text-row font-semibold">
        <CircleAlert size={16} aria-hidden="true" />
        {REFUSED_TITLE}
      </Heading>
      <p className="m-0 break-words text-cell">{REFUSED_SENTENCE}</p>
      <div className="flex min-w-0 flex-col items-start gap-xs">
        <Button
          type="button"
          variant="primary"
          busy={working === 'again'}
          busyLabel={WORKING}
          disabled={busy}
          onClick={() => void tryAgain()}
          data-refused-try-again=""
        >
          {TRY_AGAIN}
        </Button>
        {again === null ? null : <FailureLine sentence={again} />}
      </div>
      <JoinAgain />
      <div className="flex min-w-0 flex-col items-start gap-xs">
        <p className="m-0 text-cell">{FORGET_NOTE}</p>
        {confirming ? (
          <fieldset className="m-0 flex border-0 p-0 min-w-0 flex-col items-start gap-xs" aria-label={CONFIRM_FORGET}>
            <p className="m-0 text-cell font-semibold">{CONFIRM_FORGET}</p>
            <div className="flex flex-wrap gap-xs">
              <Button
                type="button"
                variant="danger"
                busy={working === 'forget'}
                busyLabel={WORKING}
                disabled={busy}
                onClick={() => void forget()}
                data-refused-forget-yes=""
              >
                {CONFIRM_FORGET_YES}
              </Button>
              <Button type="button" disabled={busy} onClick={() => setConfirming(false)} data-refused-keep="">
                {KEEP}
              </Button>
            </div>
            {forgetProblem === null ? null : <FailureLine sentence={forgetProblem} />}
          </fieldset>
        ) : (
          <Button type="button" variant="danger" onClick={() => setConfirming(true)} data-refused-forget="">
            {FORGET_REGISTRY}
          </Button>
        )}
      </div>
    </section>
  );
}
