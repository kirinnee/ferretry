import { Button } from '@ferretry/app/ui';
import { useRef, useState } from 'react';
import { isGpgKey, type GitAccount, type GitKeyFormat } from '../../../contract/index.ts';
import { createSigningKey, removeSigningKey } from '../../lib/accounts-api.ts';
import { explainFailure } from '../../lib/connect-state.ts';
import type { GitAccountsClient } from '../../shell.tsx';
import { SigningChoice } from '../connect/signing-choice.tsx';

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
  const [format, setFormat] = useState<GitKeyFormat>('ssh');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const needsGpg = format === 'gpg' && !account.scopes.includes('admin:gpg_key');
  const held = account.keys.signing;
  /** Set the moment a press starts, so a second press in the same frame (before the screen redraws) sends nothing. */
  const running = useRef(false);
  const change = async (remove: boolean) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setFailure(null);
    try {
      if (remove) await removeSigningKey(client, account.id);
      else await createSigningKey(client, account.id, format);
      setAsking(false);
      onChanged();
    } catch (cause) {
      setFailure(explainFailure(cause));
      onChanged();
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return (
    <section className="flex flex-col items-start gap-2" aria-label={`Signing for @${account.login}`}>
      {held === undefined ? (
        <>
          <SigningChoice name={`signing-${account.id}`} value={format} onChange={setFormat} disabled={busy} />
          {needsGpg ? (
            <p className="m-0 text-cell leading-base text-muted">
              Connect @{account.login} again below and choose GPG to allow adding and removing its signing key.
            </p>
          ) : null}
          <Button
            type="button"
            className="min-h-[44px]"
            busy={busy}
            icon={<KeyMark />}
            disabled={needsGpg}
            onClick={() => void change(false)}
          >
            Create {format === 'gpg' ? 'GPG' : 'SSH'} signing key
          </Button>
        </>
      ) : (
        <>
          <p className="m-0 text-cell text-muted">
            {held.revoking === true
              ? 'Signing stopped. Key cleanup is pending.'
              : `Signing with ${isGpgKey(held) ? 'GPG' : 'SSH'}.`}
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
                  onClick={() => void change(true)}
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
