/**
 * A ferret's copy waiting to be saved onto an account, drawn on its request with the owner's two answers. Every word on it is
 * a fact the DAEMON recorded (the site the copy was read on, how long it is, the account and its profile, the field): never
 * the ferret's text and never a value, which no answer carries. "Save" is the owner's one yes; "Decline" saves nothing.
 */
import { Button } from '@ferretry/app/ui';
import { useState } from 'react';
import type { CopySaveView } from '../../../contract/routes/index.ts';
import { Check, X } from '../../shell.tsx';

export const COPY_SAVE_WORDS = {
  replaces: "This replaces the field's current value.",
  saved: 'Saved. The value went straight onto the account; nothing was shown.',
  declined: 'Declined. The copy was not saved.',
  gone: 'This save is no longer waiting.',
} as const;

export interface CopySaveCardProps {
  readonly save: CopySaveView | undefined;
  /** Sends the owner's answer. Rejects with the daemon's words. */
  readonly onDecide: (decision: 'save' | 'decline') => Promise<void>;
}

const plural = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? '' : 's'}`;

export function CopySaveCard({ save, onDecide }: CopySaveCardProps) {
  const [settled, setSettled] = useState<'save' | 'decline' | null>(null);
  const [sending, setSending] = useState<'save' | 'decline' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  if (save === undefined || (save.state !== 'pending' && settled === null))
    return (
      <p className="m-0 min-w-0 break-words text-cell text-muted" data-copy-save-state="gone">
        {COPY_SAVE_WORDS.gone}
      </p>
    );
  if (settled !== null)
    return (
      <p className="m-0 min-w-0 break-words text-cell text-fg" data-copy-save-state="done">
        {settled === 'save' ? COPY_SAVE_WORDS.saved : COPY_SAVE_WORDS.declined}
      </p>
    );

  const answer = async (decision: 'save' | 'decline'): Promise<void> => {
    if (sending !== null) return;
    setSending(decision);
    setFailure(null);
    try {
      await onDecide(decision);
      setSettled(decision);
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(null);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3" data-copy-save={save.id} data-copy-save-state="pending">
      <dl className="m-0 flex min-w-0 flex-col gap-1 text-cell text-fg">
        <div className="flex min-w-0 gap-2" data-copy-save-from="">
          <dt className="shrink-0 text-muted">Copied from</dt>
          <dd className="m-0 min-w-0 break-words">
            {save.from ?? 'a command'} · {plural(save.length, 'character')}
          </dd>
        </div>
        <div className="flex min-w-0 gap-2" data-copy-save-account="">
          <dt className="shrink-0 text-muted">{save.account.isNew ? 'New API key account' : 'Account'}</dt>
          <dd className="m-0 min-w-0 break-words">
            {save.account.label} · {save.profile}
          </dd>
        </div>
        <div className="flex min-w-0 gap-2" data-copy-save-field="">
          <dt className="shrink-0 text-muted">Saved as</dt>
          <dd className="m-0 min-w-0 break-words">{save.field.label}</dd>
        </div>
      </dl>
      {save.field.replaces ? (
        <p className="m-0 min-w-0 break-words text-cell text-warn" data-copy-save-replaces="">
          {COPY_SAVE_WORDS.replaces}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          busy={sending === 'save'}
          busyLabel="Saving…"
          className="min-h-[44px]"
          data-copy-save-save=""
          disabled={sending !== null}
          icon={<Check aria-hidden="true" size={14} />}
          onClick={() => void answer('save')}
          type="button"
          variant="primary"
        >
          Save
        </Button>
        <Button
          busy={sending === 'decline'}
          busyLabel="Declining…"
          className="min-h-[44px]"
          data-copy-save-decline=""
          disabled={sending !== null}
          icon={<X aria-hidden="true" size={14} />}
          onClick={() => void answer('decline')}
          type="button"
        >
          Decline
        </Button>
      </div>
      {failure === null ? null : (
        <p className="m-0 min-w-0 break-words text-cell text-err" data-copy-save-refused="" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}
