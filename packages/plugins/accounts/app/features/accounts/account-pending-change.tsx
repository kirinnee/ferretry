/**
 * THE PASSWORD-CHANGE STATE OF ONE ACCOUNT (W4-1b). A change that was started and never proven shows here: "a change did not finish —
 * check the site". The old password is still the current one; the new one is saved as pending and was never shown. The owner can make it
 * current after checking the site takes it, or forget it. Where the site changes a password is recorded here too, for a site with no
 * `/.well-known/change-password`. No value is read or shown: this section carries times, a host and an address.
 */
import { ActionButton } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useState } from 'react';
import type { AccountSummary } from '../../../contract/routes/index.ts';
import { localTimeWords } from '../../lib/local-time.ts';
import {
  CHANGE_URL_LABEL,
  CHANGE_URL_NOTE,
  DISCARD_LABEL,
  PENDING_NOTE,
  PENDING_RUNNING,
  PENDING_TITLE,
  PENDING_UNFINISHED,
  pendingWords,
  PROMOTE_LABEL,
  PROMOTE_WARN,
  showsChange,
} from '../../lib/password-change-card.ts';
import { actOnPendingPassword, listPasswordChanges, putChangeUrl } from '../sign-in-approval/password-change-api.ts';
import type { AccountsClient } from './accounts-api.ts';
import { INPUT, Refusal } from './accounts-parts.tsx';

export interface AccountPendingChangeProps {
  readonly account: AccountSummary;
  readonly client: AccountsClient;
  readonly busy: boolean;
  /** The list changed: reload it. */
  readonly onSaved: () => void;
}

export function AccountPendingChange({ account, client, busy, onSaved }: AccountPendingChangeProps): ReactNode {
  const [running, setRunning] = useState(false);
  const [asking, setAsking] = useState(false);
  const [address, setAddress] = useState(account.changeUrl ?? '');
  const [error, setError] = useState<string | null>(null);
  const pending = account.pendingChange;

  useEffect(() => {
    let live = true;
    listPasswordChanges(client, { quiet: true })
      .then(list => live && setRunning(list.running.includes(account.id)))
      .catch(() => live && setRunning(false));
    return () => {
      live = false;
    };
  }, [client, account.id]);

  if (!showsChange(account)) return null;

  const act = async (what: 'promote' | 'discard'): Promise<void> => {
    setError(null);
    try {
      await actOnPendingPassword(client, account.id, what);
      setAsking(false);
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That did not work.');
    }
  };
  const saveAddress = async (): Promise<void> => {
    setError(null);
    try {
      await putChangeUrl(client, account.id, address.trim() === '' ? null : address.trim());
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That address was not saved.');
    }
  };

  return (
    <section aria-label={PENDING_TITLE} className="flex min-w-0 flex-col gap-2" data-accounts-pending-change="">
      <h4 className="m-0 text-cell font-medium text-fg">{PENDING_TITLE}</h4>
      {running ? (
        <p className="m-0 text-ui text-fg" data-accounts-pending-running="" role="status">
          {PENDING_RUNNING}
        </p>
      ) : pending === undefined ? (
        <p className="m-0 text-meta text-muted">
          Ask a ferret to change it, or run <code>fy account password change {account.id} --ferret &lt;name&gt;</code>.
          You say yes once; you never see the old or the new password.
        </p>
      ) : (
        <div className="flex min-w-0 flex-col gap-2" data-accounts-pending="">
          <p className="m-0 text-ui text-warn" data-accounts-pending-unfinished="" role="status">
            {PENDING_UNFINISHED}
          </p>
          <p className="m-0 text-meta text-muted">
            {pendingWords(pending, localTimeWords)} {PENDING_NOTE}
          </p>
          {asking ? (
            <p className="m-0 text-ui text-warn" data-accounts-pending-warn="" role="status">
              {PROMOTE_WARN}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <ActionButton
              busyLabel="Working…"
              className="min-h-[44px]"
              data-accounts-pending-promote=""
              disabled={busy}
              onAction={async () => (asking ? await act('promote') : setAsking(true))}
              variant="primary"
            >
              {PROMOTE_LABEL}
            </ActionButton>
            <ActionButton
              busyLabel="Working…"
              className="min-h-[44px]"
              data-accounts-pending-discard=""
              disabled={busy}
              onAction={async () => await act('discard')}
            >
              {DISCARD_LABEL}
            </ActionButton>
          </div>
        </div>
      )}
      <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg">
        {CHANGE_URL_LABEL}
        <input
          className={INPUT}
          data-accounts-change-url=""
          disabled={busy}
          inputMode="url"
          onBlur={() => void saveAddress()}
          onChange={event => setAddress(event.target.value)}
          placeholder="https://example.com/settings/security"
          spellCheck={false}
          value={address}
        />
        <span className="text-meta font-normal text-muted">{CHANGE_URL_NOTE}</span>
      </label>
      <Refusal error={error} />
    </section>
  );
}
