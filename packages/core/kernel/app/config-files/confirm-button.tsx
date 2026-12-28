import { Button } from '@ferretry/app/ui';
import { useState } from 'react';
import { cannotBeAllowedHere } from './cannot-allow.ts';

/** What pressing Confirm on one held edit came to. */
export type ConfirmState =
  | { readonly status: 'idle' }
  | { readonly status: 'busy' }
  | { readonly status: 'failed'; readonly sentence: string };

export const IDLE: ConfirmState = { status: 'idle' };

/**
 * Confirm for one held edit. A remote device is asked for a passkey by the shell around the call; nothing here asks. A change
 * whose words say it cannot be allowed here gets NO Confirm (`changes`): the machine would refuse it after the passkey.
 */
export function ConfirmButton({
  state,
  onConfirm,
  name,
  changes = [],
}: {
  readonly state: ConfirmState;
  readonly onConfirm: () => void;
  readonly name: string;
  /** The daemon's sentences for this edit. */
  readonly changes?: readonly string[];
}) {
  if (cannotBeAllowedHere(changes)) return null;
  return (
    <>
      <Button
        type="button"
        className="min-h-[44px]"
        data-config-confirm={name}
        disabled={state.status === 'busy'}
        onClick={onConfirm}
      >
        {state.status === 'busy' ? 'Confirming…' : 'Confirm'}
      </Button>
      {state.status === 'failed' ? (
        <span
          role="alert"
          className="min-w-0 break-words text-cell leading-base text-err"
          data-config-confirm-failed=""
        >
          {state.sentence}
        </span>
      ) : null}
    </>
  );
}

/**
 * What a discard drops besides the loosening the row names: the whole held version goes, so a person's own save (or a
 * hand edit) that waits with it goes too.
 */
const DISCARD_ALSO_DROPS = 'This also drops everything else saved in this file since then.';

/**
 * Discard for one held edit: drops it, the version in effect stays. It only tightens, so no passkey is asked for it. The
 * first press only asks: it says what else goes, and the second press discards the version this row shows (its etag).
 */
export function DiscardButton({
  state,
  onDiscard,
  name,
}: {
  readonly state: ConfirmState;
  readonly onDiscard: () => void;
  readonly name: string;
}) {
  const [asking, setAsking] = useState(false);
  if (asking && state.status !== 'busy')
    return (
      <>
        <span className="min-w-0 break-words text-cell leading-base text-fg" data-config-discard-ask={name}>
          Discard puts back the version in effect (or removes the file, if no version of it was in effect).{' '}
          {DISCARD_ALSO_DROPS}
        </span>
        <Button
          type="button"
          className="min-h-[44px]"
          data-config-discard-yes={name}
          onClick={() => {
            setAsking(false);
            onDiscard();
          }}
        >
          Discard it
        </Button>
        <Button type="button" className="min-h-[44px]" data-config-discard-keep={name} onClick={() => setAsking(false)}>
          Keep it
        </Button>
      </>
    );
  return (
    <>
      <Button
        type="button"
        className="min-h-[44px]"
        data-config-discard={name}
        disabled={state.status === 'busy'}
        onClick={() => setAsking(true)}
      >
        {state.status === 'busy' ? 'Discarding…' : 'Discard'}
      </Button>
      {state.status === 'failed' ? (
        <span
          role="alert"
          className="min-w-0 break-words text-cell leading-base text-err"
          data-config-discard-failed=""
        >
          {state.sentence}
        </span>
      ) : null}
    </>
  );
}
