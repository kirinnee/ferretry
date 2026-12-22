import { useAction } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { endpointsClient } from '@ferretry/kernel/manifest';
import { useMemo, useState } from 'react';
import { GitKeyEndpoints, type GitAccount } from '../../../contract/index.ts';
import { explainFailure } from '../../lib/connect-state.ts';
import type { GitAccountsClient } from '../../shell.tsx';

/** A small key, drawn here: it holds the icon slot so the button keeps its width when the spinner takes its place. */
const KeyMark = () => (
  <svg
    aria-hidden="true"
    fill="none"
    height="16"
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth="2"
    viewBox="0 0 24 24"
    width="16"
  >
    <circle cx="8" cy="15" r="4" />
    <path d="M11 12l9-9M16 7l3 3" />
  </svg>
);

export function SigningControls({
  account,
  client,
  onChanged,
}: {
  readonly account: GitAccount;
  readonly client: GitAccountsClient;
  readonly onChanged: () => void;
}) {
  const api = useMemo(() => endpointsClient(GitKeyEndpoints, client), [client]);
  const [asking, setAsking] = useState(false);
  const needsGpg = !account.scopes.includes('admin:gpg_key');
  const held = account.keys.signing;
  /** An SSH key is never asked for here: each project makes its own, so the one key made or removed is the GPG signing key. */
  const change = useAction(async (remove: boolean) => {
    try {
      if (remove) await api.removeKey({ params: { id: account.id, purpose: 'signing' } });
      else await api.createKey({ params: { id: account.id }, body: { purpose: 'signing', format: 'gpg' } });
      setAsking(false);
      onChanged();
    } catch (cause) {
      onChanged();
      throw cause;
    }
  });
  const busy = change.busy;
  const failure = change.error === undefined ? null : explainFailure(change.error);
  return (
    <section className="flex flex-col items-start gap-2" aria-label={`Signing for @${account.login}`}>
      {held === undefined ? (
        <>
          <p className="m-0 text-cell leading-base text-muted">
            Commits are signed with each project’s own key. To sign with one GPG key for every project on this account
            instead, create it here.
          </p>
          {needsGpg ? (
            <p className="m-0 text-cell leading-base text-muted">
              Connect @{account.login} again below and choose GPG to allow adding and removing a GPG signing key.
            </p>
          ) : null}
          <Button
            type="button"
            className="min-h-[44px]"
            busy={busy}
            icon={<KeyMark />}
            disabled={needsGpg}
            onClick={() => void change.run(false)}
          >
            Create a GPG signing key
          </Button>
        </>
      ) : (
        <>
          <p className="m-0 text-cell text-muted">
            {held.revoking === true ? 'Signing stopped. Key cleanup is pending.' : 'Signing with GPG.'}
          </p>
          {asking ? (
            <>
              <p className="m-0 text-cell leading-base text-muted">
                Stop using this signing key and remove its registration from GitHub? You can then choose another format.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  className="min-h-[44px]"
                  variant="danger"
                  busy={busy}
                  icon={<KeyMark />}
                  onClick={() => void change.run(true)}
                >
                  Remove signing key
                </Button>
                <button type="button" className="kt-btn min-h-[44px]" disabled={busy} onClick={() => setAsking(false)}>
                  Keep signing key
                </button>
              </div>
            </>
          ) : (
            <button type="button" className="kt-btn min-h-[44px]" disabled={busy} onClick={() => setAsking(true)}>
              Change signing key
            </button>
          )}
        </>
      )}
      {held?.revoking === true && held.openpgpFingerprint !== undefined ? (
        <p className="m-0 mono break-all text-meta text-muted">Fingerprint: {held.openpgpFingerprint}</p>
      ) : null}
      {failure === null ? null : (
        <p role="alert" className="m-0 text-cell text-err">
          {failure}
        </p>
      )}
    </section>
  );
}
